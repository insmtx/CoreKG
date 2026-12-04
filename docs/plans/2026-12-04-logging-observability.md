# 工程级日志与可观测 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把现有 37 行的 Pino 工厂升级为可关联、可脱敏、可导出的工程级日志链路，并接入 OpenTelemetry Trace 与 Prometheus Metrics。

**Architecture:** 日志仍走 Pino/stdout，新增 Pino `mixin` 从 `AsyncLocalStorage` 与当前 OTel span 自动注入 `trace_id`/`span_id`/身份字段；HTTP 层统一生成 `x-trace-id`/`x-request-id` 并记录路由模板级访问日志；OTel SDK 放在 `packages/framework/src/observability`，通过 `--import` 先于应用加载，trace 走 OTLP，指标走 Prometheus 独立端口。

**Tech Stack:** TypeScript、Fastify 5、Pino 10、OpenTelemetry Node SDK 0.302、Pino stdout、Prometheus exporter。

**Spec:** `docs/design/V3_5.3_可观测.md`（v1 落地设计，2026-12-04）

## Global Constraints

- Node `>=22`，Docker 运行时 `node:24`；TypeScript strict 全套，禁止 `any` 与忽略类型错误。
- 日志只输出到 stdout，JSON 单行；不接云日志 SDK、不做文件轮转。
- 日志字段统一 snake_case：`trace_id`、`span_id`、`request_id`、`actor_id`、`org_id`、`space_id`、`http_method`、`http_route`、`http_status`、`duration_ms`、`response_bytes`、`module`。
- 日志与 span 只写 public_id，不写内部数字 ID；query、请求体、响应体、完整 token 一律不写。
- 指标命名遵循 OpenTelemetry semconv；本期只埋 `http.server.request.duration` 与 `permission.denied`，不造假检索/模型指标。
- 采样只读标准 `OTEL_*` 环境变量；生产模板 `parentbased_traceidratio=0.1`，错误 100% 由 collector 尾部采样负责。
- 测试不得依赖真实 collector、真实 Prometheus 或本机数据；缺环境则 skip。
- 完成标准：`pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全过。

## Review Focus

- 带敏感 query 的请求：日志与 trace 属性都不得出现 query 原文；由 Task 3 的 `server.test.ts`「logs completed requests without query」与 Task 1 的 `sanitizeSpan` 测试覆盖。
- 认证后的请求：`actor_id`/`org_id` 必须进入同一条请求后续日志；由 Task 4 的 `authenticator.test.ts` 覆盖。
- 没有 collector 的环境：应用必须正常启动，trace id 仍可生成，指标记录为 no-op；由 Task 1 的「no exporter」测试覆盖。
- 403 权限拒绝：必须递增 `permission.denied`，而不是只写日志；由 Task 3 的 `server.test.ts` 指标测试覆盖。
- API Key 与 JWT 两条认证路径：Principal 必须带 public_id；由 Task 4 的 realm/fake 与 `repositories.test.ts` 覆盖（连库测试缺环境时 skip）。

---

### Task 1: OTel 依赖、span 脱敏与 telemetry 生命周期

**Files:**
- Modify: `packages/framework/package.json`
- Create: `packages/framework/src/observability/sanitize-span.ts`
- Create: `packages/framework/src/observability/telemetry.ts`
- Create: `packages/framework/tests/observability.test.ts`

**Interfaces:**
- Consumes: 无
- Produces:
  - `sanitizeSpan(span: ReadableSpan): void`
  - `startTelemetry(options: TelemetryOptions): Telemetry`
  - `shutdownTelemetry(): Promise<void>`
  - `recordHttpRequest(input: HttpRequestMetric): void`
  - `recordPermissionDenied(): void`
  - `setSpanIdentity(identity: { actorId?: string; orgId?: string }): void`
  - `TelemetryOptions = { service: string; env?: string; version?: string; spanProcessors?: SpanProcessor[]; metricReaders?: MetricReader[] }`
  - `Telemetry = { recordHttpRequest(input: HttpRequestMetric): void; recordPermissionDenied(): void; shutdown(): Promise<void> }`
  - `HttpRequestMetric = { method: string; route: string; status: number; durationMs: number }`

- [ ] **Step 1: 安装依赖**

```bash
pnpm --filter @corekg/framework add \
  @opentelemetry/api@^1.10.0 \
  @opentelemetry/sdk-node@^0.302.0 \
  @opentelemetry/sdk-trace@^3.1.2 \
  @opentelemetry/resources@^3.1.2 \
  @opentelemetry/semantic-conventions@^1.45.0 \
  @opentelemetry/instrumentation-http@^0.302.0 \
  @opentelemetry/instrumentation-pg@^0.79.1 \
  @opentelemetry/exporter-trace-otlp-proto@^0.302.0 \
  @opentelemetry/exporter-prometheus@^0.302.0 \
  @opentelemetry/sdk-metrics@^3.1.2
