import { AppError } from "@corekg/framework";

export type SourceConnectorType =
  | "file"
  | "web"
  | "database"
  | "business_record"
  | "api"
  | "manual"
  | "confluence"
  | "google_drive"
  | "gmail"
  | "slack";

/** Provider-specific detail resolved by `fetch` instead of the list call. */
export type SourceItemDetail =
  | { url: string; contentField: string; authRef?: string; kind?: "field" }
  | { kind: "gmail_message"; url: string; authRef: string }
  | {
      kind: "google_drive";
      downloadUrl: string;
      exportUrl?: string;
      mimeType: string;
      exportMimeType?: string;
      authRef: string;
    };

export interface SourceItem {
  externalId: string;
  title?: string;
  mimeType?: string;
  revision?: string;
  content?: string;
  url?: string;
  /** Marks an item removed at the source; sync soft-deletes its document. */
  deleted?: boolean;
  /** Set by list-time connectors that resolve the body through a detail call. */
  detail?: SourceItemDetail;
}

/** Injectable HTTP transport; defaults to global fetch at call time. */
export type SourceTransport = (url: string, init: RequestInit) => Promise<Response>;

/** Structural copy of the source module's connector port. */
export interface SourceConnector {
  readonly type: SourceConnectorType;
  validateConfig(config: unknown): void;
  list(input: {
    sourceId: number;
    config: unknown;
    cursor: unknown;
    limit: number;
  }): Promise<{ items: SourceItem[]; nextCursor: unknown; exhausted: boolean }>;
  fetch(item: SourceItem): Promise<{ bytes: Buffer; mime: string; revision?: string }>;
}

export const INVALID_CONFIG = (message: string): AppError =>
  new AppError("invalid_argument", 400, message);

export function configObject(config: unknown): Record<string, unknown> {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw INVALID_CONFIG("config_required");
  }
  return config as Record<string, unknown>;
}

export function requiredString(
  config: Record<string, unknown>,
  key: string,
): string {
  const value = config[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw INVALID_CONFIG(`${key}_required`);
  }
  return value.trim();
}

export function optionalInteger(
  config: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = config[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw INVALID_CONFIG(`${key}_must_be_integer`);
  }
  return value;
}

export function optionalString(
  config: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = config[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw INVALID_CONFIG(`${key}_must_be_string`);
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function cursorObject(cursor: unknown): Record<string, unknown> {
  if (typeof cursor !== "object" || cursor === null || Array.isArray(cursor)) {
    return {};
  }
  return cursor as Record<string, unknown>;
}

export function boundedLimit(limit: number, max = 100): number {
  if (!Number.isFinite(limit)) {
    return max;
  }
  return Math.max(1, Math.min(Math.trunc(limit), max));
}
