import { Writable } from "node:stream";
import { trace } from "@opentelemetry/api";
import { NoopSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { createLogger, runWithRequestContext } from "../src/index.js";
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

describe("createLogger", () => {
  it("writes structured json with the service name", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    logger.info({ traceId: "t1" }, "started");
    const [line] = sink.lines();
    const record = JSON.parse(line ?? "{}");
    expect(record).toMatchObject({ service: "corekg", msg: "started", traceId: "t1" });
  });

  it("redacts credentials", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    logger.info({ password: "secret", headers: { authorization: "Bearer x" } }, "login");
    const [line] = sink.lines();
    const record = JSON.parse(line ?? "{}");
    expect(record.password).toBe("[redacted]");
    expect(record.headers.authorization).toBe("[redacted]");
  });

  it("honours the level", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "warn", destination: sink.stream });
    logger.info("hidden");
    logger.warn("shown");
    expect(sink.lines()).toHaveLength(1);
  });

  it("injects request context fields", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    runWithRequestContext(
      {
        traceId: "trace-1",
        requestId: "req-1",
        actorId: "usr1",
        orgId: "org1",
      },
      () => logger.info("inside"),
    );
    const record = JSON.parse(sink.lines()[0] ?? "{}");
    expect(record).toMatchObject({
      trace_id: "trace-1",
      request_id: "req-1",
      actor_id: "usr1",
      org_id: "org1",
    });
  });

  it("injects the active span ids", async () => {
    const telemetry = startTelemetry({
      service: "test",
      spanProcessors: [new NoopSpanProcessor()],
      metricReaders: [],
    });
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    try {
      await trace.getTracer("test").startActiveSpan("work", (span) => {
        const { traceId, spanId } = span.spanContext();
        logger.info("inside span");
        const record = JSON.parse(sink.lines()[0] ?? "{}");
        expect(record).toMatchObject({ trace_id: traceId, span_id: spanId });
        span.end();
      });
    } finally {
      await telemetry.shutdown();
    }
  });

  it("redacts cookies, api keys, secrets and config", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    logger.info(
      {
        headers: { cookie: "sid=1" },
        api_key: "yg-123",
        nested: { secret: "s" },
        config: { password: "p" },
      },
      "login",
    );
    const record = JSON.parse(sink.lines()[0] ?? "{}");
    expect(record.headers.cookie).toBe("[redacted]");
    expect(record.api_key).toBe("[redacted]");
    expect(record.nested.secret).toBe("[redacted]");
    expect(record.config).toBe("[redacted]");
  });

  it("redacts credentials nested inside serialized errors", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    logger.info(
      {
        err: {
          body: { profile: { password: "p", token: "t" } },
          headers: { "set-cookie": "sid=1" },
        },
      },
      "failed",
    );
    const record = JSON.parse(sink.lines()[0] ?? "{}");
    expect(record.err.body.profile.password).toBe("[redacted]");
    expect(record.err.body.profile.token).toBe("[redacted]");
    expect(record.err.headers["set-cookie"]).toBe("[redacted]");
  });
});
