import { createHash } from "node:crypto";

export type PluginStatus = "active" | "archived";

/** Install state of one plugin inside one namespace. */
export interface NamespacePluginRecord {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  pluginVersion: string;
  enabled: boolean;
  config: unknown;
  configHash: string;
  status: PluginStatus;
}

/** Stable config fingerprint; missing config hashes as `{}`. */
export function hashPluginConfig(config: unknown): string {
  return createHash("sha256").update(JSON.stringify(config ?? {})).digest("hex");
}
