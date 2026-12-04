import { trace } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { SanitizingSpanExporter, sanitizeSpan } from "../src/observability/sanitize-span.js";
import { startTelemetry } from "../src/observability/telemetry.js";

function fakeSpan(attributes: Record<string, unknown>): ReadableSpan {
  return { attributes } as unknown as ReadableSpan;
}

// InMemorySpanExporter clears its buffer on shutdown, so keep our own copy.
class CapturingSpanExporter extends InMemorySpanExporter {
  readonly captured: ReadableSpan[] = [];

  override export(spans: ReadableSpan[], resultCallback: Parameters<InMemorySpanExporter["export"]>[1]): void {
    this.captured.push(...spans);
    super.export(spans, resultCallback);
  }
}

describe("sanitizeSpan", () => {
  it("drops url.query and strips query strings from url attributes", () => {
    const span = fakeSpan({
      "url.query": "token=secret&q=1",
      "url.full": "https://api.example.com/v3/search?token=secret#frag",
      "http.url": "http://localhost/v3/items?password=secret",
      "url.path": "/v3/search",
    });

    sanitizeSpan(span);

    expect(span.attributes).toEqual({
      "url.full": "https://api.example.com/v3/search#frag",
      "http.url": "http://localhost/v3/items",
      "url.path": "/v3/search",
    });
  });
});

describe("telemetry", () => {
  it("records http metrics and permission denials", async () => {
    const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const metricReader = new PeriodicExportingMetricReader({
      exporter: metricExporter,
      exportIntervalMillis: 60_000,
    });
    const telemetry = startTelemetry({
      service: "test",
      env: "test",
      spanProcessors: [],
      metricReaders: [metricReader],
    });

    try {
      telemetry.recordHttpRequest({
        method: "GET",
        route: "/v3/items/:id",
        status: 200,
        durationMs: 12,
      });
      telemetry.recordPermissionDenied();
      await metricReader.forceFlush();
    } finally {
      await telemetry.shutdown();
    }

    const names = metricExporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .map((metric) => metric.descriptor.name);
    expect(names).toContain("http.server.request.duration");
    expect(names).toContain("permission.denied");
  });

  it("sanitizes spans before the exporter sees them", async () => {
    const spanExporter = new CapturingSpanExporter();
    const telemetry = startTelemetry({
      service: "test",
      spanProcessors: [
        new SimpleSpanProcessor({ exporter: new SanitizingSpanExporter(spanExporter) }),
      ],
      metricReaders: [],
    });

    try {
      await trace.getTracer("test").startActiveSpan("work", async (span) => {
        span.setAttribute("url.full", "https://api.example.com/v3/search?token=secret");
        span.end();
      });
    } finally {
      await telemetry.shutdown();
    }

    const exported = spanExporter.captured[0];
    expect(exported?.attributes["url.full"]).toBe("https://api.example.com/v3/search");
  });
});