```

- [ ] **Step 2: 写失败测试**

`packages/framework/tests/observability.test.ts`：

```ts
import { Writable } from "node:stream";
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { context, trace } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/index.js";
import { sanitizeSpan } from "../src/observability/sanitize-span.js";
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

function fakeSpan(attributes: Record<string, unknown>): ReadableSpan {
  return { attributes } as unknown as ReadableSpan;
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
  it("records http metrics, permission denials, and span ids in logs", async () => {
    const spanExporter = new InMemorySpanExporter();
    const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const metricReader = new PeriodicExportingMetricReader({
      exporter: metricExporter,
      exportIntervalMillis: 60_000,
    });
    const telemetry = startTelemetry({
      service: "test",
      env: "test",
      spanProcessors: [new SimpleSpanProcessor(spanExporter)],
      metricReaders: [metricReader],
    });
    const sink = capture();
    const logger = createLogger({ service: "test", level: "info", destination: sink.stream });

    let spanId = "";
    await trace.getTracer("test").startActiveSpan("work", async (span) => {
      spanId = span.spanContext().spanId;
      logger.info("inside span");
      span.end();
    });
    telemetry.recordHttpRequest({ method: "GET", route: "/v3/items/:id", status: 200, durationMs: 12 });
    telemetry.recordPermissionDenied();
    await metricReader.forceFlush();
    await telemetry.shutdown();

    const record = JSON.parse(sink.lines()[0] ?? "{}");
    expect(record.span_id).toBe(spanId);
    expect(record.trace_id).toBe(spanExporter.getFinishedSpans()[0]?.spanContext().traceId);
    expect(spanExporter.getFinishedSpans()[0]?.attributes["url.full"]).toBeUndefined();

    const names = metricExporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .map((metric) => metric.descriptor.name);
    expect(names).toContain("http.server.request.duration");
    expect(names).toContain("permission.denied");
  });
});
```

- [ ] **Step 3: 运行测试，确认失败**

Run: `pnpm --filter @corekg/framework exec vitest run tests/observability.test.ts`
Expected: FAIL，`Cannot find module '../src/observability/sanitize-span.js'`。

- [ ] **Step 4: 实现 `sanitize-span.ts`**

```ts
import type { SpanExporter, ReadableSpan } from "@opentelemetry/sdk-trace";

type ExportCallback = Parameters<SpanExporter["export"]>[1];

const URL_ATTRIBUTES = ["url.full", "http.url"] as const;

export function sanitizeSpan(span: ReadableSpan): void {
  delete span.attributes["url.query"];
  for (const key of URL_ATTRIBUTES) {
    const value = span.attributes[key];
    if (typeof value === "string") {
      span.attributes[key] = stripQuery(value);
    }
  }
}

function stripQuery(value: string): string {
  const query = value.indexOf("?");
  if (query === -1) {
    return value;
  }
  const fragment = value.indexOf("#", query);
  return value.slice(0, query) + (fragment === -1 ? "" : value.slice(fragment));
}

export class SanitizingSpanExporter implements SpanExporter {
  constructor(private readonly inner: SpanExporter) {}

