import {
  AppError,
  createId,
  withTransaction,
  writeAuditLog,
  type Db,
  type NamespacePluginGate,
} from "@corekg/framework";
import { pluginQuerySourceCapabilitySchema } from "@corekg/contracts";
import {
  PLUGIN_QUERY_CAPABILITY_KEY,
  assertPluginServiceEndpoint,
  requirePluginScope,
  type PluginServiceRecord,
} from "../domain/plugin-service.js";
import type { PluginServiceRepository } from "./ports.js";

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `query_source` is a map of source name -> declared capability; other keys pass through. */
function validateCapabilities(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) {
    throw invalid("invalid_capabilities");
  }
  const declared = raw[PLUGIN_QUERY_CAPABILITY_KEY];
  if (declared === undefined) {
    return raw;
  }
  if (!isRecord(declared)) {
    throw invalid("invalid_capabilities");
  }
  for (const [name, capability] of Object.entries(declared)) {
    const parsed = pluginQuerySourceCapabilitySchema.safeParse(capability);
    if (!parsed.success || parsed.data.name !== name) {
      throw invalid("invalid_capabilities");
    }
  }
  return raw;
}

/** Audit metadata only: never the raw capability payloads, never secrets. */
const auditOf = (row: PluginServiceRecord): Record<string, unknown> => ({
  plugin_key: row.pluginKey,
  plugin_version: row.pluginVersion,
  endpoint: row.endpoint,
  capability_keys: Object.keys(row.capabilities).sort(),
});

export interface PluginServiceRegistryDeps {
  db: Db;
  repository: PluginServiceRepository;
  gate: NamespacePluginGate;
  allowedHosts: string[];
}

export interface RegisterPluginServiceInput {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  actorId: number;
  endpoint: string;
  pluginVersion: string;
  /** Omitted keeps the capabilities already stored for this plugin. */
  capabilities?: Record<string, unknown>;
}

/** Registry of plugin HTTP services a namespace may call back (design §6.1). */
export class PluginServiceRegistry {
  constructor(private readonly deps: PluginServiceRegistryDeps) {}

  async register(input: RegisterPluginServiceInput): Promise<PluginServiceRecord> {
    const pluginKey = requirePluginScope(input);
    const pluginVersion = input.pluginVersion.trim();
    if (pluginVersion === "" || pluginVersion.length > 64) {
      throw invalid("invalid_plugin_version");
    }
    if (!(await this.deps.gate.isEnabled(input.namespaceId, pluginKey))) {
      throw new AppError("plugin_disabled", 409, `plugin_disabled:${pluginKey}`);
    }
    await this.deps.gate.requireEnabled(input.namespaceId, pluginKey);
    const endpoint = assertPluginServiceEndpoint(input.endpoint, this.deps.allowedHosts);
    const capabilities =
      input.capabilities === undefined ? undefined : validateCapabilities(input.capabilities);

    return withTransaction(this.deps.db, async (trx) => {
      const before = await this.deps.repository.findActive({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey,
      });
      const row = await this.deps.repository.upsertActive(trx, {
        // The row keeps its first public id: `upsertActive` never overwrites it.
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey,
        pluginVersion,
        endpoint,
        capabilities: capabilities ?? before?.capabilities ?? {},
        createdBy: input.actorId,
      });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "plugin.service.registered",
        resourceType: "plugin_service",
        resourceId: row.id,
        ...(before === undefined ? {} : { before: auditOf(before) }),
        after: auditOf(row),
      });
      return row;
    });
  }

  async list(orgId: number, namespaceId: number): Promise<PluginServiceRecord[]> {
    if (!Number.isInteger(orgId) || orgId <= 0 || !Number.isInteger(namespaceId) || namespaceId <= 0) {
      throw invalid("invalid_namespace");
    }
    return this.deps.repository.list({ orgId, namespaceId });
  }

  async getActive(
    orgId: number,
    namespaceId: number,
    pluginKey: string,
  ): Promise<PluginServiceRecord | undefined> {
    if (!Number.isInteger(orgId) || orgId <= 0 || !Number.isInteger(namespaceId) || namespaceId <= 0) {
      throw invalid("invalid_namespace");
    }
    const key = pluginKey.trim();
    if (key === "") {
      throw invalid("invalid_plugin_key");
    }
    return this.deps.repository.findActive({ orgId, namespaceId, pluginKey: key });
  }
}
