import { AppError } from "@corekg/framework";

export type SourceConnectorType =
  | "file"
  | "web"
  | "database"
  | "business_record"
  | "api"
  | "manual";

export interface SourceItem {
  externalId: string;
  title?: string;
  mimeType?: string;
  revision?: string;
  content?: string;
  url?: string;
  /** Set by list-time connectors that resolve the body through a detail call. */
  detail?: { url: string; contentField: string; authRef?: string };
}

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