  export(spans: ReadableSpan[], resultCallback: ExportCallback): void {
    for (const span of spans) {
      sanitizeSpan(span);
    }
    this.inner.export(spans, resultCallback);
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }
}
```

- [ ] **Step 5: 实现 `telemetry.ts`**

要点：`NodeSDK` 用 `@opentelemetry/sdk-node`；无 OTLP endpoint 时用 `NoopSpanProcessor` 保留 trace id 但不导出；有 endpoint 时用 `BatchSpanProcessor(SanitizingSpanExporter(OTLPTraceExporter))`；metrics 默认 `PrometheusExporter`，测试可注入 `metricReaders`；`startTelemetry` 后从全局 meter 创建两个指标；`shutdownTelemetry` 调 `sdk.shutdown()` 并清空单例。

```ts
export function startTelemetry(options: TelemetryOptions): Telemetry
```

实现约束：
- 用 `resourceFromAttributes({ [ATTR_SERVICE_NAME]: options.service, ... })`，环境字段用 `ATTR_DEPLOYMENT_ENVIRONMENT_NAME`，版本用 `options.version ?? process.env.OTEL_SERVICE_VERSION ?? "0.0.0"`，实例 ID 用 `randomUUID()` 写入 `ATTR_SERVICE_INSTANCE_ID`。
- `HttpInstrumentation` 配 `ignoreIncomingRequestHook: (request) => request.url?.split("?")[0] === "/healthz"`，`headersToSpanAttributes: { server: { requestHeaders: [], responseHeaders: [] } }`。
- `PgInstrumentation` 直接 `new PgInstrumentation()`。
- 已启动过抛 `Error("telemetry already started")`；`shutdown` 后允许再次启动。
- `recordHttpRequest` 记录秒数 `durationMs / 1000`，属性 key 用 `ATTR_HTTP_REQUEST_METHOD`、`ATTR_HTTP_ROUTE`、`ATTR_HTTP_RESPONSE_STATUS_CODE`。
- `setSpanIdentity` 用 `trace.getActiveSpan()` 设置 `corekg.actor_id` 与 `corekg.org_id`。

- [ ] **Step 6: 运行测试，确认通过**

Run: `pnpm --filter @corekg/framework exec vitest run tests/observability.test.ts`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add packages/framework/package.json pnpm-lock.yaml packages/framework/src/observability packages/framework/tests/observability.test.ts
git commit -m "feat(observability): add OTel telemetry and span sanitizer"
```

---

### Task 2: 请求上下文与 Pino mixin

**Files:**
- Modify: `packages/framework/src/context/request-context.ts`
- Modify: `packages/framework/src/logging/logger.ts`
- Modify: `packages/framework/tests/context.test.ts`
- Modify: `packages/framework/tests/logging.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `@opentelemetry/api`
- Produces:
  - `RequestContext = { traceId: string; requestId?: string; actorId?: string; orgId?: string; spaceId?: string }`
  - `updateRequestContext(patch: Partial<Omit<RequestContext, "traceId">>): void`

- [ ] **Step 1: 写失败测试**

在 `context.test.ts` 增加：

```ts
it("updates the current context in place", () => {
  runWithRequestContext({ traceId: "trace-3" }, () => {
    updateRequestContext({ actorId: "usr1", orgId: "org1" });
    expect(getRequestContext()).toEqual({
      traceId: "trace-3",
      actorId: "usr1",
      orgId: "org1",
    });
  });
});
```

在 `logging.test.ts` 增加：

```ts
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
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm --filter @corekg/framework exec vitest run tests/context.test.ts tests/logging.test.ts`
Expected: FAIL，`updateRequestContext` 未导出；mixin 字段缺失。

- [ ] **Step 3: 实现上下文更新**

`request-context.ts` 增加字段与：

```ts
export function updateRequestContext(patch: Partial<Omit<RequestContext, "traceId">>): void {
  const current = storage.getStore();
  if (current === undefined) {
    return;
  }
  storage.enterWith({ ...current, ...patch });
}
```

- [ ] **Step 4: 实现 Pino mixin 与脱敏**

`logger.ts`：
- `pino` 配置增加 `mixin: logContext`。
- `logContext` 从 `getRequestContext()` 与 `trace.getActiveSpan()` 读取；`trace_id` 优先 span 的 traceId，其次上下文；`span_id` 取 active span。
- `REDACT.paths` 在现有基础补 `cookie`、`*.cookie`、`*.*.cookie`、`headers.cookie`、`set-cookie`、`*.set-cookie`、`secret`、`*.secret`、`*.*.secret`、`config`、`*.config`、`api_key`、`*.api_key`、`*.*.api_key`、`apiKey`、`*.apiKey`、`key_hash`、`*.key_hash`、`password_hash`、`*.password_hash`，以及已有键的 `*.*` 层级。

- [ ] **Step 5: 运行测试，确认通过**

Run: `pnpm --filter @corekg/framework exec vitest run tests/context.test.ts tests/logging.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/framework/src/context/request-context.ts packages/framework/src/logging/logger.ts packages/framework/tests/context.test.ts packages/framework/tests/logging.test.ts
git commit -m "feat(logging): inject request context and broaden redaction"
```

---

### Task 3: HTTP 关联 ID、访问日志与指标接线

**Files:**
- Modify: `packages/framework/src/http/server.ts`
- Modify: `packages/framework/src/config/server-config.ts`
- Modify: `packages/framework/tests/server.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `recordHttpRequest`、`recordPermissionDenied`；Task 2 的 `requestId`/`actorId`/`orgId` 上下文
- Produces: `ServerConfig.slowRequestMs?: number`；响应头 `x-trace-id`、`x-request-id`

