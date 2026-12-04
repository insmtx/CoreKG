import { AppError, isHttpUrl } from "@corekg/framework";
import { INVALID_CONFIG } from "./types.js";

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

/** Connectors may target a private network; metadata hosts stay blocked. */
export function assertConnectorUrl(value: string, message = "invalid_base_url"): URL {
  if (!isHttpUrl(value, { allowPrivate: true })) {
    throw INVALID_CONFIG(message);
  }
  return new URL(value);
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

export async function getJson(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): Promise<unknown> {
  const response = await fetch(url, {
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
