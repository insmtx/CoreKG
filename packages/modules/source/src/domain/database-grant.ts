import type { DatabaseConnectionStatus } from "./connection.js";

export const DATABASE_GRANT_LEVELS = ["read", "ask", "write", "none"] as const;
export type DatabaseGrantLevel = (typeof DATABASE_GRANT_LEVELS)[number];
export type DatabaseDefaultGrantLevel = Exclude<DatabaseGrantLevel, "none">;
export type DatabaseGrantStatus = "active" | "archived";

export interface DatabaseConnectionGrant {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  connectionId: number;
  apiKeyId: number | null;
  level: DatabaseGrantLevel;
  status: DatabaseGrantStatus;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}

export function isDatabaseGrantLevel(value: unknown): value is DatabaseGrantLevel {
  return (
    typeof value === "string" &&
    (DATABASE_GRANT_LEVELS as readonly string[]).includes(value)
  );
}

/** Non-active connections never grant access; overrides win over defaults. */
export function effectiveGrantLevel(
  connectionStatus: DatabaseConnectionStatus,
  override: DatabaseGrantLevel | null | undefined,
  defaultLevel: DatabaseGrantLevel | null | undefined,
): DatabaseGrantLevel {
  if (connectionStatus !== "active") {
    return "none";
  }
  if (override !== null && override !== undefined) {
    return override;
  }
  if (
    defaultLevel !== null &&
    defaultLevel !== undefined &&
    defaultLevel !== "none"
  ) {
    return defaultLevel;
  }
  return "none";
}