- [ ] **Step 1: 写失败测试**

在 `server.test.ts` 顶部补 imports：`Writable`、`createLogger`、`InMemoryMetricExporter`、`AggregationTemporality`、`PeriodicExportingMetricReader`、`startTelemetry`。同时把已有「generates a trace id」用例补一行 `expect(response.headers["x-request-id"]).toMatch(/^[0-9a-f]{32}$/);`。

增加日志捕获与以下用例：

```ts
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
```

再加一个指标用例（放在同文件末尾）：

```ts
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
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm --filter @corekg/framework exec vitest run tests/server.test.ts`
Expected: FAIL，`x-request-id` 缺失、`http_route`/`trace_id` 缺失、`permission.denied` 未记录。

- [ ] **Step 3: 实现 server 关联与访问日志**

`server.ts`：
- 增加 `REQUEST_ID_HEADER = "x-request-id"` 与同样的 `TRACE_PATTERN` 校验。
- `onRequest` 计算 `traceId`（优先当前 OTel span 的 traceId，其次入站 `x-trace-id`，最后生成）与 `requestId`，写响应头，`enterRequestContext({ traceId, requestId })`。
- `onResponse` 取 `request.routeOptions.url ?? request.url.split("?")[0] ?? "/"`，`durationMs = Math.round(reply.elapsedTime)`；`/healthz` 用 `debug`，超过 `slowRequestMs` 用 `warn("request slow")`，其余 `info("request completed")`；字段 `http_method`、`http_route`、`http_status`、`duration_ms`，有 `content-length` 时加 `response_bytes`；最后调用 `recordHttpRequest`。
- `AppError` 且 `status === 403` 时调用 `recordPermissionDenied()`。
- `slowRequestMs` 从 `config.slowRequestMs ?? 1000` 读取。

`server-config.ts` 增加 `SLOW_REQUEST_MS: z.coerce.number().int().positive().default(1000)` 与 `slowRequestMs?: number`。

- [ ] **Step 4: 运行测试，确认通过**

Run: `pnpm --filter @corekg/framework exec vitest run tests/server.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/framework/src/http/server.ts packages/framework/src/config/server-config.ts packages/framework/tests/server.test.ts
git commit -m "feat(http): correlate requests and record access metrics"
```

---

### Task 4: 认证身份进入日志与 span

