import { AppError } from "@corekg/framework";
import { DEFAULT_READONLY_LIMITS } from "./database-query.js";
import type { DatabaseDriver } from "./database-types.js";

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** Validates bound parameters; large integers must already be strings. */
export function validateDatabaseParams(params: unknown): unknown[] {
  if (params === undefined) {
    return [];
  }
  if (!Array.isArray(params)) {
    throw new AppError("invalid_argument", 400, "invalid_argument");
  }
  if (params.length > DEFAULT_READONLY_LIMITS.maxParams) {
    throw new AppError("invalid_argument", 400, "too_many_parameters");
  }
  return params.map((value) => {
    if (value === null || typeof value === "boolean" || typeof value === "string") {
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value) || Math.abs(value) > MAX_SAFE) {
        throw new AppError("invalid_argument", 400, "invalid_argument");
      }
      return value;
    }
    throw new AppError("invalid_argument", 400, "invalid_argument");
  });
}

/** Formats raw rows and truncates at the shared row/byte budget. */
export function formatDatabaseRows(
  rawRows: readonly (readonly unknown[])[],
  driver: DatabaseDriver,
  limits: { maxRows: number; maxBytes: number } = DEFAULT_READONLY_LIMITS,
): { rows: (string | null)[][]; truncated: boolean } {
  const rows: (string | null)[][] = [];
  let bytes = 0;
  for (const raw of rawRows) {
    if (rows.length >= limits.maxRows) {
      return { rows, truncated: true };
    }
    const cells = raw.map((value) => formatDatabaseCell(value, driver));
    const size = Buffer.byteLength(JSON.stringify(cells));
    if (bytes + size > limits.maxBytes) {
      return { rows, truncated: true };
    }
    bytes += size;
    rows.push(cells);
  }
  return { rows, truncated: false };
}

/** Formats a database cell as text while preserving nulls and exact numerics. */
export function formatDatabaseCell(value: unknown, driver: DatabaseDriver): string | null {
  void driver;
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString("hex")}`;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}
