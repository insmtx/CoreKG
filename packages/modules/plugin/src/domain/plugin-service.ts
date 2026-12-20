/** Runtime scopes, service registry rows and token records (design §6.1, plan 3). */

export const PLUGIN_RUNTIME_SCOPES = [
  "storage:read",
  "storage:write",
  "query:register",
  "query:execute",
] as const;

export type PluginRuntimeScope = (typeof PLUGIN_RUNTIME_SCOPES)[number];

export type PluginServiceStatus = "active" | "disabled";
export type PluginTokenStatus = "active" | "revoked";

/** Row of `plugin_services`; capabilities is the raw jsonb map (`query_source` etc.). */
export interface PluginServiceRecord {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  pluginVersion: string;
  endpoint: string;
  capabilities: Record<string, unknown>;
  status: PluginServiceStatus;
  createdAt: Date;
  updatedAt: Date;
}

/** Row of `plugin_service_tokens`; `tokenHash` is sha256 hex, never the plaintext. */
export interface PluginTokenRecord {
  id: number;
  publicId: string;
  serviceId: number;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  tokenHash: string;
  scopes: PluginRuntimeScope[];
  expiresAt: Date;
  revokedAt: Date | null;
  status: PluginTokenStatus;
  createdAt: Date;
  updatedAt: Date;
}

export const PLUGIN_TOKEN_DEFAULT_DAYS = 90;
export const PLUGIN_TOKEN_MAX_DAYS = 365;

/** Key under which query-source capabilities live in `plugin_services.capabilities`. */
export const PLUGIN_QUERY_CAPABILITY_KEY = "query_source";

export const PLUGIN_CAPABILITIES_DEFAULT: Record<string, unknown> = {};