**Files:**
- Modify: `packages/modules/tenancy/src/domain/auth.ts`
- Modify: `packages/modules/tenancy/src/infrastructure/postgres-auth.repository.ts`
- Modify: `packages/modules/tenancy/src/infrastructure/postgres-tenancy.repository.ts`
- Modify: `packages/modules/tenancy/src/interfaces/authentication.ts`
- Modify: `packages/modules/tenancy/tests/authenticator.test.ts`
- Modify: `packages/modules/tenancy/tests/fakes.ts`
- Modify: `packages/modules/tenancy/tests/repositories.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `getRequestContext`、`updateRequestContext`；Task 1 的 `setSpanIdentity`
- Produces: `Principal.orgPublicId?: string`、`Principal.userPublicId?: string`

- [ ] **Step 1: 写失败测试**

`authenticator.test.ts` 的 `principal` 增加 `orgPublicId: "org000000001"`、`userPublicId: "usr000000001"`，并新增：

```ts
it("writes public identity into the request context", async () => {
  const auth = createAuthenticator({ authenticate: async () => principal });
  const req = request("Bearer good");
  await runWithRequestContext({ traceId: "trace-1" }, async () => {
    await auth.authenticate(req);
    expect(getRequestContext()).toMatchObject({
      traceId: "trace-1",
      actorId: "usr000000001",
      orgId: "org000000001",
    });
  });
});
```

`repositories.test.ts` 的 principal 断言补：

```ts
expect(principal).toMatchObject({
  orgPublicId: org.publicId,
  userPublicId: user.publicId,
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm --filter @corekg/tenancy exec vitest run tests/authenticator.test.ts`
Expected: FAIL，上下文中没有 `actorId`/`orgId`。

- [ ] **Step 3: 扩展 Principal 和仓储**

- `Principal` 增加可选 `orgPublicId`、`userPublicId`，注释说明仅用于日志与 trace。
- `postgres-auth.repository.ts` 两条查询补 `organizations.public_id`、`users.public_id`，`PrincipalRow` 增加 `org_public_id`、`user_public_id`，映射到 Principal。
- `postgres-tenancy.repository.ts` 的 API Key 查询同样补 public_id。
- `tests/fakes.ts` 的 `findPrincipalByUinId` 从 `organizations`、`users` map 补 `orgPublicId`、`userPublicId`，保证不连库的认证测试也走真实字段。

- [ ] **Step 4: 认证后写入上下文与 span**

`authentication.ts` 在 `accounts.authenticate` 成功后：

```ts
const context = getRequestContext();
if (context !== undefined) {
  updateRequestContext({
    ...(principal.userPublicId === undefined ? {} : { actorId: principal.userPublicId }),
    ...(principal.orgPublicId === undefined ? {} : { orgId: principal.orgPublicId }),
  });
  setSpanIdentity({
    ...(principal.userPublicId === undefined ? {} : { actorId: principal.userPublicId }),
    ...(principal.orgPublicId === undefined ? {} : { orgId: principal.orgPublicId }),
  });
}
```

- [ ] **Step 5: 运行测试，确认通过**

Run: `pnpm --filter @corekg/tenancy exec vitest run tests/authenticator.test.ts tests/tenancy-service.test.ts`
Expected: PASS；`repositories.test.ts` 在无 `DATABASE_URL` 时 skip。

- [ ] **Step 6: 提交**

```bash
git add packages/modules/tenancy/src/domain/auth.ts packages/modules/tenancy/src/infrastructure packages/modules/tenancy/src/interfaces/authentication.ts packages/modules/tenancy/tests
git commit -m "feat(tenancy): put public identity into logs and spans"
```

---

### Task 5: 模块 child logger 与 shutdown

**Files:**
- Modify: `packages/framework/src/lifecycle/application.ts`
- Modify: `packages/framework/src/lifecycle/start-service.ts`
- Modify: `packages/framework/src/index.ts`
- Modify: `packages/framework/tests/application.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `shutdownTelemetry`
- Produces: `ModuleContext.logger` 带 `module` 字段；`src/index.ts` 导出上下文与 telemetry 接口

- [ ] **Step 1: 写失败测试**

`application.test.ts` 增加：

```ts
it("gives each module a child logger with its name", async () => {
  const sink = capture();
  const logger = createLogger({ service: "test", level: "info", destination: sink.stream });
  const application = createApplication({
    config,
    logger,
    modules: [
      {
        name: "alpha",
        register(_app, context) {
          context.logger.info("registered");
        },
      },
    ],
  });
  try {
    expect(JSON.parse(sink.lines()[0] ?? "{}")).toMatchObject({
      module: "alpha",
      msg: "registered",
    });
  } finally {
    await application.close();
  }
});
```

同文件补 `capture` helper 与 `createLogger` import。

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm --filter @corekg/framework exec vitest run tests/application.test.ts`
Expected: FAIL，日志没有 `module` 字段。

- [ ] **Step 3: 实现模块 logger 与 shutdown**

`application.ts` 为每个模块生成：

```ts
const moduleContext = (module: ModuleDefinition): ModuleContext => ({
  ...context,
  logger: context.logger.child({ module: module.name }),
});
```

`register` 与 `onInit` 都传 `moduleContext(module)`。

`start-service.ts` 的 `shutdown` 在关闭 db 后调用 `await shutdownTelemetry()`。

`index.ts` 增加导出：

```ts
export { updateRequestContext } from "./context/request-context.js";
export {
  recordHttpRequest,
  recordPermissionDenied,
  setSpanIdentity,
  shutdownTelemetry,
  startTelemetry,
} from "./observability/telemetry.js";
export type { HttpRequestMetric, Telemetry, TelemetryOptions } from "./observability/telemetry.js";
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `pnpm --filter @corekg/framework exec vitest run tests/application.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/framework/src/lifecycle/application.ts packages/framework/src/lifecycle/start-service.ts packages/framework/src/index.ts packages/framework/tests/application.test.ts
git commit -m "feat(lifecycle): scope module loggers and flush telemetry on shutdown"
```

---

### Task 6: 服务入口与部署接线

**Files:**
- Create: `backend/corekg/src/telemetry.ts`
- Create: `backend/insgraph/src/telemetry.ts`
- Modify: `backend/corekg/package.json`
- Modify: `backend/insgraph/package.json`
- Modify: `deployment/build/corekg.Dockerfile`
- Modify: `deployment/build/insgraph.Dockerfile`
- Modify: `deployment/env/env.example`
- Modify: `packages/framework/package.json`

**Interfaces:**
- Consumes: Task 1 的 `startTelemetry`
- Produces: `@corekg/framework/telemetry` 子路径；服务启动命令先加载 `dist/telemetry.js`

- [ ] **Step 1: 增加 framework 子路径导出**

`packages/framework/package.json` 的 `exports` 增加：

```json
"./telemetry": {
  "types": "./src/observability/telemetry.ts",
  "import": "./dist/observability/telemetry.js"
}
```

- [ ] **Step 2: 增加两个服务的 telemetry 入口**

`backend/corekg/src/telemetry.ts`：

```ts
import { startTelemetry } from "@corekg/framework/telemetry";

startTelemetry({ service: "corekg", env: process.env.NODE_ENV });
```

`backend/insgraph/src/telemetry.ts` 同构，`service: "insgraph"`。

`env` 传 `undefined` 时不要显式设置属性，改为条件展开以适配 `exactOptionalPropertyTypes`。

- [ ] **Step 3: 改启动命令与镜像**

两个服务的 `package.json` `start` 改为：

```json
"start": "node --import ./dist/telemetry.js dist/main.js"
```

两个 Dockerfile 的 `CMD` 改为：

```dockerfile
CMD ["node", "--import", "./dist/telemetry.js", "dist/main.js"]
```

并 `EXPOSE 9464`。

- [ ] **Step 4: 补部署环境变量**

`deployment/env/env.example` 增加（OTLP 地址留空表示不导出 trace）：

```dotenv
# OpenTelemetry：留空则只生成 trace id、不导出
OTEL_EXPORTER_OTLP_ENDPOINT=
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
METRICS_PORT=9464
SLOW_REQUEST_MS=1000
```

- [ ] **Step 5: 构建验证**

Run: `pnpm build`
Expected: 成功；`backend/corekg/dist/telemetry.js` 与 `backend/insgraph/dist/telemetry.js` 存在。

- [ ] **Step 6: 提交**

```bash
git add backend/corekg backend/insgraph deployment packages/framework/package.json pnpm-lock.yaml
git commit -m "feat(deployment): load telemetry before the service boots"
```

---

### Task 7: 文档与全量检查

**Files:**
- Modify: `docs/design/V3_5.3_可观测.md`（若实现与设计有偏差，先改文档）
- Modify: `docs/V3_技术栈.md`（仅当依赖清单需要补 OTel 包名）
- Modify: `docs/design/V3_5.4_部署.md`（补 metrics 端口与 collector 约定）

**Interfaces:**
- Consumes: 前六个任务的实现
- Produces: 可执行的运维说明与通过的四项检查

- [ ] **Step 1: 对照实现更新文档**

把实际字段名、端口、`--import` 启动方式、采样默认值写进 `V3_5.3_可观测.md`；如果实现与「v1 落地设计」有偏差，先改文档再改代码（本任务只允许文档与实现一致）。

- [ ] **Step 2: 运行四项检查**

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Expected: 四项全部 exit 0。

- [ ] **Step 3: 提交**

```bash
git add docs
git commit -m "docs: document logging and observability wiring"
```
