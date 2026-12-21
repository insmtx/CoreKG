import { AppError } from "@corekg/framework";
import {
  pluginQuerySourceCapabilitySchema,
  type PluginQuerySourceCapability,
} from "@corekg/contracts";
import { PLUGIN_QUERY_CAPABILITY_KEY, type PluginServiceRecord } from "../domain/plugin-service.js";
import type { PluginServiceRepository } from "./ports.js";

/** One declared query source flattened against its owning service. */
export interface PluginQuerySourceDeclaration {
  pluginKey: string;
  pluginVersion: string;
  endpoint: string;
  capability: PluginQuerySourceCapability;
}

/** Public view of an active plugin service, capabilities included. */
export interface PluginServiceDirectoryEntry {
  pluginKey: string;
  pluginVersion: string;
  endpoint: string;
  capabilities: Record<string, unknown>;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireIds(input: { orgId: number; namespaceId: number }): void {
  if (
    !Number.isInteger(input.orgId) ||
    input.orgId <= 0 ||
    !Number.isInteger(input.namespaceId) ||
    input.namespaceId <= 0
  ) {
    throw invalid("invalid_namespace");
  }
}

function entryOf(row: PluginServiceRecord): PluginServiceDirectoryEntry {
  return {
    pluginKey: row.pluginKey,
    pluginVersion: row.pluginVersion,
    endpoint: row.endpoint,
    capabilities: row.capabilities,
  };
}

/** Read-only lookup of active plugin services and their query-source declarations. */
export class PluginServiceDirectory {
  constructor(private readonly deps: { repository: Pick<PluginServiceRepository, "list" | "findActive"> }) {}

  /** All valid declarations across active services in one namespace, sorted. */
  async listQuerySources(input: {
    orgId: number;
    namespaceId: number;
  }): Promise<PluginQuerySourceDeclaration[]> {
    requireIds(input);
    const out: PluginQuerySourceDeclaration[] = [];
    for (const row of await this.deps.repository.list(input)) {
      if (row.status !== "active") {
        continue;
      }
      const declared = row.capabilities[PLUGIN_QUERY_CAPABILITY_KEY];
      if (!isRecord(declared)) {
        continue;
      }
      for (const [name, capability] of Object.entries(declared)) {
        const parsed = pluginQuerySourceCapabilitySchema.safeParse(capability);
        if (!parsed.success || parsed.data.name !== name) {
          continue;
        }
        out.push({
          pluginKey: row.pluginKey,
          pluginVersion: row.pluginVersion,
          endpoint: row.endpoint,
          capability: parsed.data,
        });
      }
    }
    return out.sort(
      (a, b) => a.pluginKey.localeCompare(b.pluginKey) || a.capability.name.localeCompare(b.capability.name),
    );
  }

  async findActive(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<PluginServiceDirectoryEntry | undefined> {
    requireIds(input);
    const key = input.pluginKey.trim();
    if (key === "") {
      throw invalid("invalid_plugin_key");
    }
    const row = await this.deps.repository.findActive({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey: key,
    });
    return row === undefined ? undefined : entryOf(row);
  }
}
