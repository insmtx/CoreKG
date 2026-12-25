import {
  AppError,
  configSecretError,
  createId,
  withTransaction,
  writeAuditLog,
  type Db,
  type OutboxWriter,
  type PluginCatalog,
  type PluginManifest,
} from "@corekg/framework";
import type {
  EventEnvelope,
  NamespacePluginResponse,
  PluginConfigFieldSchema,
  PluginConfigSchema,
} from "@corekg/contracts";
import { z } from "zod";
import { hashPluginConfig, type NamespacePluginRecord } from "../domain/namespace-plugin.js";
import type { NamespacePluginRepository } from "./ports.js";

const SUPPORTED_TYPES = new Set(["string", "number", "integer", "boolean", "array"]);
const FIELD_KEYS = new Set([
  "type",
  "description",
  "enum",
  "items",
  "default",
  "minimum",
  "exclusiveMinimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "pattern",
]);

function unsupported(): PluginConfigSchema {
  return { type: "object", properties: {}, additionalProperties: false, unsupported: true };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldOf(raw: unknown): PluginConfigFieldSchema | undefined {
  if (!isRecord(raw) || typeof raw.type !== "string" || !SUPPORTED_TYPES.has(raw.type)) {
    return undefined;
  }
  const out: Record<string, unknown> = { type: raw.type };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "type") continue;
    if (!FIELD_KEYS.has(key) || value === undefined) return undefined;
    if (key === "enum") {
      if (
        !Array.isArray(value) ||
        !value.every((item) => typeof item === "string" || typeof item === "number")
      ) {
        return undefined;
      }
    } else if (key === "items") {
      const item = fieldOf(value);
      if (item === undefined) return undefined;
      out.items = item;
      continue;
    } else if (key === "description" || key === "pattern") {
      if (typeof value !== "string") return undefined;
    } else if (
      key === "minimum" ||
      key === "exclusiveMinimum" ||
      key === "maximum" ||
      key === "minLength" ||
      key === "maxLength" ||
      key === "minItems"
    ) {
      if (typeof value !== "number") return undefined;
    }
    out[key] = value;
  }
  return out as unknown as PluginConfigFieldSchema;
}

export function schemaOf(configSchema: z.ZodType): PluginConfigSchema {
  try {
    const raw: unknown = z.toJSONSchema(configSchema);
    if (!isRecord(raw) || raw.type !== "object" || !isRecord(raw.properties)) {
      return unsupported();
    }
    const properties: Record<string, PluginConfigFieldSchema> = {};
    for (const [key, value] of Object.entries(raw.properties)) {
      const field = fieldOf(value);
      if (field === undefined) return unsupported();
      properties[key] = field;
    }
    const result: PluginConfigSchema = { type: "object", properties };
    if (Array.isArray(raw.required) && raw.required.length > 0) {
      if (!raw.required.every((item) => typeof item === "string")) return unsupported();
      result.required = raw.required as string[];
    }
    if (typeof raw.additionalProperties === "boolean") {
      result.additionalProperties = raw.additionalProperties;
    }
    return result;
  } catch {
    return unsupported();
  }
}

export interface NamespacePluginServiceDeps {
  db: Db;
  repository: NamespacePluginRepository;
  catalog: PluginCatalog;
  outbox: OutboxWriter;
  now?: () => Date;
}

export interface UpdateNamespacePluginInput {
  orgId: number;
  namespaceId: number;
  actorId: number;
  key: string;
  enabled?: boolean;
  config?: unknown;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

/** v1 shows the manifest key as the display name; no row means catalog defaults. */
function responseOf(
  manifest: PluginManifest,
  row: NamespacePluginRecord | undefined,
): NamespacePluginResponse {
  const ui = manifest.ui ?? {};
  const capability = manifest.import;
  return {
    key: manifest.key,
    name: manifest.key,
    version: manifest.version,
    kinds: [...manifest.kinds],
    enabled: row?.enabled ?? manifest.defaultEnabled ?? true,
    default_enabled: manifest.defaultEnabled ?? true,
    config: row?.config ?? {},
    config_schema: schemaOf(manifest.configSchema),
    resource_types: [...(manifest.resourceTypes ?? [])],
    stage: manifest.stage === true,
    inputs: manifest.inputs.map((contract) => ({ ...contract })),
    outputs: manifest.outputs.map((contract) => ({ ...contract })),
    ...(ui.entry === undefined && ui.settingsPage === undefined
      ? {}
      : {
          ui: {
            ...(ui.entry === undefined ? {} : { entry: ui.entry }),
            ...(ui.settingsPage === undefined ? {} : { settings_page: ui.settingsPage }),
          },
        }),
    ...(capability === undefined
      ? {}
      : {
          import: {
            formats: [...capability.formats],
            max_file_bytes: capability.maxFileBytes,
            max_text_chars: capability.maxTextChars,
            max_items: capability.maxItems,
            targets: capability.targets.map((target) => ({
              key: target.key,
              preview_path: target.previewPath,
              bulk_path: target.bulkPath,
            })),
          },
        }),
  };
}

export class NamespacePluginService {
  constructor(private readonly deps: NamespacePluginServiceDeps) {}

