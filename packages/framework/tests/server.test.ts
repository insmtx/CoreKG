import { Writable } from "node:stream";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { describe, expect, it } from "vitest";
import { AppError, createLogger, createServer, getRequestContext } from "../src/index.js";
import { startTelemetry } from "../src/observability/telemetry.js";

function capture(): { stream: Writable; lines: () => string[] } {
  let output = "";
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  return { stream, lines: () => output.trim().split("\n").filter(Boolean) };
}

function makeServer() {
  return createServer({ service: "test", host: "127.0.0.1", port: 0, env: "test", logLevel: "silent" });
}

describe("createServer", () => {
  it("exposes /healthz", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({ method: "GET", url: "/healthz" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "ok", service: "test" });
    } finally {
      await server.close();
    }
  });

  it("echoes an incoming trace id and makes it available downstream", async () => {
    const server = makeServer();
    server.get("/trace", async () => ({ traceId: getRequestContext()?.traceId }));
    try {
      const response = await server.inject({
        method: "GET",
        url: "/trace",
        headers: { "x-trace-id": "trace-abc" },
      });
      expect(response.headers["x-trace-id"]).toBe("trace-abc");
      expect(response.json()).toEqual({ traceId: "trace-abc" });
    } finally {
      await server.close();
    }
  });

  it("generates a trace id when the caller sends none", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({ method: "GET", url: "/healthz" });
      expect(response.headers["x-trace-id"]).toMatch(/^[0-9a-f]{32}$/);
      expect(response.headers["x-request-id"]).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      await server.close();
    }
  });

  it("maps AppError to its status and wire shape", async () => {
    const server = makeServer();
    server.get("/missing", async () => {
      throw new AppError("not_found", 404, "space not found");
    });
    server.get("/limited", async () => {
      throw new AppError("rate_limited", 429, "rate_limited", { retry_after: 12 });
    });
    try {
      const response = await server.inject({
        method: "GET",
        url: "/missing",
        headers: { "x-trace-id": "trace-1" },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        code: "not_found",
        message: "space not found",
        trace_id: "trace-1",
      });

      const limited = await server.inject({ method: "GET", url: "/limited" });
      expect(limited.statusCode).toBe(429);
      expect(limited.headers["retry-after"]).toBe("12");
    } finally {
      await server.close();
    }
  });

  it("rejects malformed JSON as a 400, not a 500", async () => {
    const server = makeServer();
    server.post("/echo", async (request) => request.body);
    try {
      const response = await server.inject({
        method: "POST",
        url: "/echo",
        headers: { "content-type": "application/json" },
        payload: "{",
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "invalid_argument" });
    } finally {
      await server.close();
    }
  });

  it("regenerates an invalid trace id instead of echoing it", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({
        method: "GET",
        url: "/healthz",
        headers: { "x-trace-id": "bad trace!<script>" },
      });
      expect(response.headers["x-trace-id"]).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      await server.close();
    }
  });

  it("hides unexpected error details", async () => {
    const server = makeServer();
    server.get("/boom", async () => {
      throw new Error("connection string with password");
    });
    try {
      const response = await server.inject({ method: "GET", url: "/boom" });
      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({ code: "internal", message: "internal server error" });
      expect(response.body).not.toContain("password");
    } finally {
      await server.close();
    }
  });

  it("returns a structured 404", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({ method: "GET", url: "/nope" });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ code: "not_found" });
    } finally {
      await server.close();
    }
  });

  it("logs completed requests without query and with the route template", async () => {
    const sink = capture();
    const logger = createLogger({ service: "test", level: "info", destination: sink.stream });
    const server = createServer(
      { service: "test", host: "127.0.0.1", port: 0, env: "test", logLevel: "info" },
      { logger },
    );
    server.get("/items/:id", async () => ({ ok: true }));
    try {
      const response = await server.inject({
        method: "GET",
        url: "/items/42?token=secret",
        headers: { "x-trace-id": "trace-abc", "x-request-id": "req-1" },
      });
      expect(response.headers["x-trace-id"]).toBe("trace-abc");
      expect(response.headers["x-request-id"]).toBe("req-1");
      const record = JSON.parse(sink.lines().at(-1) ?? "{}");
      expect(record).toMatchObject({
        msg: "request completed",
        trace_id: "trace-abc",
        request_id: "req-1",
        http_method: "GET",
        http_route: "/items/:id",
        http_status: 200,
      });
      expect(JSON.stringify(record)).not.toContain("secret");
    } finally {
      await server.close();
    }
  });

  it("warns when a request exceeds the slow threshold", async () => {
    const sink = capture();
    const logger = createLogger({ service: "test", level: "info", destination: sink.stream });
    const server = createServer(
      { service: "test", host: "127.0.0.1", port: 0, env: "test", logLevel: "info", slowRequestMs: 1 },
      { logger },
    );
    server.get("/slow", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { ok: true };
    });
    try {
      await server.inject({ method: "GET", url: "/slow" });
      const record = JSON.parse(sink.lines().at(-1) ?? "{}");
      expect(record).toMatchObject({ msg: "request slow", http_route: "/slow" });
      expect(record.duration_ms).toBeGreaterThanOrEqual(1);
    } finally {
      await server.close();
    }
  });

  it("does not log /healthz at info level", async () => {
    const sink = capture();
    const logger = createLogger({ service: "test", level: "info", destination: sink.stream });
    const server = createServer(
      { service: "test", host: "127.0.0.1", port: 0, env: "test", logLevel: "info" },
      { logger },
    );
    try {
      await server.inject({ method: "GET", url: "/healthz" });
      expect(sink.lines()).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("logs unmatched routes as a template, not the raw path", async () => {
    const sink = capture();
    const logger = createLogger({ service: "test", level: "info", destination: sink.stream });
    const server = createServer(
      { service: "test", host: "127.0.0.1", port: 0, env: "test", logLevel: "info" },
      { logger },
    );
    try {
      const response = await server.inject({ method: "GET", url: "/nope/secret?token=abc" });
      expect(response.statusCode).toBe(404);
      const line = JSON.parse(sink.lines()[0] ?? "{}");
      expect(line.http_route).toBe("unmatched");
      expect(sink.lines()[0]).not.toContain("/nope/secret");
    } finally {
      await server.close();
    }
  });

  it("counts permission denials", async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const telemetry = startTelemetry({ service: "test", spanProcessors: [], metricReaders: [reader] });
    const server = makeServer();
    server.get("/forbidden", async () => {
      throw new AppError("forbidden", 403, "forbidden");
    });
    try {
      await server.inject({ method: "GET", url: "/forbidden" });
      await reader.forceFlush();
      const names = exporter
        .getMetrics()
        .flatMap((resource) => resource.scopeMetrics)
        .flatMap((scope) => scope.metrics)
        .map((metric) => metric.descriptor.name);
      expect(names).toContain("permission.denied");
    } finally {
      await server.close();
      await telemetry.shutdown();
    }
  });
});
