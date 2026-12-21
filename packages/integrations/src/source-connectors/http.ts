import { AppError, isHttpUrl } from "@corekg/framework";
import { INVALID_CONFIG, type SourceTransport } from "./types.js";

export const INVALID_UPSTREAM = (message: string): AppError =>
  new AppError("source_fetch_failed", 502, message);

/** Reads a `SOURCE_*` env secret; secrets never live in source config. */
export function readSecret(ref: string): string {
  const value = process.env[ref];
  if (value === undefined || value.trim() === "") {
    throw new AppError("invalid_argument", 400, `secret_not_configured:${ref}`);
  }
  return value.trim();
}

export function assertAuthRef(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  if (typeof value !== "string" || !/^SOURCE_[A-Z0-9_]+$/.test(value)) {
    throw INVALID_CONFIG(`${key}_must_start_with_SOURCE_`);
  }
  return value;
}

/** Only `Bearer` and `Basic` header values are accepted from the secret. */
export function authHeader(ref: string): Record<string, string> {
  const value = readSecret(ref);
  if (!/^(Bearer|Basic) \S+$/i.test(value)) {
    throw INVALID_CONFIG(`${ref}_must_be_bearer_or_basic`);
  }
  return { authorization: value };
}

/** OAuth/provider tokens: accepts a full `Bearer`/`Basic` value or a raw token. */
export function tokenHeader(ref: string): Record<string, string> {
  const value = readSecret(ref);
  if (/^(Bearer|Basic)\s+\S+$/i.test(value)) {
    return { authorization: value };
  }
  if (!/^\S+$/.test(value)) {
    throw INVALID_CONFIG(`${ref}_must_be_a_token`);
  }
  return { authorization: `Bearer ${value}` };
}

/** Confluence Cloud accepts email + API token (Basic) or an OAuth Bearer token. */
export function confluenceAuthHeader(
  ref: string,
  email: string | undefined,
): Record<string, string> {
  const value = readSecret(ref);
  if (/^(Bearer|Basic)\s+\S+$/i.test(value)) {
    return { authorization: value };
  }
  if (!/^\S+$/.test(value)) {
    throw INVALID_CONFIG(`${ref}_must_be_a_token`);
  }
  if (email !== undefined) {
    const encoded = Buffer.from(`${email}:${value}`, "utf8").toString("base64");
    return { authorization: `Basic ${encoded}` };
  }
  return { authorization: `Bearer ${value}` };
}

/** Connectors may target a private network; metadata hosts stay blocked. */
export function assertConnectorUrl(value: string, message = "invalid_base_url"): URL {
  if (!isHttpUrl(value, { allowPrivate: true })) {
    throw INVALID_CONFIG(message);
  }
  return new URL(value);
}

export function joinUrl(baseUrl: string, path: string): URL {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const relative = path.startsWith("/") ? path.slice(1) : path;
  return new URL(relative, base);
}

export function jsonPath(value: unknown, path: string): unknown {
  if (path === "") {
    return value;
  }
  let current = value;
  for (const segment of path.split(".")) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function textOf(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === undefined || value === null) {
    return "";
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function itemsOf(json: unknown, path: string): unknown[] {
  const value = jsonPath(json, path);
  if (!Array.isArray(value)) {
    throw INVALID_UPSTREAM("response_items_missing");
  }
  return value;
}

export function defaultTransport(): SourceTransport {
  return (url, init) => fetch(url, init);
}

export async function getJsonWith(
  transport: SourceTransport,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): Promise<unknown> {
  const response = await transport(url, {
    method: init.method,
    headers: {
      accept: "application/json",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: init.body }),
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw INVALID_UPSTREAM(`upstream_status_${response.status}`);
  }
  return response.json();
}

export async function getJson(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): Promise<unknown> {
  return getJsonWith(defaultTransport(), url, init);
}

export async function getBytes(
  transport: SourceTransport,
  url: string,
  headers: Record<string, string>,
): Promise<{ bytes: Buffer; mime: string }> {
  const response = await transport(url, {
    method: "GET",
    headers: { accept: "*/*", ...headers },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw INVALID_UPSTREAM(`upstream_status_${response.status}`);
  }
  const mime = (response.headers.get("content-type") ?? "application/octet-stream")
    .split(";")[0]!
    .trim()
    .toLowerCase();
  return { bytes: Buffer.from(await response.arrayBuffer()), mime };
}

export function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "- ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(value: string): string {
  return value
    .replaceAll(/&nbsp;/gi, " ")
    .replaceAll(/&amp;/gi, "&")
    .replaceAll(/&lt;/gi, "<")
    .replaceAll(/&gt;/gi, ">")
    .replaceAll(/&quot;/gi, '"')
    .replaceAll(/&#39;/gi, "'");
}

export function escapeQuoted(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

export function escapeSingleQuoted(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}
