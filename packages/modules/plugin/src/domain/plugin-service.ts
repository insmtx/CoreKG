/** Runtime scopes, service registry rows and token records (design §6.1, plan 3). */

import { AppError, assertPublicHttpUrl, isPrivateHost } from "@corekg/framework";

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

/** Plaintext runtime tokens carry this prefix so lookups can reject junk cheaply. */
export const PLUGIN_TOKEN_PREFIX = "ckp_";

/** Identity of a plugin service after its runtime token has been authenticated. */
export interface PluginRuntimePrincipal {
  tokenId: string;
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  scopes: PluginRuntimeScope[];
  expiresAt: Date;
}

/** Comma-separated host list (`PLUGIN_ALLOWED_HOSTS`) into lowercase hostnames. */
export function parseAllowedHosts(raw: string): string[] {
  return raw
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== "");
}

const METADATA_HOSTS = new Set([
  "metadata",
  "metadata.google.internal",
  "fd00:ec2::254",
  "[fd00:ec2::254]",
]);

/**
 * Endpoint a CoreKG server may call back: http(s), no credentials, no cloud
 * metadata address. Private hosts need an explicit allowlist entry.
 */
export function assertPluginServiceEndpoint(endpoint: string, allowedHosts: string[]): string {
  const invalidUrl = (): AppError => new AppError("invalid_argument", 400, "invalid_url");
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    throw invalidUrl();
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalidUrl();
  }
  if (url.username !== "" || url.password !== "") {
    throw invalidUrl();
  }
  const host = url.hostname.toLowerCase();
  if (METADATA_HOSTS.has(host)) {
    throw invalidUrl();
  }
  if (isPrivateHost(host)) {
    if (!allowedHosts.includes(host)) {
      throw invalidUrl();
    }
    return url.toString();
  }
  return assertPublicHttpUrl(url.toString()).toString();
}

/**
 * Shared validation for every plugin service/token write: positive tenant ids,
 * a real actor and a catalog-shaped plugin key (`acme.search`).
 */
export function requirePluginScope(input: {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  actorId: number;
}): string {
  if (
    !Number.isInteger(input.orgId) ||
    input.orgId <= 0 ||
    !Number.isInteger(input.namespaceId) ||
    input.namespaceId <= 0
  ) {
    throw new AppError("invalid_argument", 400, "invalid_namespace");
  }
  if (!Number.isInteger(input.actorId) || input.actorId < 0) {
    throw new AppError("invalid_argument", 400, "invalid_actor");
  }
  const key = input.pluginKey.trim();
  if (key === "" || key.length > 128 || /\s/.test(key)) {
    throw new AppError("invalid_argument", 400, "invalid_plugin_key");
  }
  return key;
}
