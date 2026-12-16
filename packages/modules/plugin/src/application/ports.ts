import type { Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { NamespacePluginRecord } from "../domain/namespace-plugin.js";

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
