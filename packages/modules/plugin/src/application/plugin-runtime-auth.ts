import { AppError, type NamespacePluginGate } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { PluginRuntimePrincipal, PluginRuntimeScope } from "../domain/plugin-service.js";
import type { PluginTokenService } from "./plugin-token-service.js";

/** Metadata-only record of a denied runtime request; never contains the raw token. */
export interface PluginRuntimeDeniedAudit {
  orgId: number;
  namespaceId: number | null;
  tokenId?: string;
  pluginKey?: string;
  reason: string;
  scope?: PluginRuntimeScope;
  /** Public :ns slug when the denial happened before the org was known. */
  namespacePublicId?: string;
}

export interface PluginRuntimeAuthDeps {
  tokenService: Pick<PluginTokenService, "authenticate">;
  gate: NamespacePluginGate;
  spaces: { resolve(orgId: number, publicIds: string[]): Promise<number[]> };
  auditDenied: (entry: PluginRuntimeDeniedAudit) => Promise<void>;
  now?: () => Date;
}

export interface PluginRuntimeAuthenticator {
  authenticate(request: FastifyRequest): Promise<PluginRuntimePrincipal>;
  requireScope(principal: PluginRuntimePrincipal, scope: PluginRuntimeScope): Promise<void>;
}

/** `Authorization: Bearer <token>`; anything else (missing, array, bad scheme, empty token) fails. */
const BEARER = /^Bearer\s+(\S+)$/i;

/**
 * Runtime token auth for plugin service calls (design §6.1). Every denial is
 * audited before the error is thrown; audit failures propagate (500) so a
 * broken audit path can never mask auth checks.
 */
export class PluginRuntimeAuthenticatorService implements PluginRuntimeAuthenticator {
  constructor(private readonly deps: PluginRuntimeAuthDeps) {}

  async authenticate(request: FastifyRequest): Promise<PluginRuntimePrincipal> {
    const ns = (request.params as { ns?: unknown } | undefined)?.ns;
    const namespacePublicId = typeof ns === "string" && ns !== "" ? ns : undefined;
    const header = request.headers.authorization;
    const match = typeof header === "string" ? BEARER.exec(header) : null;
    if (match === null) {
      await this.deps.auditDenied({
        orgId: 0,
        namespaceId: null,
        reason: "unauthenticated",
        ...(namespacePublicId === undefined ? {} : { namespacePublicId }),
      });
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }

    const principal = await this.deps.tokenService.authenticate(match[1] ?? "");
    if (principal === undefined) {
      await this.deps.auditDenied({
        orgId: 0,
        namespaceId: null,
        reason: "invalid_plugin_token",
        ...(namespacePublicId === undefined ? {} : { namespacePublicId }),
      });
      throw new AppError("invalid_plugin_token", 401, "invalid_plugin_token");
    }

    if (namespacePublicId !== undefined) {
      let ids: number[];
      try {
        ids = await this.deps.spaces.resolve(principal.orgId, [namespacePublicId]);
      } catch (error) {
        // The wired space directory throws not_found (never returns []) for
        // unknown/cross-org ids; treat as mismatch so existence is not leaked.
        if (error instanceof AppError && error.code === "not_found") {
          await this.deny(principal, "namespace_mismatch");
          throw new AppError("namespace_mismatch", 403, "namespace_mismatch");
        }
        throw error;
      }
      if (ids.length === 0 || ids[0] !== principal.namespaceId) {
        await this.deny(principal, "namespace_mismatch");
        throw new AppError("namespace_mismatch", 403, "namespace_mismatch");
      }
    }

    if (!(await this.deps.gate.isEnabled(principal.namespaceId, principal.pluginKey))) {
      await this.deny(principal, "plugin_disabled");
      throw new AppError("plugin_disabled", 403, "plugin_disabled");
    }
    return principal;
  }

  async requireScope(principal: PluginRuntimePrincipal, scope: PluginRuntimeScope): Promise<void> {
    if (!principal.scopes.includes(scope)) {
      await this.deny(principal, "plugin_scope_denied", scope);
      throw new AppError("plugin_scope_denied", 403, "plugin_scope_denied");
    }
  }

  private deny(principal: PluginRuntimePrincipal, reason: string, scope?: PluginRuntimeScope): Promise<void> {
    return this.deps.auditDenied({
      orgId: principal.orgId,
      namespaceId: principal.namespaceId,
      tokenId: principal.tokenId,
      pluginKey: principal.pluginKey,
      reason,
      ...(scope === undefined ? {} : { scope }),
    });
  }
}
