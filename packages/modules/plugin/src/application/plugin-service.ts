import {
  AppError,
  configSecretError,
  createId,
  withTransaction,
  type Db,
  type OutboxWriter,
  type PluginCatalog,
  type PluginManifest,
} from "@corekg/framework";
import type { EventEnvelope, NamespacePluginResponse } from "@corekg/contracts";
import { hashPluginConfig, type NamespacePluginRecord } from "../domain/namespace-plugin.js";
import type { NamespacePluginRepository } from "./ports.js";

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
  return {
    key: manifest.key,
    name: manifest.key,
    version: manifest.version,
    kinds: [...manifest.kinds],
    enabled: row?.enabled ?? manifest.defaultEnabled ?? true,
    default_enabled: manifest.defaultEnabled ?? true,
    config: row?.config ?? {},
    resource_types: [...(manifest.resourceTypes ?? [])],
    ...(ui.entry === undefined && ui.settingsPage === undefined
      ? {}
      : {
          ui: {
            ...(ui.entry === undefined ? {} : { entry: ui.entry }),
            ...(ui.settingsPage === undefined ? {} : { settings_page: ui.settingsPage }),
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
      return responseOf(manifest, row);
    });
  }
}
