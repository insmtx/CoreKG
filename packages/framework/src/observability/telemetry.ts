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
import {
  AggregationType,
  type MetricReader,
  type ViewOptions,
} from "@opentelemetry/sdk-metrics";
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

export interface SearchReconcileMetric {
  versionsSynced: number;
  chunksIndexed: number;
  staleDeleted: number;
  durationMs: number;
  ok: boolean;
  error?: string;
}

export interface ElasticsearchSyncMetric {
  indexed: number;
  deleted: boolean;
  durationMs: number;
  ok: boolean;
  error?: string;
}

export interface GraphIndexVerifyMetric {
  scanned: number;
  stale: number;
  missing: number;
  orphan: number;
  repaired: number;
  durationMs: number;
  ok: boolean;
  error?: string;
}

export interface Telemetry {
  recordHttpRequest(input: HttpRequestMetric): void;
  recordPermissionDenied(): void;
  recordSearchReconcile(input: SearchReconcileMetric): void;
  recordElasticsearchSync(input: ElasticsearchSyncMetric): void;
  recordGraphIndexVerify(input: GraphIndexVerifyMetric): void;
  shutdown(): Promise<void>;
}

interface ActiveTelemetry {
  sdk: NodeSDK;
  telemetry: Telemetry;
}

let active: ActiveTelemetry | undefined;

// HTTP instrumentation has no Fastify route template, so the server records
// this histogram itself with `http.route`. Drop the instrumentation copy.
const METRIC_VIEWS: ViewOptions[] = [
  {
    meterName: "@opentelemetry/instrumentation-http",
    instrumentName: "http.server.request.duration",
    aggregation: { type: AggregationType.DROP },
  },
];

const DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
];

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
    metricReaders,
    views: METRIC_VIEWS,
  });
  sdk.start();

  const meter = metrics.getMeter("corekg.telemetry");
  const httpDuration: Histogram = meter.createHistogram("http.server.request.duration", {
    description: "Duration of HTTP server requests",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const permissionDenied: Counter = meter.createCounter("permission.denied", {
    description: "Requests rejected by authorization",
  });
  const reconcileRuns: Counter = meter.createCounter("search.reconcile.runs", {
    description: "Elasticsearch reconcile runs by outcome",
  });
  const reconcileDuration: Histogram = meter.createHistogram("search.reconcile.duration", {
    description: "Duration of Elasticsearch reconcile runs",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const reconcileVersions: Counter = meter.createCounter("search.reconcile.versions_synced", {
    description: "Document versions re-projected during reconcile",
  });
  const reconcileChunks: Counter = meter.createCounter("search.reconcile.chunks_indexed", {
    description: "Chunks indexed during reconcile",
  });
  const reconcileStale: Counter = meter.createCounter("search.reconcile.stale_deleted", {
    description: "Stale Elasticsearch documents deleted during reconcile",
  });
  const esSyncRuns: Counter = meter.createCounter("search.es.sync.runs", {
    description: "Elasticsearch projection sync runs by outcome",
  });
  const esSyncDuration: Histogram = meter.createHistogram("search.es.sync.duration", {
    description: "Duration of Elasticsearch projection syncs",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const esSyncChunks: Counter = meter.createCounter("search.es.sync.chunks_indexed", {
    description: "Chunks written to Elasticsearch by projection syncs",
  });
  const graphVerifyRuns: Counter = meter.createCounter("graph.index.verify.runs", {
    description: "Graph index verify runs by outcome",
  });
  const graphVerifyDuration: Histogram = meter.createHistogram("graph.index.verify.duration", {
    description: "Duration of graph index verify runs",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const graphVerifyScanned: Counter = meter.createCounter("graph.index.verify.scanned", {
    description: "Graph targets examined by verify runs",
  });
  const graphVerifyStale: Counter = meter.createCounter("graph.index.verify.stale", {
    description: "Stale graph projections found by verify runs",
  });
  const graphVerifyMissing: Counter = meter.createCounter("graph.index.verify.missing", {
    description: "Missing graph projections found by verify runs",
  });
  const graphVerifyOrphan: Counter = meter.createCounter("graph.index.verify.orphan", {
    description: "Orphan graph projections found by verify runs",
  });
  const graphVerifyRepaired: Counter = meter.createCounter("graph.index.verify.repaired", {
    description: "Graph index repair jobs enqueued by verify runs",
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
    recordSearchReconcile(input) {
      const attrs: Attributes = { outcome: input.ok ? "success" : "failure" };
      reconcileRuns.add(1, attrs);
      reconcileDuration.record(input.durationMs / 1000, attrs);
      if (input.ok) {
        reconcileVersions.add(Math.max(0, input.versionsSynced), attrs);
        reconcileChunks.add(Math.max(0, input.chunksIndexed), attrs);
        reconcileStale.add(Math.max(0, input.staleDeleted), attrs);
      }
    },
    recordElasticsearchSync(input) {
      const attrs: Attributes = { outcome: input.ok ? "success" : "failure" };
      esSyncRuns.add(1, attrs);
      esSyncDuration.record(input.durationMs / 1000, attrs);
      if (input.ok) {
        esSyncChunks.add(Math.max(0, input.indexed), attrs);
      }
    },
    recordGraphIndexVerify(input) {
      const attrs: Attributes = { outcome: input.ok ? "success" : "failure" };
      graphVerifyRuns.add(1, attrs);
      graphVerifyDuration.record(input.durationMs / 1000, attrs);
      if (input.ok) {
        graphVerifyScanned.add(Math.max(0, input.scanned), attrs);
        graphVerifyStale.add(Math.max(0, input.stale), attrs);
        graphVerifyMissing.add(Math.max(0, input.missing), attrs);
        graphVerifyOrphan.add(Math.max(0, input.orphan), attrs);
        graphVerifyRepaired.add(Math.max(0, input.repaired), attrs);
      }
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

export function recordSearchReconcile(input: SearchReconcileMetric): void {
  active?.telemetry.recordSearchReconcile(input);
}

export function recordElasticsearchSync(input: ElasticsearchSyncMetric): void {
  active?.telemetry.recordElasticsearchSync(input);
}

export function recordGraphIndexVerify(input: GraphIndexVerifyMetric): void {
  active?.telemetry.recordGraphIndexVerify(input);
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
    return [
      new SimpleSpanProcessor({
        exporter: new SanitizingSpanExporter(new ConsoleSpanExporter()),
      }),
    ];
  }
  const endpoint = (
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
  )?.trim();
  if (exporter === "otlp" || (endpoint !== undefined && endpoint !== "")) {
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
  const host = process.env.OTEL_EXPORTER_PROMETHEUS_HOST ?? "0.0.0.0";
  return [
    new PrometheusExporter({ host, port }, (error) => {
      if (error !== undefined) {
        diag.error("prometheus exporter failed to start", error);
      }
    }),
  ];
}
