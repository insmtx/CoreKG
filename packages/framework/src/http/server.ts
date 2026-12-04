import { trace } from "@opentelemetry/api";
import Fastify, { LogController, type FastifyError } from "fastify";
import type { Logger } from "pino";
import { createLogger } from "../logging/logger.js";
import type { ServerConfig } from "../config/server-config.js";
import {
  createTraceId,
  enterRequestContext,
  getRequestContext,
} from "../context/request-context.js";
import { AppError, toApiError } from "../errors/app-error.js";
import { recordHttpRequest, recordPermissionDenied } from "../observability/telemetry.js";

const TRACE_HEADER = "x-trace-id";
const REQUEST_ID_HEADER = "x-request-id";
const HEADER_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const EMPTY_TRACE_ID = "00000000000000000000000000000000";

function incomingHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && HEADER_PATTERN.test(value) ? value : undefined;
}

function activeTraceId(): string | undefined {
  const traceId = trace.getActiveSpan()?.spanContext().traceId;
  return traceId === undefined || traceId === EMPTY_TRACE_ID ? undefined : traceId;
}

export interface ServerDeps {
  logger?: Logger;
}

export type HealthCheck = () => Promise<Record<string, unknown>>;

declare module "fastify" {
  interface FastifyInstance {
    healthChecks: HealthCheck[];
  }
}

export function createServer(config: ServerConfig, deps: ServerDeps = {}) {
  const logger =
    deps.logger ??
    createLogger({ service: config.service, level: config.logLevel, env: config.env });
  const app = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
  });
  app.decorate("healthChecks", [] as HealthCheck[]);

  app.addHook("onRequest", async (request, reply) => {
    const traceId = activeTraceId() ?? incomingHeader(request.headers[TRACE_HEADER]) ?? createTraceId();
    const requestId = incomingHeader(request.headers[REQUEST_ID_HEADER]) ?? createTraceId();
    enterRequestContext({ traceId, requestId });
    reply.header(TRACE_HEADER, traceId);
    reply.header(REQUEST_ID_HEADER, requestId);
  });

  app.addHook("onResponse", async (request, reply) => {
    const route = request.routeOptions.url ?? "unmatched";
    const durationMs = Math.round(reply.elapsedTime);
    const contentLength = reply.getHeader("content-length");
    const record = {
      http_method: request.method,
      http_route: route,
      http_status: reply.statusCode,
      duration_ms: durationMs,
      ...(typeof contentLength === "number" || typeof contentLength === "string"
        ? { response_bytes: Number(contentLength) }
        : {}),
    };

    if (route === "/healthz") {
      request.log.debug(record, "request completed");
    } else {
      if (durationMs >= (config.slowRequestMs ?? 1000)) {
        request.log.warn(record, "request slow");
      } else {
        request.log.info(record, "request completed");
      }
      recordHttpRequest({
        method: request.method,
        route,
        status: reply.statusCode,
        durationMs,
      });
    }
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const traceId = getRequestContext()?.traceId ?? createTraceId();
    if (error.validation !== undefined) {
      request.log.warn({ err: error, traceId }, "request validation failed");
      reply.status(400).send({ code: "invalid_argument", message: "invalid request", trace_id: traceId });
      return;
    }
    if (error instanceof AppError) {
      if (error.status === 403) {
        recordPermissionDenied();
      }
      const retryAfter = error.details?.["retry_after"];
      if (typeof retryAfter === "number") {
        reply.header("retry-after", String(Math.max(1, Math.ceil(retryAfter))));
      }
      request.log.warn({ err: error, traceId }, "request failed");
      reply.status(error.status).send(toApiError(error, traceId));
      return;
    }
    // Fastify's own 4xx errors (invalid JSON, payload too large, ...) carry a
    // statusCode; they are client errors, not internal failures.
    if (error.statusCode !== undefined && error.statusCode < 500) {
      if (error.statusCode === 403) {
        recordPermissionDenied();
      }
      request.log.warn({ err: error, traceId }, "request rejected");
      reply.status(error.statusCode).send({
        code: "invalid_argument",
        message: error.message,
        trace_id: traceId,
      });
      return;
    }
    request.log.error({ err: error, traceId }, "unhandled error");
    reply.status(500).send(toApiError(error, traceId));
  });

  app.setNotFoundHandler((_request, reply) => {
    const traceId = getRequestContext()?.traceId ?? createTraceId();
    reply.status(404).send({ code: "not_found", message: "route not found", trace_id: traceId });
  });

  app.get("/healthz", async () => {
    const result: Record<string, unknown> = { status: "ok", service: config.service };
    for (const check of app.healthChecks) {
      try {
        Object.assign(result, await check());
      } catch (error) {
        result.status = "error";
        result.reason = error instanceof Error ? error.message : String(error);
      }
    }
    return result;
  });

  return app;
}

export type AppServer = ReturnType<typeof createServer>;

export async function startServer(
  config: ServerConfig,
  deps: ServerDeps = {},
): Promise<AppServer> {
  const app = createServer(config, deps);
  await app.listen({ host: config.host, port: config.port });
  return app;
}
