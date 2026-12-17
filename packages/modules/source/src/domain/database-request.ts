export const DATABASE_REQUEST_KINDS = ["access", "execute"] as const;
export type DatabaseRequestKind = (typeof DATABASE_REQUEST_KINDS)[number];

export const DATABASE_REQUEST_ACTIONS = ["query", "execute"] as const;
export type DatabaseRequestAction = (typeof DATABASE_REQUEST_ACTIONS)[number];

export const DATABASE_REQUEST_STATUSES = [
  "pending",
  "executing",
  "granted",
  "completed",
  "denied",
  "failed",
  "unknown",
  "unavailable",
] as const;
export type DatabaseRequestStatus = (typeof DATABASE_REQUEST_STATUSES)[number];

export const DATABASE_REQUEST_DECISIONS = ["deny", "once", "read"] as const;
export type DatabaseRequestDecision = (typeof DATABASE_REQUEST_DECISIONS)[number];

export function isDatabaseRequestStatus(value: unknown): value is DatabaseRequestStatus {
  return (
    typeof value === "string" &&
    (DATABASE_REQUEST_STATUSES as readonly string[]).includes(value)
  );
}
