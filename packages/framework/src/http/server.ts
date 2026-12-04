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

const TRACE_HEADER = "x-trace-id";
const TRACE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface ServerDeps {
  logger?: Logger;
}

export function createServer(config: ServerConfig, deps: ServerDeps = {}) {
  const logger =
    deps.logger ??
    createLogger({ service: config.service, level: config.logLevel, env: config.env });
  const app = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
  });

  app.addHook("onRequest", async (request, reply) => {
    const incoming = request.headers[TRACE_HEADER];
    const traceId =
      typeof incoming === "string" && TRACE_PATTERN.test(incoming) ? incoming : createTraceId();
    enterRequestContext({ traceId });
    reply.header(TRACE_HEADER, traceId);
  });

  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        traceId: getRequestContext()?.traceId,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
      },
      "request completed",
    );
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const traceId = getRequestContext()?.traceId ?? createTraceId();
    if (error.validation !== undefined) {
      request.log.warn({ err: error, traceId }, "request validation failed");
      reply.status(400).send({ code: "invalid_argument", message: "invalid request", trace_id: traceId });
      return;
    }
    if (error instanceof AppError) {
      request.log.warn({ err: error, traceId }, "request failed");
      reply.status(error.status).send(toApiError(error, traceId));
      return;
    }
    // Fastify's own 4xx errors (invalid JSON, payload too large, ...) carry a
    // statusCode; they are client errors, not internal failures.
    if (error.statusCode !== undefined && error.statusCode < 500) {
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

  app.get("/healthz", async () => ({ status: "ok", service: config.service }));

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
