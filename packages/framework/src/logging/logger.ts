import { trace } from "@opentelemetry/api";
import pino, { type DestinationStream, type Logger } from "pino";
import { getRequestContext } from "../context/request-context.js";

export interface LoggerOptions {
  service: string;
  level?: string;
  env?: string;
  destination?: DestinationStream;
}

const REDACT = {
  paths: [
    "password",
    "*.password",
    "*.*.password",
    "*.*.*.password",
    "token",
    "*.token",
    "*.*.token",
    "*.*.*.token",
    "authorization",
    "*.authorization",
    "*.*.authorization",
    "*.*.*.authorization",
    "headers.authorization",
    "req.headers.authorization",
    "cookie",
    "*.cookie",
    "*.*.cookie",
    "*.*.*.cookie",
    "set-cookie",
    "*.set-cookie",
    "*.*.set-cookie",
    "secret",
    "*.secret",
    "*.*.secret",
    "*.*.*.secret",
    "config",
    "*.config",
    "api_key",
    "*.api_key",
    "*.*.api_key",
    "*.*.*.api_key",
    "apiKey",
    "*.apiKey",
    "*.*.apiKey",
    "key_hash",
    "*.key_hash",
    "*.*.key_hash",
    "password_hash",
    "*.password_hash",
    "*.*.password_hash",
  ],
  censor: "[redacted]",
};

const EMPTY_TRACE_ID = "00000000000000000000000000000000";

/** Adds correlation fields to every log line without callers passing them. */
function logContext(): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  const context = getRequestContext();
  const span = trace.getActiveSpan();

  if (span !== undefined) {
    const { traceId, spanId } = span.spanContext();
    if (traceId !== EMPTY_TRACE_ID) {
      record.trace_id = traceId;
      record.span_id = spanId;
    }
  }
  if (record.trace_id === undefined && context !== undefined) {
    record.trace_id = context.traceId;
  }
  if (context?.requestId !== undefined) {
    record.request_id = context.requestId;
  }
  if (context?.actorId !== undefined) {
    record.actor_id = context.actorId;
  }
  if (context?.orgId !== undefined) {
    record.org_id = context.orgId;
  }
  if (context?.namespaceId !== undefined) {
    record.namespace_id = context.namespaceId;
  }
  if (context?.spaceId !== undefined) {
    record.space_id = context.spaceId;
  }
  return record;
}

export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      level: options.level ?? "info",
      base: {
        service: options.service,
        ...(options.env === undefined ? {} : { env: options.env }),
      },
      mixin: logContext,
      redact: REDACT,
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    options.destination,
  );
}
