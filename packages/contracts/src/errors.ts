export type ErrorCode =
  | "invalid_argument"
  | "unauthenticated"
  | "permission_denied"
  | "not_found"
  | "rate_limited"
  | "not_implemented"
  | "degraded"
  | "internal";

/** Public error code -> HTTP status. Keep in sync with docs/plans task 2. */
export const ERROR_STATUS = {
  invalid_argument: 400,
  unauthenticated: 401,
  permission_denied: 403,
  not_found: 404,
  rate_limited: 429,
  not_implemented: 501,
  degraded: 200,
  internal: 500,
} as const satisfies Record<ErrorCode, number>;

export function statusOf(code: ErrorCode): number {
  return ERROR_STATUS[code];
}

export interface ApiError {
  code: ErrorCode;
  message: string;
  trace_id: string;
  details?: Record<string, unknown>;
}
