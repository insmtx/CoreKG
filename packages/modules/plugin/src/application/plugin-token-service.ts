import { createHash, randomBytes } from "node:crypto";
import {
  AppError,
  createId,
  withTransaction,
  writeAuditLog,
  type Db,
} from "@corekg/framework";
import {
  PLUGIN_RUNTIME_SCOPES,
  PLUGIN_TOKEN_DEFAULT_DAYS,
  PLUGIN_TOKEN_MAX_DAYS,
  PLUGIN_TOKEN_PREFIX,
  requirePluginScope,
  type PluginRuntimePrincipal,
  type PluginRuntimeScope,
} from "../domain/plugin-service.js";
import type { PluginServiceRepository, PluginTokenRepository } from "./ports.js";

const DAY_MS = 86_400_000;
const VALID_SCOPES = new Set<string>(PLUGIN_RUNTIME_SCOPES);

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

export interface PluginTokenServiceDeps {
  db: Db;
  services: PluginServiceRepository;
  tokens: PluginTokenRepository;
  now?: () => Date;
}

export interface IssuePluginTokenInput {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  actorId: number;
  scopes: PluginRuntimeScope[];
  expiresInDays?: number;
  rotate?: boolean;
}

export interface IssuePluginTokenResult {
  token: string;
  tokenId: string;
  expiresAt: Date;
  scopes: PluginRuntimeScope[];
}

export interface RevokePluginTokenInput {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  tokenId: string;
  actorId: number;
}

/** Scoped runtime tokens: only their sha256 digest is ever persisted or audited. */
export class PluginTokenService {
  constructor(private readonly deps: PluginTokenServiceDeps) {}

  async issue(input: IssuePluginTokenInput): Promise<IssuePluginTokenResult> {
    const pluginKey = requirePluginScope(input);
    if (
      !Array.isArray(input.scopes) ||
      input.scopes.length === 0 ||
      new Set(input.scopes).size !== input.scopes.length ||
      !input.scopes.every((scope) => VALID_SCOPES.has(scope))
    ) {
      throw invalid("invalid_scopes");
    }
    const days = input.expiresInDays ?? PLUGIN_TOKEN_DEFAULT_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > PLUGIN_TOKEN_MAX_DAYS) {
      throw invalid("invalid_expiry");
    }
    const service = await this.deps.services.findActive({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey,
    });
    if (service === undefined) {
      throw new AppError("not_found", 404, "plugin_service_not_found");
    }

    const now = (this.deps.now ?? (() => new Date()))();
    const token = `${PLUGIN_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const tokenId = createId();
    const expiresAt = new Date(now.getTime() + days * DAY_MS);

    await withTransaction(this.deps.db, async (trx) => {
      const revoked =
        input.rotate === true
          ? await this.deps.tokens.revokeActiveForService(trx, { serviceId: service.id, revokedAt: now })
          : 0;
      const row = await this.deps.tokens.insert(trx, {
        publicId: tokenId,
        serviceId: service.id,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey,
        tokenHash: sha256(token),
        scopes: [...input.scopes],
        expiresAt,
        createdBy: input.actorId,
      });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "plugin.token.issued",
        resourceType: "plugin_service_token",
        resourceId: row.id,
        after: {
          token_id: tokenId,
          service_public_id: service.publicId,
          plugin_key: pluginKey,
          scopes: [...input.scopes],
          expires_at: expiresAt.toISOString(),
          rotated: input.rotate === true,
          revoked,
        },
      });
    });

    return { token, tokenId, expiresAt, scopes: [...input.scopes] };
  }

  async revoke(input: RevokePluginTokenInput): Promise<void> {
    const pluginKey = requirePluginScope(input);
    const tokenId = input.tokenId.trim();
    if (tokenId === "") {
      throw new AppError("not_found", 404, "plugin_token_not_found");
    }
    const existing = await this.deps.tokens.findScoped({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey,
      publicId: tokenId,
    });
    if (existing === undefined) {
      throw new AppError("not_found", 404, "plugin_token_not_found");
    }
    if (existing.status === "revoked") {
      return;
    }
    const revokedAt = (this.deps.now ?? (() => new Date()))();
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.tokens.revoke(trx, { id: existing.id, revokedAt });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "plugin.token.revoked",
        resourceType: "plugin_service_token",
        resourceId: existing.id,
        before: { plugin_key: pluginKey, scopes: existing.scopes },
        after: { token_id: tokenId, plugin_key: pluginKey, revoked_at: revokedAt.toISOString() },
      });
    });
  }

  /** Returns undefined for malformed, unknown, expired, revoked or inactive tokens. */
  async authenticate(token: string): Promise<PluginRuntimePrincipal | undefined> {
    if (typeof token !== "string" || !token.startsWith(PLUGIN_TOKEN_PREFIX)) {
      return undefined;
    }
    const row = await this.deps.tokens.findActiveByHash({
      tokenHash: sha256(token),
      now: (this.deps.now ?? (() => new Date()))(),
    });
    if (row === undefined) {
      return undefined;
    }
    return {
      tokenId: row.publicId,
      orgId: row.orgId,
      namespaceId: row.namespaceId,
      pluginKey: row.pluginKey,
      scopes: row.scopes,
      expiresAt: row.expiresAt,
    };
  }
}
