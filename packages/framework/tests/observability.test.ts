import { trace } from "@opentelemetry/api";
import {
  AggregationTemporality,
  DataPointType,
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

    const metrics = metricExporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics);
    const names = metrics.map((metric) => metric.descriptor.name);
    expect(names).toContain("http.server.request.duration");
    expect(names).toContain("permission.denied");

    const httpMetric = metrics.find(
      (metric) => metric.descriptor.name === "http.server.request.duration",
    );
    if (httpMetric?.dataPointType !== DataPointType.HISTOGRAM) {
      throw new Error("expected http.server.request.duration to be a histogram");
    }
    const point = httpMetric.dataPoints[0];
    expect(point?.attributes).toMatchObject({
      "http.request.method": "GET",
      "http.route": "/v3/items/:id",
      "http.response.status_code": 200,
    });
    expect(point?.value.count).toBe(1);
    expect(point?.value.buckets.boundaries).toEqual([
      0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
    ]);
  });

  it("serves the default Prometheus endpoint", async () => {
    const port = 19_000 + Math.floor(Math.random() * 1000);
    process.env.METRICS_PORT = String(port);
    const telemetry = startTelemetry({ service: "test" });
    try {
      telemetry.recordHttpRequest({ method: "GET", route: "/v3/items", status: 200, durationMs: 1 });
      let body = "";
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/metrics`);
          expect(response.status).toBe(200);
          body = await response.text();
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      expect(body).toContain("http_server_request_duration_count");
    } finally {
      delete process.env.METRICS_PORT;
      await telemetry.shutdown();
    }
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
