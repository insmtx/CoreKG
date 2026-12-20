import {
  AppError,
  createId,
  getRequestContext,
  withTransaction,
  writeAuditLog,
  PostgresOutboxWriter,
  type Db,
  type NamespacePluginGate,
  type OutboxWriter,
} from "@corekg/framework";
import {
  pluginQuerySourceCapabilitySchema,
  type EventEnvelope,
  type PluginQuerySourceCapability,
} from "@corekg/contracts";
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

export interface PutPluginQuerySourceInput {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  name: string;
  capability: unknown;
  actorId?: number | null;
  tokenId?: string;
}

export interface DeletePluginQuerySourceInput {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  name: string;
  actorId?: number | null;
  tokenId?: string;
}

export interface ListDeclaredQuerySourcesInput {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
}

/** Positive tenant ids + a real plugin key; actor is optional (routes pass null). */
function requireQueryScope(input: {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  actorId?: number | null;
}): string {
  if (
    !Number.isInteger(input.orgId) ||
    input.orgId <= 0 ||
    !Number.isInteger(input.namespaceId) ||
    input.namespaceId <= 0
  ) {
    throw new AppError("invalid_argument", 400, "invalid_namespace");
  }
  if (
    input.actorId !== undefined &&
    input.actorId !== null &&
    (!Number.isInteger(input.actorId) || input.actorId < 0)
  ) {
    throw new AppError("invalid_argument", 400, "invalid_actor");
  }
  const key = input.pluginKey.trim();
  if (key === "" || key.length > 128 || /\s/.test(key)) {
    throw new AppError("invalid_argument", 400, "invalid_plugin_key");
  }
  return key;
}

/** Extracts the stored `query_source` map, treating malformed values as empty. */
function declaredMap(capabilities: Record<string, unknown>): Record<string, unknown> {
  const declared = capabilities[PLUGIN_QUERY_CAPABILITY_KEY];
  return isRecord(declared) ? declared : {};
}

export interface PluginServiceRegistryDeps {
  db: Db;
  repository: PluginServiceRepository;
  gate: NamespacePluginGate;
  allowedHosts: string[];
  outbox?: OutboxWriter;
  now?: () => Date;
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
  private readonly outbox: OutboxWriter;

  constructor(private readonly deps: PluginServiceRegistryDeps) {
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
  }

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

  /** Declares (or replaces) one query-source capability on the active service. */
  async putQuerySource(input: PutPluginQuerySourceInput): Promise<PluginQuerySourceCapability> {
    const pluginKey = requireQueryScope(input);
    const parsed = pluginQuerySourceCapabilitySchema.safeParse(input.capability);
    if (!parsed.success) {
      throw invalid("invalid_query_source");
    }
    if (parsed.data.name !== input.name) {
      throw invalid("query_source_name_mismatch");
    }
    const capability = parsed.data;
    return withTransaction(this.deps.db, async (trx) => {
      const row = await this.deps.repository.lockActive(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey,
      });
      if (row === undefined) {
        throw new AppError("plugin_service_not_found", 404, "plugin_service_not_found");
      }
      const next = {
        ...declaredMap(row.capabilities),
        [capability.name]: capability,
      };
      const updated = await this.deps.repository.updateCapabilities(trx, {
        id: row.id,
        capabilities: { ...row.capabilities, [PLUGIN_QUERY_CAPABILITY_KEY]: next },
      });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId ?? null,
        action: "plugin.query_source.declared",
        resourceType: "plugin_service",
        resourceId: row.id,
        after: querySourceAudit(updated, capability.name, input.tokenId),
      });
      await this.outbox.append(trx, {
        ...this.envelope(input, row),
        payload: { plugin_key: pluginKey, source_name: capability.name, action: "declared" },
      });
      return capability;
    });
  }

  /** Removes one query-source declaration; the (possibly empty) map stays behind. */
  async deleteQuerySource(input: DeletePluginQuerySourceInput): Promise<void> {
    const pluginKey = requireQueryScope(input);
    const name = input.name;
    if (typeof name !== "string" || name.trim() === "" || name.length > 64) {
      throw invalid("invalid_query_source");
    }
    await withTransaction(this.deps.db, async (trx) => {
      const row = await this.deps.repository.lockActive(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey,
      });
      if (row === undefined) {
        throw new AppError("plugin_service_not_found", 404, "plugin_service_not_found");
      }
      const map = declaredMap(row.capabilities);
      if (!Object.prototype.hasOwnProperty.call(map, name)) {
        throw new AppError("query_source_not_found", 404, "query_source_not_found");
      }
      const next = { ...map };
      delete next[name];
      const updated = await this.deps.repository.updateCapabilities(trx, {
        id: row.id,
        capabilities: { ...row.capabilities, [PLUGIN_QUERY_CAPABILITY_KEY]: next },
      });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId ?? null,
        action: "plugin.query_source.removed",
        resourceType: "plugin_service",
        resourceId: row.id,
        after: querySourceAudit(updated, name, input.tokenId),
      });
      await this.outbox.append(trx, {
        ...this.envelope(input, row),
        payload: { plugin_key: pluginKey, source_name: name, action: "removed" },
      });
    });
  }

  /** Currently declared, valid query-source capabilities for one active service. */
  async listQuerySources(input: ListDeclaredQuerySourcesInput): Promise<PluginQuerySourceCapability[]> {
    const pluginKey = requireQueryScope(input);
    const row = await this.deps.repository.findActive({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey,
    });
    if (row === undefined) {
      throw new AppError("plugin_service_not_found", 404, "plugin_service_not_found");
    }
    return validCapabilities(declaredMap(row.capabilities)).sort((a, b) => a.name.localeCompare(b.name));
  }

  private envelope(
    input: { orgId: number; namespaceId: number },
    row: PluginServiceRecord,
  ): Omit<EventEnvelope, "payload"> {
    return {
      event_id: createId(),
      event_type: "plugin_query_source.updated",
      event_version: 1,
      aggregate_type: "plugin_service",
      aggregate_id: String(row.id),
      aggregate_version: 1,
      org_id: String(input.orgId),
      namespace_id: String(input.namespaceId),
      occurred_at: (this.deps.now?.() ?? new Date()).toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
    };
  }
}

/** Metadata-only audit shape; never the capability body, never token material. */
function querySourceAudit(
  row: PluginServiceRecord,
  sourceName: string,
  tokenId: string | undefined,
): Record<string, unknown> {
  return {
    plugin_key: row.pluginKey,
    source_name: sourceName,
    plugin_version: row.pluginVersion,
    auth_ref: tokenId ?? null,
  };
}

function validCapabilities(map: Record<string, unknown>): PluginQuerySourceCapability[] {
  const out: PluginQuerySourceCapability[] = [];
  for (const [name, capability] of Object.entries(map)) {
    const parsed = pluginQuerySourceCapabilitySchema.safeParse(capability);
    if (parsed.success && parsed.data.name === name) {
      out.push(parsed.data);
    }
  }
  return out;
}
