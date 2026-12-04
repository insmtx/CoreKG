export interface ApiErrorBody {
  code: string;
  message: string;
  trace_id: string;
  details?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: string, status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function toApiError(error: unknown, traceId: string): ApiErrorBody {
  if (error instanceof AppError) {
    const body: ApiErrorBody = {
      code: error.code,
      message: error.message,
      trace_id: traceId,
    };
    if (error.details !== undefined) {
      body.details = error.details;
    }
    return body;
  }
  return { code: "internal", message: "internal server error", trace_id: traceId };
}
