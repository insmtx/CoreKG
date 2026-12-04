import { randomUUID } from "node:crypto";
import {
  diag,
  metrics,
  trace,
  type Attributes,
  type Counter,
  type Histogram,
  type Span,
} from "@opentelemetry/api";
import { PrometheusExporter } from "@opentelemetry/exporter-prometheus";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { resourceFromAttributes } from "@opentelemetry/resources";
import type { MetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  BatchSpanProcessor,
  ConsoleSpanExporter,
  NoopSpanProcessor,
  SimpleSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace";
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ATTR_SERVICE_INSTANCE_ID,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import { SanitizingSpanExporter } from "./sanitize-span.js";

export interface HttpRequestMetric {
  method: string;
  route: string;
  status: number;
  durationMs: number;
}

export interface TelemetryOptions {
  service: string;
  env?: string;
  version?: string;
  spanProcessors?: SpanProcessor[];
  metricReaders?: MetricReader[];
}

export interface Telemetry {
  recordHttpRequest(input: HttpRequestMetric): void;
  recordPermissionDenied(): void;
  shutdown(): Promise<void>;
}

interface ActiveTelemetry {
  sdk: NodeSDK;
  telemetry: Telemetry;
}

let active: ActiveTelemetry | undefined;

/** Starts the global OTel SDK; call once, before the HTTP server is created. */
export function startTelemetry(options: TelemetryOptions): Telemetry {
  if (active !== undefined) {
    throw new Error("telemetry already started");
  }

  const attributes: Record<string, string> = {
    [ATTR_SERVICE_NAME]: options.service,
    [ATTR_SERVICE_VERSION]: options.version ?? process.env.OTEL_SERVICE_VERSION ?? "0.0.0",
    [ATTR_SERVICE_INSTANCE_ID]: randomUUID(),
  };
  if (options.env !== undefined) {
    attributes[ATTR_DEPLOYMENT_ENVIRONMENT_NAME] = options.env;
  }

  const spanProcessors = options.spanProcessors ?? defaultSpanProcessors();
  const metricReaders = options.metricReaders ?? defaultMetricReaders();
  const sdk = new NodeSDK({
    resource: resourceFromAttributes(attributes),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => request.url?.split("?")[0] === "/healthz",
        headersToSpanAttributes: {
          server: { requestHeaders: [], responseHeaders: [] },
        },
      }),
      new PgInstrumentation(),
    ],
    spanProcessors,
    ...(options.metricReaders === undefined ? {} : { metricReaders }),
  });
  sdk.start();

  const meter = metrics.getMeter("corekg.telemetry");
  const httpDuration: Histogram = meter.createHistogram("http.server.request.duration", {
    description: "Duration of HTTP server requests",
    unit: "s",
  });
  const permissionDenied: Counter = meter.createCounter("permission.denied", {
    description: "Requests rejected by authorization",
  });

  const telemetry: Telemetry = {
    recordHttpRequest(input) {
      httpDuration.record(input.durationMs / 1000, {
        [ATTR_HTTP_REQUEST_METHOD]: input.method,
        [ATTR_HTTP_ROUTE]: input.route,
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: input.status,
      });
    },
    recordPermissionDenied() {
      permissionDenied.add(1);
    },
    shutdown: async () => {
      if (active?.sdk !== sdk) {
        return;
      }
      active = undefined;
      // NodeSDK.shutdown does not flush SimpleSpanProcessor's pending exports.
      await Promise.all(spanProcessors.map((processor) => processor.forceFlush()));
      await sdk.shutdown();
      // Free the globals so a later startTelemetry call can register again.
      trace.disable();
      metrics.disable();
    },
  };

  active = { sdk, telemetry };
  return telemetry;
}

export async function shutdownTelemetry(): Promise<void> {
  await active?.telemetry.shutdown();
}

export function recordHttpRequest(input: HttpRequestMetric): void {
  active?.telemetry.recordHttpRequest(input);
}

export function recordPermissionDenied(): void {
  active?.telemetry.recordPermissionDenied();
}

/** Adds public identity attributes to the active span, when there is one. */
export function setSpanIdentity(identity: { actorId?: string; orgId?: string }): void {
  const span: Span | undefined = trace.getActiveSpan();
  if (span === undefined) {
    return;
  }
  const attributes: Attributes = {};
  if (identity.actorId !== undefined) {
    attributes["corekg.actor_id"] = identity.actorId;
  }
  if (identity.orgId !== undefined) {
    attributes["corekg.org_id"] = identity.orgId;
  }
  span.setAttributes(attributes);
}

function defaultSpanProcessors(): SpanProcessor[] {
  const exporter = process.env.OTEL_TRACES_EXPORTER;
  if (exporter === "none") {
    return [new NoopSpanProcessor()];
  }
  if (exporter === "console") {
    return [new SimpleSpanProcessor({ exporter: new ConsoleSpanExporter() })];
  }
  const endpoint =
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  if (exporter === "otlp" || endpoint !== undefined) {
    return [
      new BatchSpanProcessor({
        exporter: new SanitizingSpanExporter(new OTLPTraceExporter()),
      }),
    ];
  }
  return [new NoopSpanProcessor()];
}

function defaultMetricReaders(): MetricReader[] {
  if (process.env.OTEL_METRICS_EXPORTER === "none") {
    return [];
  }
  const parsed = Number.parseInt(process.env.METRICS_PORT ?? "", 10);
  const port = Number.isNaN(parsed) ? 9464 : parsed;
  return [
    new PrometheusExporter({ port }, (error) => {
      if (error !== undefined) {
        diag.error("prometheus exporter failed to start", error);
      }
    }),
  ];
}