  async list(orgId: number, namespaceId: number): Promise<NamespacePluginResponse[]> {
    const rows = await this.deps.repository.listActive({ orgId, namespaceId });
    return this.deps.catalog.list().map((manifest) =>
      responseOf(
        manifest,
        rows.find(
          (row) =>
            row.pluginKey === manifest.key && row.pluginVersion === manifest.version,
        ),
      ),
    );
  }

  async update(input: UpdateNamespacePluginInput): Promise<NamespacePluginResponse> {
    const manifest = this.deps.catalog.getByKey(input.key);
    if (manifest === undefined) {
      throw new AppError("not_found", 404, "plugin_not_found");
    }
    const existing = await this.deps.repository.findActive({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey: input.key,
    });
    const enabled = input.enabled ?? existing?.enabled ?? manifest.defaultEnabled ?? true;
    let config: unknown;
    let configHash: string;
    if (input.config === undefined) {
      // Toggling only `enabled` must not wipe the stored config.
      config = existing?.config ?? {};
      configHash = existing?.configHash ?? hashPluginConfig(config);
    } else {
      const parsed = manifest.configSchema.safeParse(input.config);
      if (!parsed.success) {
        throw invalid("invalid_plugin_config");
      }
      const secretError = configSecretError(parsed.data);
      if (secretError !== undefined) {
        throw invalid(secretError);
      }
      const stored = parsed.data ?? {};
      config = stored;
      configHash = hashPluginConfig(stored);
    }

    return withTransaction(this.deps.db, async (trx) => {
      const row = await this.deps.repository.upsert(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey: manifest.key,
        pluginVersion: manifest.version,
        enabled,
        config,
        configHash,
        createdBy: input.actorId,
      });
      const now = (this.deps.now ?? (() => new Date()))().toISOString();
      const envelope = (): Omit<EventEnvelope, "event_type" | "payload"> => ({
        event_id: createId(),
        event_version: 1,
        aggregate_type: "namespace_plugin",
        aggregate_id: String(row.id),
        aggregate_version: 1,
        org_id: String(input.orgId),
        namespace_id: String(input.namespaceId),
        occurred_at: now,
        trace_id: createId(),
      });
      if (input.enabled !== undefined) {
        await this.deps.outbox.append(trx, {
          ...envelope(),
          event_type: input.enabled ? "namespace.plugin.enabled" : "namespace.plugin.disabled",
          payload: {
            namespace_id: String(input.namespaceId),
            plugin_key: manifest.key,
            plugin_version: manifest.version,
          },
        });
      }
      if (input.config !== undefined) {
        await this.deps.outbox.append(trx, {
          ...envelope(),
          event_type: "namespace.plugin.configured",
          payload: {
            namespace_id: String(input.namespaceId),
            plugin_key: manifest.key,
            plugin_version: manifest.version,
            config_hash: configHash,
          },
        });
      }
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: input.actorId,
        action: "namespace.plugin.configured",
        resourceType: "namespace_plugin",
        resourceId: row.id,
        ...(existing === undefined
          ? {}
          : {
              before: {
                plugin_key: existing.pluginKey,
                plugin_version: existing.pluginVersion,
                enabled: existing.enabled,
                config_hash: existing.configHash,
              },
            }),
        after: {
          plugin_key: row.pluginKey,
          plugin_version: row.pluginVersion,
          enabled: row.enabled,
          config_hash: row.configHash,
        },
      });
      return responseOf(manifest, row);
    });
  }
}
