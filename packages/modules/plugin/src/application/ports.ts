import type { Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { NamespacePluginRecord } from "../domain/namespace-plugin.js";
import type {
  PluginRuntimeScope,
  PluginServiceRecord,
  PluginTokenRecord,
} from "../domain/plugin-service.js";

export type Trx = Transaction<Database>;

export interface UpsertNamespacePluginInput {
  publicId: string;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  pluginVersion: string;
  enabled: boolean;
  config: unknown;
  configHash: string;
  createdBy: number;
}

export interface NamespacePluginRepository {
  listActive(input: { orgId: number; namespaceId: number }): Promise<NamespacePluginRecord[]>;
  findActive(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<NamespacePluginRecord | undefined>;
  upsert(trx: Trx, input: UpsertNamespacePluginInput): Promise<NamespacePluginRecord>;
}

export interface UpsertPluginServiceInput {
  publicId: string;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  pluginVersion: string;
  endpoint: string;
  /** Already resolved (existing capabilities preserved by the caller). */
  capabilities: Record<string, unknown>;
  createdBy: number;
}

/** `plugin_services` writes stay in the plugin module; `updateStatus` arrives with T6. */
export interface PluginServiceRepository {
  list(input: { orgId: number; namespaceId: number }): Promise<PluginServiceRecord[]>;
  findActive(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
  }): Promise<PluginServiceRecord | undefined>;
  upsertActive(trx: Trx, input: UpsertPluginServiceInput): Promise<PluginServiceRecord>;
}

export interface InsertPluginTokenInput {
  publicId: string;
  serviceId: number;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  tokenHash: string;
  scopes: PluginRuntimeScope[];
  expiresAt: Date;
  createdBy: number;
}

export interface PluginTokenRepository {
  findScoped(input: {
    orgId: number;
    namespaceId: number;
    pluginKey: string;
    publicId: string;
  }): Promise<PluginTokenRecord | undefined>;
  /** Active, unexpired token whose service is still active. */
  findActiveByHash(input: { tokenHash: string; now: Date }): Promise<PluginTokenRecord | undefined>;
  insert(trx: Trx, input: InsertPluginTokenInput): Promise<PluginTokenRecord>;
  revoke(trx: Trx, input: { id: number; revokedAt: Date }): Promise<void>;
  revokeActiveForService(trx: Trx, input: { serviceId: number; revokedAt: Date }): Promise<number>;
}
