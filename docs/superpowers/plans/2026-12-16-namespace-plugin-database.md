# Namespace 插件体系与数据库能力实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **2026-12-25 取代注**：处理链相关插件门控（`processing.workflow`、阶段插件、`parser.*`、`chunker.*`）已删除，pipeline 为唯一入库链路，Workflows 入口常驻；`processing.workflow` manifest 不再存在。本计划涉及处理链门控的描述为历史快照，不代表现行行为；能力/来源插件门控不变。现行设计：`docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`。

**Goal:** 把 Namespace 作为唯一归属容器，用 `PluginManifest` + `namespace_plugins` 挂载来源、处理阶段、能力资源和数据库能力；停用插件保留已有数据可读并阻断写路径/新任务；在 `source` 模块内补齐数据库连接与受控只读查询。

**Architecture:** 平台内核与 Namespace 内核不插件化；`framework` 拆分 `PluginCatalog`（清单）与 `PluginRegistry`（Worker handler），业务模块通过 `NamespacePluginGate` Port 门控写路径。新增 `plugin` 模块管理 `namespace_plugins` 与清单 API；现有模块导出各自 manifest 并在组合根汇总；数据库连接表与能力留在 `source` 模块，复用 `integrations` 现有连接池和只读事务。

**Tech Stack:** TypeScript、Fastify、Kysely、PostgreSQL、Zod、React、Vite、Vitest、pnpm/turbo。

**Spec:** `docs/plans/2026-12-15-plugin-database-implementation.md`、`docs/design/V3_0_命名空间与插件架构.md`、`docs/design/V3_2.1_数据源.md`、`docs/decisions/2026-12-04-v3-baseline.md` §11–§13

## Global Constraints

- 严格 TypeScript，禁止 `any` 或忽略类型错误；跨模块只从 `packages/modules/<context>/src/index.ts` 导入；不改 `V2/`。
- 依赖方向遵守 ESLint Boundaries：`interfaces → application → domain`；`infrastructure → domain/application ports`；业务模块不 import 其他模块内部文件。
- 迁移 forward-only、单事务、不改历史脚本；新迁移从 `v3.3_0001__create_namespace_plugins.sql` 起；新表带 `org_id`、`namespace_id`、`public_id`、`created_by/created_at/updated_at`，并建 `(namespace_id, status)` 索引。
- 对外只暴露 `public_id`；新领域实体不以 `public_id` 作外键；所有查询/写入必须下推 `org_id` 与 `namespace_id` 过滤，禁止先取后滤。
- 插件写路径在 application 层通过 `NamespacePluginGate` 校验，业务模块不直接查 `namespace_plugins`；停用插件返回 `AppError("plugin_disabled", 409, "plugin_disabled:<key>")`；已有数据读接口保持可用。
- 配置中的密钥只允许 `SOURCE_*` 引用；日志、响应、事件不得包含明文密钥、解析后的 DSN、SQL 原文或查询结果原文。
- 不新增第三方插件加载、进程隔离、沙箱、市场、连接级 ACL、连接池或事件通道；密码学哈希用 `node:crypto`。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全过；依赖真实 PG/MySQL 的测试缺 `TEST_DATABASE_URL` / `TEST_SOURCE_MYSQL_URL` 时按仓库惯例 skip。

## Review Focus

- 停用一个插件后，已有资源列表/详情仍返回 200，但写接口与新任务返回 `409 plugin_disabled`；对应测试在 Task 5–8、Task 12、Task 14 覆盖。
- 同组织另一 Namespace 的 `connection_id`、插件 Key、图谱/标签/来源 id 被引用或访问时不能泄漏存在性，必须返回 400/404；对应测试在 Task 4、Task 7、Task 8、Task 11、Task 12 覆盖。
- 只读 SQL 的边界输入（多语句、注释、DDL/DML、非白名单表、CTE、超长 SQL、参数过多、超行/超字节、超时）必须拒绝或截断并带 `truncated`；对应测试在 Task 10、Task 12 覆盖。
- profile 保存后停用其阶段插件，启动 run 必须失败；已在途 step 必须失败且 `retryable:false`，不能静默跳过；对应测试在 Task 5 覆盖。
- manifest 校验、插件配置校验与事件脱敏：非法/非 strict 配置、重复 manifest、非法密钥引用必须启动/请求失败；`namespace.plugin.*` 与 `db.query.executed` 事件只能含白名单字段；对应测试在 Task 1、Task 2、Task 4、Task 12 覆盖。

---

### Task 1: 契约 DTO 与事件 schema

**Files:**
- Create: `packages/contracts/src/api/plugins.ts`
- Create: `packages/contracts/src/api/database-connections.ts`
- Modify: `packages/contracts/src/api/index.ts`
- Modify: `packages/contracts/src/events/registry.ts`
- Test: `packages/contracts/tests/plugins.test.ts`
- Test: `packages/contracts/tests/database-connections.test.ts`
- Test: `packages/contracts/tests/events-pipeline.test.ts`

**Interfaces:**
- Consumes: `internalIdSchema`、Zod v4、现有 `api/*` 类型导出方式。
- Produces:
```ts
// packages/contracts/src/api/plugins.ts
export const pluginKindSchema = z.enum([
  "source", "parser", "transform", "index", "publisher", "capability",
]);
export const namespacePluginResponseSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  kinds: z.array(pluginKindSchema),
  enabled: z.boolean(),
  default_enabled: z.boolean(),
  config: z.unknown(),
  resource_types: z.array(z.string()),
  ui: z.object({ entry: z.string().optional(), settings_page: z.string().optional() }).optional(),
});
export const namespacePluginListResponseSchema = z.object({
  items: z.array(namespacePluginResponseSchema),
});
export const namespacePluginUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  config: z.unknown().optional(),
}).refine((v) => v.enabled !== undefined || v.config !== undefined, {
  message: "enabled or config is required",
});
export type NamespacePluginResponse = z.infer<typeof namespacePluginResponseSchema>;

// packages/contracts/src/api/database-connections.ts
export const databaseTableSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  primary_key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  columns: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).min(1),
  where: z.string().min(1).optional(),
});
export const databaseConnectionCreateSchema = z.object({
  name: z.string().trim().min(1).max(128),
  driver: z.enum(["postgres", "mysql"]),
  dsn_ref: z.string().regex(/^SOURCE_[A-Z0-9_]+$/),
  schema_name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(128),
  allowed_tables: z.array(databaseTableSchema).min(1),
});
export const databaseConnectionUpdateSchema = databaseConnectionCreateSchema.partial();
export const databaseConnectionResponseSchema = z.object({
  id: z.string(), namespace_id: z.string(), name: z.string(),
  driver: z.enum(["postgres", "mysql"]), dsn_ref: z.string(),
  schema_name: z.string(), allowed_tables: z.array(databaseTableSchema),
  status: z.enum(["active", "disabled", "deleted"]),
  created_at: z.string(), updated_at: z.string(),
});
export const databaseConnectionTestResponseSchema = z.object({
  connection_status: z.enum(["valid", "invalid"]),
  failure_reason: z.string(),
});
export const databaseQueryResponseSchema = z.object({
  columns: z.array(z.string()), rows: z.array(z.array(z.string())),
  truncated: z.boolean(), row_count: z.number().int().nonnegative(),
  elapsed_ms: z.number().int().nonnegative(),
});
export type DatabaseConnectionResponse = z.infer<typeof databaseConnectionResponseSchema>;
```
- Produces event types in `eventRegistry` / `eventSamples`:
  - `namespace.plugin.enabled` / `namespace.plugin.disabled`：`{ namespace_id: internalIdSchema, plugin_key: string, plugin_version: string }`
  - `namespace.plugin.configured`：上一项加 `{ config_hash: string }`
  - `db.query.executed`：`{ connection_id: internalIdSchema, actor_id: internalIdSchema, row_count: count, elapsed_ms: nonnegative int, sql_sha256: /^[0-9a-f]{64}$/, truncated: boolean }`

- [ ] **Step 1: 写契约与事件失败测试**

```ts
// packages/contracts/tests/plugins.test.ts
expect(namespacePluginUpdateSchema.safeParse({}).success).toBe(false);
expect(namespacePluginUpdateSchema.safeParse({ enabled: false }).success).toBe(true);
expect(namespacePluginResponseSchema.safeParse({
  key: "document.tags", name: "document.tags", version: "1.0.0",
  kinds: ["capability"], enabled: true, default_enabled: true,
  config: {}, resource_types: ["tag_group", "tag"], ui: { entry: "tags" },
}).success).toBe(true);

// packages/contracts/tests/database-connections.test.ts
expect(databaseConnectionCreateSchema.safeParse({
  name: "erp", driver: "postgres", dsn_ref: "SOURCE_ERP",
  schema_name: "public",
  allowed_tables: [{ name: "orders", primary_key: "id", columns: ["id", "name"] }],
}).success).toBe(true);
expect(databaseConnectionCreateSchema.safeParse({
  name: "erp", driver: "postgres", dsn_ref: "DATABASE_URL", schema_name: "public",
  allowed_tables: [{ name: "orders", primary_key: "id", columns: ["id"] }],
}).success).toBe(false);

// packages/contracts/tests/events-pipeline.test.ts
expect(parseEvent({ ...base, event_type: "namespace.plugin.enabled",
  payload: { namespace_id: "2", plugin_key: "document.tags", plugin_version: "1.0.0" },
}).event_type).toBe("namespace.plugin.enabled");
expect(() => parseEvent({ ...base, event_type: "db.query.executed",
  payload: { connection_id: "1", actor_id: "2", row_count: 1, elapsed_ms: 4,
    sql_sha256: "not-a-hash", truncated: false },
})).toThrow();
```

- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/contracts test -- plugins database-connections events-pipeline`
  - Expected: FAIL（新导出/事件类型不存在）。

- [ ] **Step 3: 实现 schema 与事件登记**
  - 按 Interfaces 创建两个 API 文件并从 `api/index.ts` 导出类型；在 `events/registry.ts` 增加 4 个事件及样例；不要改 `contracts/src/errors.ts` 的公开 `ErrorCode`。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/contracts test -- plugins database-connections events-pipeline && pnpm --filter @corekg/contracts typecheck`
  - Expected: PASS。
- [ ] **Step 5: 提交**
```bash
git add packages/contracts/src/api/plugins.ts packages/contracts/src/api/database-connections.ts packages/contracts/src/api/index.ts packages/contracts/src/events/registry.ts packages/contracts/tests/plugins.test.ts packages/contracts/tests/database-connections.test.ts packages/contracts/tests/events-pipeline.test.ts
git commit -m "feat: add plugin and database contracts and events"
```

---

### Task 2: Framework 插件契约、Catalog/Gate 与现有 manifest 迁移

**Files:**
- Modify: `packages/framework/src/plugins/types.ts`、`packages/framework/src/plugins/registry.ts`
- Create: `packages/framework/src/plugins/validate.ts`、`packages/framework/src/plugins/catalog.ts`、`packages/framework/src/plugins/gate.ts`
- Create: `packages/framework/src/config/secret-ref.ts`
- Modify: `packages/framework/src/index.ts`、`packages/modules/source/src/domain/source.ts`
- Modify: `packages/modules/processing/src/plugins/parser-router-plugin.ts`、`packages/modules/passage/src/plugins/index-plugin.ts`、`packages/modules/passage/src/plugins/publish-plugin.ts`
- Modify: `packages/modules/pipeline/src/domain/profile.ts`
- Test: `packages/framework/tests/plugins-registry.test.ts`、`packages/framework/tests/plugins-catalog.test.ts`、`packages/framework/tests/secret-ref.test.ts`
- Test: `packages/modules/processing/tests/parser-router-plugin.test.ts`、`packages/modules/passage/tests/index-plugin.test.ts`、`packages/modules/passage/tests/publish-plugin.test.ts`、`packages/modules/source/tests/source-service.test.ts`
- Note: `packages/modules/pipeline/tests/plan.test.ts` 的 registry 构造随 Task 3 一并改；Task 2 只要求 `profile.ts` 类型/校验可编译通过并在 Step 4 用 `pnpm --filter @corekg/pipeline typecheck` 检查。

**Interfaces:**
- Consumes: Task 1 无直接依赖；现有 `ZodType`。
- Produces:
```ts
// packages/framework/src/plugins/types.ts
export type PluginKind = "source" | "parser" | "transform" | "index" | "publisher" | "capability";
export type PluginUiEntry = "database" | "workflows" | "tags" | "lexicon" | "excel" | "qa" | "graph";
export interface PluginManifest {
  key: string;
  version: string;
  kinds: PluginKind[];
  configSchema: ZodType;
  inputs: string[];
  outputs: string[];
  supports?: Array<"text" | "excel">;
  resourceTypes?: string[];
  ui?: { entry?: PluginUiEntry; settingsPage?: string };
  secretRefs?: string[];
  defaultEnabled?: boolean;
}
export interface StepRequest {
  runId: string; stepId: string; stepNo: number; orgId: number; namespaceId: number;
  kind: PluginKind; plugin: string; pluginVersion: string; config: unknown; inputs: unknown;
}

// packages/framework/src/plugins/validate.ts
export function validatePluginManifest(manifest: PluginManifest): void;

// packages/framework/src/plugins/catalog.ts
export interface PluginCatalog {
  register(manifest: PluginManifest): void;
  get(keyAtVersion: string): PluginManifest | undefined;
  getByKey(key: string): PluginManifest | undefined;
  list(): readonly PluginManifest[];
}
export function createPluginCatalog(manifests?: readonly PluginManifest[]): PluginCatalog;

// packages/framework/src/plugins/registry.ts（保留 InMemoryPluginRegistry）
export interface PluginRegistry {
  register(manifest: PluginManifest, handler: PluginHandler): void;
  get(keyAtVersion: string): RegisteredPlugin | undefined;
  list(): readonly PluginManifest[];
}

// packages/framework/src/plugins/gate.ts
export interface NamespacePluginGate {
  isEnabled(namespaceId: number, pluginKey: string): Promise<boolean>;
  isAnyEnabled(namespaceId: number, pluginKeys: readonly string[]): Promise<boolean>;
  requireEnabled(namespaceId: number, pluginKey: string): Promise<void>;
}
export const allowAllPluginGate: NamespacePluginGate;

// packages/framework/src/config/secret-ref.ts
export const SOURCE_REF_PATTERN: RegExp;
export function isAllowedSourceRef(value: string): boolean;
export function configSecretError(config: unknown): string | undefined;
```
- 校验规则：`key` 匹配 `/^[a-z][a-z0-9._-]*$/`；`version` 匹配 `/^\d+\.\d+\.\d+$/`；`kinds` 非空且合法；含 `parser/transform/index/publisher` 时必须声明非空 `supports`；含 `source/capability` 时必须声明非空 `resourceTypes`；`ui.entry` 必须是 `PluginUiEntry` 之一；`configSchema.safeParse({ __corekg_unknown_probe__: true }).success` 必须为 `false`（strict object）。Catalog 与 Registry 均拒绝重复 `key@version`；v1 Catalog 额外拒绝同 `key` 不同 `version`，throw `new Error("duplicate plugin key: <key>")`。
- `PluginCatalog.getByKey` 找不到返回 `undefined`；`allowAllPluginGate` 三个方法分别返回 `true`、`true`、resolve。

- [ ] **Step 1: 写框架失败测试**

```ts
// packages/framework/tests/plugins-catalog.test.ts
const manifest: PluginManifest = {
  key: "demo", version: "1.0.0", kinds: ["parser"], configSchema: z.strictObject({}),
  inputs: ["source"], outputs: ["ir"], supports: ["text"], defaultEnabled: true,
};
expect(() => createPluginCatalog([{ ...manifest, configSchema: z.object({}) }])).toThrow(/strict/);
expect(() => createPluginCatalog([manifest, manifest])).toThrow(/duplicate/);
const catalog = createPluginCatalog([manifest]);
expect(catalog.get("demo@1.0.0")?.key).toBe("demo");
expect(catalog.getByKey("demo")?.version).toBe("1.0.0");
expect(catalog.get("demo@2.0.0")).toBeUndefined();
await expect(allowAllPluginGate.requireEnabled(1, "demo")).resolves.toBeUndefined();
```
`plugins-registry.test.ts` 用 `key/kinds`，断言 `list()` 返回 manifest 且重复 `demo@1.0.0` 抛 `/duplicate/`。`secret-ref.test.ts` 断言 `configSecretError({ token_ref: "MODEL_KEY" }) === "token_ref_must_start_with_SOURCE_"`、`configSecretError({ password: "x" }) === "password_must_use_a_SOURCE_ref"`。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/framework test -- plugins secret-ref`
  - Expected: FAIL（类型/导出/校验不存在）。
- [ ] **Step 3: 实现框架与 manifest 迁移**
  - 按 Interfaces 实现 `types/validate/catalog/registry/gate/secret-ref` 并导出；`source/src/domain/source.ts` 删除本地实现改为从 `@corekg/framework` 导入并原样导出 `SOURCE_REF_PATTERN`、`isAllowedSourceRef`、`configSecretError`。
  - 三个现有 manifest 改为 `key`（`parser-router`、`passage.index`、`passage.publish`）、`kinds: [...]`、`defaultEnabled: true`、`configSchema: z.strictObject(...)`。
  - `packages/modules/pipeline/src/domain/profile.ts` 的 `ProfilePluginRegistry.manifest` 改为 `{ kinds: readonly PluginKind[]; supports?: readonly ("text" | "excel")[]; configSchema: ... }`；校验 `manifest.kinds.includes(stage.kind)` 和 `manifest.supports?.includes(contentKind) === true`；`PluginKind` 从 `@corekg/framework` 导入或保留不含 source 的联合。同步更新对应测试断言 `.kinds` 与 strict schema 行为。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/framework test && pnpm --filter @corekg/processing test -- parser-router-plugin && pnpm --filter @corekg/passage test -- index-plugin publish-plugin && pnpm --filter @corekg/source test -- source-service`
  - Expected: PASS（无 `TEST_DATABASE_URL` 的 source 服务测试 skip，其余通过）。
- [ ] **Step 5: 提交**
```bash
git add packages/framework/src/plugins packages/framework/src/config/secret-ref.ts packages/framework/src/index.ts packages/framework/tests packages/modules/source/src/domain/source.ts packages/modules/processing/src/plugins/parser-router-plugin.ts packages/modules/passage/src/plugins packages/modules/pipeline/src/domain/profile.ts packages/modules/processing/tests/parser-router-plugin.test.ts packages/modules/passage/tests/index-plugin.test.ts packages/modules/passage/tests/publish-plugin.test.ts packages/modules/source/tests/source-service.test.ts
git commit -m "refactor: migrate plugin manifest contract to key and kinds"
```

---

### Task 3: Pipeline 使用 Catalog，API 与 Worker 拆分 Catalog/Registry

**Files:**
- Modify: `packages/modules/pipeline/src/application/profile-service.ts`、`ports.ts`、`orchestrator.ts`、`runtime.ts`、`module.ts`、`index.ts`
- Modify: `packages/modules/pipeline/tests/profile-service.test.ts`、`orchestrator.test.ts`、`plan.test.ts`
- Modify: `backend/corekg/src/modules.ts`
- Modify: `backend/workers/ts/src/handlers.ts`、`backend/workers/ts/tests/assembly.test.ts`
- Test: `packages/modules/pipeline/tests/profile-service.test.ts`、`orchestrator.test.ts`、`backend/workers/ts/tests/assembly.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `PluginCatalog`、`createPluginCatalog`、`PluginManifest`。
- Produces:
```ts
// pipeline dependencies: manifests only
ProfileServiceDeps { db: Db; repository: PipelineRepository; catalog: PluginCatalog }
StageConfigResolver.resolve input { profile; stage; catalog: PluginCatalog }
PipelineServiceDeps { db: Db; repository: PipelineRepository; catalog: PluginCatalog }
PipelineOrchestratorDeps { ...; catalog: PluginCatalog; ... }
PipelineModuleDeps { catalog: PluginCatalog; authenticator; spaces; authorizer; env? }
PipelineRuntimeDeps { db: Db; catalog: PluginCatalog; repository?; documentVersions?; stageConfigResolver?; now? }
```
- API 进程不再调用 `createPluginRegistry()`，不再注册空 handler；Worker 同时构造 `catalog`（传给 pipeline runtime / gate）和 `registry`（注册 3 个真实 handler 并传给 dispatcher）。

- [ ] **Step 1: 写失败断言**
  - 更新 `backend/workers/ts/tests/assembly.test.ts` 的 `pluginKeys` 为 `components.plugins.list().map((m) => `${m.key}@${m.version}`).sort()`，并新增断言 `components.catalog.list().map((m) => m.key)` 包含三个 key；在 `profile-service.test.ts`、`orchestrator.test.ts`、`plan.test.ts` 用 `createPluginCatalog([...])` 替代 registry 注册 handler（orchestrator 不需要 handler），断言创建 profile 与启动 run 成功。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/workers-ts test -- assembly && pnpm --filter @corekg/pipeline test -- profile-service orchestrator plan`
  - Expected: FAIL（`catalog` 属性/构造参数不存在）。
- [ ] **Step 3: 实现拆分**
  - 将 `ProfileService`、`PipelineOrchestrator`、`StageConfigResolver`、`createPipelineRuntime`、`createPipelineModule` 的 manifest 依赖改为 `PluginCatalog`；`validateProfileStages` / `orchestrator.resolveStages` 改为从 `catalog.get(stage.plugin)` 直接取 manifest（不再取 `.manifest`），不再使用 `registry`；dispatcher 仍接 `PluginRegistry`，并同步更新 `profile-service.test.ts`、`orchestrator.test.ts`、`plan.test.ts` 的构造参数。
  - `backend/corekg/src/modules.ts`：`const catalog = createPluginCatalog([parserRouterManifest, passageIndexManifest, passagePublishManifest]);` 传给 `createPipelineModule` / `createPipelineRuntime`，删除空 handler 循环与 `createPluginRegistry` 导入。
  - `backend/workers/ts/src/handlers.ts`：构造 `catalog` 与 `plugins`；`plugins.register` 保持三个真实 handler；`createPipelineRuntime({ db, catalog })`；`WorkerComponents` 增加 `catalog: PluginCatalog`。`assembly.test.ts` 使用 `manifest.key`。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/pipeline test && pnpm --filter @corekg/workers-ts test -- assembly && pnpm --filter @corekg/corekg typecheck`
  - Expected: PASS。
- [ ] **Step 5: 提交**
```bash
git add packages/modules/pipeline/src packages/modules/pipeline/tests backend/corekg/src/modules.ts backend/workers/ts/src/handlers.ts backend/workers/ts/tests/assembly.test.ts
git commit -m "refactor: split plugin catalog from worker registry"
```

---

### Task 4: `plugin` 模块、`namespace_plugins` 迁移与门控实现

**Files:**
- Create: `database/migrations/v3.3_0001__create_namespace_plugins.sql`
- Create: `packages/modules/plugin/package.json`、`tsconfig.json`、`tsconfig.build.json`
- Create: `packages/modules/plugin/src/domain/namespace-plugin.ts`
- Create: `packages/modules/plugin/src/application/ports.ts`、`plugin-service.ts`、`gate.ts`
- Create: `packages/modules/plugin/src/infrastructure/postgres-plugin.repository.ts`
- Create: `packages/modules/plugin/src/interfaces/plugin.routes.ts`
- Create: `packages/modules/plugin/src/module.ts`、`index.ts`
- Modify: `backend/corekg/package.json`、`backend/corekg/src/modules.ts`
- Modify: `backend/insgraph/package.json`（加 `@corekg/plugin`，装配在 Task 8 完成）
- Modify: `backend/workers/ts/package.json`、`backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/plugin/tests/plugin-service.test.ts`、`plugin-routes.test.ts`、`gate.test.ts`

**Interfaces:**
- Consumes: Task 1 `NamespacePluginResponse`、`namespacePluginResponseSchema`、`namespacePluginUpdateSchema`、`namespace.plugin.*` 事件；Task 2 `PluginCatalog`、`NamespacePluginGate`；现有 `Authenticator`、`SpaceDirectoryLike`、`AuthorizerLike` 语义（`resourceType: "space"`, `resourceId: namespaceId`, `namespaceId`）。
- Produces:
```ts
// packages/modules/plugin/src/application/plugin-service.ts
export interface NamespacePluginServiceDeps {
  db: Db; repository: NamespacePluginRepository; catalog: PluginCatalog;
  outbox: OutboxWriter; now?: () => Date;
}
export class NamespacePluginService {
  list(orgId: number, namespaceId: number): Promise<NamespacePluginResponse[]>;
  update(input: {
    orgId: number; namespaceId: number; actorId: number; key: string;
    enabled?: boolean; config?: unknown;
  }): Promise<NamespacePluginResponse>;
}
// packages/modules/plugin/src/application/gate.ts
export function createNamespacePluginGate(deps: { db: Db; catalog: PluginCatalog }): NamespacePluginGate;
// packages/modules/plugin/src/module.ts
export interface PluginModuleDeps {
  catalog: PluginCatalog;
  authenticator: PluginAuthenticator | ((db: Db) => PluginAuthenticator);
  spaces: PluginSpaceDirectoryLike | ((db: Db) => PluginSpaceDirectoryLike);
  authorizer: PluginAuthorizerLike | ((db: Db) => PluginAuthorizerLike);
}
export function createPluginModule(deps: PluginModuleDeps): ModuleDefinition;
```
- `NamespacePluginResponse.name` v1 取 `manifest.key`；`default_enabled = manifest.defaultEnabled ?? true`；`ui.settings_page` 由 `manifest.ui?.settingsPage` 映射。
- `NamespacePluginService.list` 按 `catalog.list()` 顺序合并 `namespace_plugins` 行：仅当 active 行 `pluginKey === manifest.key && pluginVersion === manifest.version` 时覆盖 `enabled/config`；无行用默认值。`NamespacePluginService.update` 对未知 key 抛 `404 not_found`；配置用 `manifest.configSchema` 校验并额外调用 `configSecretError`，失败抛 `400 invalid_argument`；`config === undefined` 时保留已有 active 行的 `config/config_hash`（无行用 `{}` 与对应 hash），避免只切换 `enabled` 时清空配置；`config !== undefined` 时计算 `config_hash = sha256(JSON.stringify(parsed.data ?? {}))`；同一事务 `withTransaction` upsert 行并写 outbox：
  - `enabled === true` 写 `namespace.plugin.enabled`，`enabled === false` 写 `namespace.plugin.disabled`；
  - `config !== undefined` 再写 `namespace.plugin.configured`（带 `config_hash`）。
  - 事件 envelope：`aggregate_type: "namespace_plugin"`, `aggregate_id: String(row.id)`, `org_id: String(orgId)`, `namespace_id: String(namespaceId)`, `payload: { namespace_id: String(namespaceId), plugin_key, plugin_version }`(+`config_hash`).
- `createNamespacePluginGate` 每次查询 active 行；无行取 `manifest.defaultEnabled ?? true`；未知 key `isEnabled` 返回 false、`requireEnabled` 抛 409；`isAnyEnabled` 对 key 列表串行/并行求任一为 true；不加缓存。
- 路由：`GET /v3/namespaces/:id/plugins`（`read`）返回 `{ items }`；`PUT /v3/namespaces/:id/plugins/:key`（`write`）解析 body via `namespacePluginUpdateSchema`，返回更新后的单个 `NamespacePluginResponse`。
- 迁移 SQL 使用 Spec §3.2 定义，字段与约束一致；`CONSTRAINT ck_namespace_plugins_status CHECK (status IN ('active', 'archived'))`，索引 `uk_namespace_plugins_public_id`、`uk_namespace_plugins_namespace_key`、`idx_namespace_plugins_namespace_status`。

- [ ] **Step 1: 写失败测试**
  - `plugin-service.test.ts`（`describe.skipIf(!process.env.TEST_DATABASE_URL)`，建独立 schema 并 `runMigrations`）：构造 `catalog = createPluginCatalog([strictObject manifest defaultEnabled true, strictObject manifest defaultEnabled false])`；断言：
```ts
const first = await service.list(orgId, ns1);
expect(first.map((p) => [p.key, p.enabled])).toEqual([["demo", true], ["off", false]]);
await service.update({ orgId, namespaceId: ns1, actorId: 1, key: "demo", enabled: false });
expect((await service.list(orgId, ns2)).find((p) => p.key === "demo")?.enabled).toBe(true);
await expect(service.update({ orgId, namespaceId: ns1, actorId: 1, key: "missing" }))
  .rejects.toMatchObject({ status: 404 });
await expect(service.update({ orgId, namespaceId: ns1, actorId: 1, key: "demo", config: { token_ref: "X" } }))
  .rejects.toMatchObject({ status: 400 });
```
  - 使用 DB 查询 `outbox_events` 断言最新 `namespace.plugin.disabled` payload 仅含 `namespace_id/plugin_key/plugin_version`。
  - `plugin-routes.test.ts` 用 stub 服务 + fake authenticator/spaces/authorizer，断言未认证 401、authorizer 拒绝 403、`PUT` 空 body 400、返回字段 `default_enabled`/`resource_types`/`ui.entry` 映射；`gate.test.ts` 用真实 repository 或 fake gate 构造断言无行按 default、停用 false、`requireEnabled` 抛 `status 409 && code === "plugin_disabled" && message === "plugin_disabled:demo"`、未知 key false。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/plugin test`
  - Expected: FAIL（包与模块不存在）。
- [ ] **Step 3: 实现迁移、模块、路由与装配**
  - 创建 `packages/modules/plugin` 全部文件与包配置（依赖 `@corekg/framework`、`@corekg/contracts`、`@corekg/shared`、`fastify`、`kysely`；dev 依赖 `typescript`、`vite`、`vitest`）。
  - `backend/corekg/src/modules.ts` 构造与 Task 3 相同的 `catalog`，添加 `createPluginModule({ catalog, authenticator: (db) => createTenancyAuthenticator(db), spaces: (db) => createSpaceDirectory(db), authorizer: (db) => createAuthorizer(createPermissionService(db)) })`；Worker 增加 `createNamespacePluginGate({ db, catalog })` 并在 `WorkerComponents` 暴露 `gate`（供后续任务注入）。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/plugin test && pnpm --filter @corekg/corekg typecheck && pnpm --filter @corekg/workers-ts test -- assembly`
  - Expected: PASS（无 `TEST_DATABASE_URL` 的 DB 服务测试 skip，路由/门控单测通过）。
- [ ] **Step 5: 提交**
```bash
git add database/migrations/v3.3_0001__create_namespace_plugins.sql packages/modules/plugin backend/corekg/package.json backend/corekg/src/modules.ts backend/insgraph/package.json backend/workers/ts/package.json backend/workers/ts/src/handlers.ts
git commit -m "feat: add namespace plugin module and gate"
```

---

### Task 5: 处理工作流插件与 Pipeline 三处门控

**Files:**
- Create: `packages/modules/pipeline/src/plugins/processing-workflow-plugin.ts`
- Modify: `packages/modules/pipeline/src/application/profile-service.ts`、`orchestrator.ts`、`dispatcher.ts`、`runtime.ts`、`module.ts`、`index.ts`
- Modify: `backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/pipeline/tests/plugin-gate.test.ts`、`packages/modules/pipeline/tests/profile-service.test.ts`、`packages/modules/pipeline/tests/dispatcher.test.ts`、`backend/workers/ts/tests/assembly.test.ts`

**Interfaces:**
- Consumes: Task 2 `NamespacePluginGate`、`allowAllPluginGate`；Task 4 `createNamespacePluginGate`、Worker `gate`。
- Produces:
```ts
export const processingWorkflowManifest: PluginManifest = {
  key: "processing.workflow", version: "1.0.0", kinds: ["capability"],
  configSchema: z.strictObject({}), inputs: [], outputs: [],
  resourceTypes: ["processing_profile"], ui: { entry: "workflows" }, defaultEnabled: true,
};
ProfileServiceDeps { ...; gate?: NamespacePluginGate }
PipelineOrchestratorDeps { ...; gate?: NamespacePluginGate }
PipelineDispatcherDeps { ...; gate?: NamespacePluginGate }
PipelineRuntimeDeps { ...; gate?: NamespacePluginGate }
PipelineModuleDeps { ...; gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate) }
```
- 门控语义：
  - `ProfileService.create/createVersion`：先执行原 manifest 校验，再检查 `processing.workflow` 与每个 stage 的插件 key（`stage.plugin` 中 `@` 前的部分）；任一 `isEnabled === false` 抛 `AppError("invalid_argument", 400, "profile_invalid: plugin_disabled:<key>")`。
  - `PipelineOrchestrator.start`：`await gate.requireEnabled(input.namespaceId, "processing.workflow")`，并在 `resolveStages` 前对每个 stage key `requireEnabled`；失败抛 `409 plugin_disabled:<key>`，不创建 run/不调用 documentVersions.setProfileVersion。
  - `registerPipelineDispatcher`：执行 handler 前检查 step plugin key；`isEnabled === false` 时在该事务 `markStepFailed(stepId, "plugin_disabled:<key>")`（若未更新则返回）并 append `pipeline.step.failed`，payload `{ run_id, step_id, step_no, error: "plugin_disabled:<key>", retryable: false }`，不调用 host/handler。
- 组合根：corekg/worker catalog 增加 `processingWorkflowManifest`；corekg `createPipelineModule` 与 `pipelineStarter` 构造并注入 `createNamespacePluginGate({ db, catalog })`；worker runtime/dispatcher 注入同一 gate。

- [ ] **Step 1: 写失败测试**

```ts
// packages/modules/pipeline/tests/plugin-gate.test.ts
const disabledGate = (keys: string[]): NamespacePluginGate => ({
  isEnabled: async (_ns, key) => !keys.includes(key),
  isAnyEnabled: async (_ns, pluginKeys) => pluginKeys.some((key) => !keys.includes(key)),
  requireEnabled: async (_ns, key) => { if (keys.includes(key)) throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`); },
});
// ProfileService with gate disabling parser-router: create rejects status 400, message "profile_invalid: plugin_disabled:parser-router"
// Orchestrator.start with processing.workflow disabled rejects status 409, code "plugin_disabled"; repository.createRun not called
// Dispatcher with plugin disabled appends pipeline.step.failed with retryable false; handler spy not called
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/pipeline test -- plugin-gate`
  - Expected: FAIL（manifest/依赖不存在）。
- [ ] **Step 3: 实现 manifest 与门控注入**
  - 按 Interfaces 新增 manifest、在 `index.ts` 导出；修改 pipeline 四个 application/module/runtime 依赖及调用点；更新 corekg/worker 组合根并同步 `assembly.test.ts` 期望的 manifest 列表加入 `processing.workflow@1.0.0`。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/pipeline test && pnpm --filter @corekg/workers-ts test -- assembly && pnpm --filter @corekg/corekg typecheck`
  - Expected: PASS。
- [ ] **Step 5: 提交**
```bash
git add packages/modules/pipeline/src packages/modules/pipeline/tests backend/corekg/src/modules.ts backend/workers/ts/src/handlers.ts backend/workers/ts/tests/assembly.test.ts
git commit -m "feat: gate processing workflows on namespace plugins"
```

---

### Task 6: 来源插件 manifest 与 Source/同步门控

**Files:**
- Create: `packages/modules/source/src/plugins/source-plugins.ts`
- Modify: `packages/modules/source/src/index.ts`、`application/ports.ts`、`application/source-service.ts`、`application/sync-service.ts`、`module.ts`
- Modify: `backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/source/tests/plugin-gate.test.ts`、`packages/modules/source/tests/sync-service.test.ts`、`backend/workers/ts/tests/assembly.test.ts`

**Interfaces:**
- Consumes: Task 2 `PluginManifest`、`NamespacePluginGate`、`allowAllPluginGate`；Task 4 `createNamespacePluginGate`。
- Produces:
```ts
export const sourceFileManifest: PluginManifest;          // key "source.file", kinds ["source"], resourceTypes ["source"]
export const sourceManualManifest: PluginManifest;        // key "source.manual"
export const sourceWebManifest: PluginManifest;           // key "source.web"
export const sourceApiManifest: PluginManifest;           // key "source.api"
export const sourceBusinessRecordManifest: PluginManifest;// key "source.business_record"
export const sourceDatabaseManifest: PluginManifest;      // key "source.database", kinds ["source","capability"], resourceTypes ["source","db_connection"], ui: { entry: "database" }
export function sourcePluginKey(type: SourceType): string; // `source.${type}`，返回上面 manifest.key
export const sourceManifests: readonly PluginManifest[];
```
所有 manifest 均为 `version: "1.0.0"`、`configSchema: z.strictObject({})`、`inputs/outputs: []`、`defaultEnabled: true`；`sourceDatabaseManifest.secretRefs: ["dsn_ref"]`。
`SourceServiceDeps`、`SyncServiceDeps` 增加 `gate?: NamespacePluginGate`；`SourceModuleDeps` 增加 `gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate)`；`createSourceSyncService(db, documents, connectors, gate = allowAllPluginGate)`。
- 门控语义：
  - `SourceService.create/update/softDelete/sync` 在读取/写入前 `await gate.requireEnabled(source.namespaceId, sourcePluginKey(source.sourceType))`（create 用解析后的 namespaceId+sourceType，update/delete/sync 用现有 source）；list/get 不门控。
  - `SyncService.run` 在确认 source 存在且 active 后，若 `gate.isEnabled(source.namespaceId, sourcePluginKey(source.sourceType)) === false`，调用 `finish(record.id, { result: "failed", counts:{created:0,updated:0,deleted:0,failed:0}, error: "plugin_disabled:<key>", cursor: record.cursorBefore })` 并 return，不调用 connector。
- 组合根：corekg/worker catalog 加入 `sourceManifests`；worker `createSourceSyncService` 传入 Task 4 的 `gate`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/modules/source/tests/plugin-gate.test.ts
const disabled: NamespacePluginGate = {
  isEnabled: async (_ns, key) => key !== "source.manual",
  isAnyEnabled: async (_ns, keys) => keys.some((key) => key !== "source.manual"),
  requireEnabled: async (_ns, key) => { if (key === "source.manual") throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`); },
};
// SourceService.create manual source rejects 409 plugin_disabled:source.manual
// Existing source via service.list(namespaceId) still returns it when gate disabled
// service.update/publicDelete/sync reject 409 for manual source
// SyncService.run with gate disabled finishes sync record failed error "plugin_disabled:source.manual" and connector.list spy not called
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/source test -- plugin-gate`
  - Expected: FAIL（新导出与 gate 依赖不存在）。
- [ ] **Step 3: 实现来源 manifest 与门控**
  - 创建 `source-plugins.ts`、导出 index；在 SourceService/SyncService/module 注入 gate（默认 `allowAllPluginGate`）；更新 corekg/worker 组合根与 assembly 测试 manifest 列表加入 6 个来源 key。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/source test -- plugin-gate source-service sync-service && pnpm --filter @corekg/workers-ts test -- assembly && pnpm --filter @corekg/corekg typecheck`
  - Expected: PASS（无数据库 env 的集成测试 skip）。
- [ ] **Step 5: 提交**
```bash
git add packages/modules/source/src packages/modules/source/tests/plugin-gate.test.ts packages/modules/source/tests/sync-service.test.ts backend/corekg/src/modules.ts backend/workers/ts/src/handlers.ts backend/workers/ts/tests/assembly.test.ts
git commit -m "feat: declare source plugins and gate source writes"
```

---

### Task 7: 标签、词表、Excel、QA 能力插件与门控

**Files:**
- Create: `packages/modules/document/src/plugins/document-plugins.ts`
- Create: `packages/modules/retrieval/src/plugins/retrieval-plugins.ts`
- Modify: `packages/modules/document/src/index.ts`、`application/document-service.ts`、`interfaces/tag.routes.ts`、`interfaces/qa-pair.routes.ts`、`module.ts`
- Modify: `packages/modules/retrieval/src/index.ts`、`interfaces/lexicon.routes.ts`、`module.ts`
- Modify: `backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/document/tests/plugin-gate.test.ts`、`packages/modules/retrieval/tests/lexicon-plugin-gate.test.ts`、`backend/workers/ts/tests/assembly.test.ts`

**Interfaces:**
- Consumes: Task 2 `PluginManifest`、`NamespacePluginGate`、`allowAllPluginGate`；Task 4 gate。
- Produces:
```ts
export const documentTagsManifest: PluginManifest; // key "document.tags", resourceTypes ["tag_group","tag"], ui.entry "tags"
export const documentExcelManifest: PluginManifest; // key "document.excel", resourceTypes ["excel_sheet"], ui.entry "excel"
export const documentQaManifest: PluginManifest;    // key "document.qa", resourceTypes ["qa_pair"], ui.entry "qa"
export const documentManifests: readonly PluginManifest[];
export const retrievalLexiconManifest: PluginManifest; // key "retrieval.lexicon", resourceTypes ["lexicon_entry"], ui.entry "lexicon"
```
`DocumentServiceDeps` 增加 `gate?: NamespacePluginGate`；`TagRouteDeps`、`QaPairRouteDeps`、`LexiconRouteDeps` 增加 `gate?: NamespacePluginGate`；`DocumentModuleDeps`、`RetrievalModuleDeps` 增加 `gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate)`。
- 门控语义：
  - `DocumentService.create` 与 `addVersion`：按 `contentKindOf(mimeType, fileName)` 检查 `document.excel`（excel）或 `source.file`（text）启用；不合格抛 `409 plugin_disabled:<key>`，且在写库前失败。
  - Tag 路由写接口（`POST/PATCH/DELETE /v3/tag-groups*`、`POST/PATCH/DELETE /v3/tags*`、`PUT /v3/documents/:id/tags`）在授权后 `requireEnabled(namespaceId, "document.tags")`；读接口不加门控。
  - QA 路由写接口（`POST /v3/qa-pairs`、`/bulk`、`/import`、`/enabled`、`PATCH /v3/qa-pairs/:id`、`DELETE /v3/qa-pairs/:id`）门控 `document.qa`；`GET /v3/qa-pairs` 保持可读。
  - Lexicon 路由写接口（`POST/PATCH/DELETE /v3/lexicon/*`，含 synonyms/industry-terms）门控 `retrieval.lexicon`；GET 保持可读。
- 组合根 catalog 加入 `documentManifests`、`retrievalLexiconManifest`；模块注入 gate。

- [ ] **Step 1: 写失败测试**

```ts
// packages/modules/document/tests/plugin-gate.test.ts
// 用 disabledGate(["document.tags","document.qa","document.excel","source.file"]) 注册 tag/qa 路由与 DocumentService
// POST /v3/tag-groups with namespace_id/name -> 409 { code: "plugin_disabled", message: "plugin_disabled:document.tags" }
// GET /v3/tag-groups?namespace_id=ns1 -> 200 且保留既有 items
// POST /v3/qa-pairs -> 409 plugin_disabled:document.qa; GET /v3/qa-pairs -> 200
// DocumentService.create mime application/vnd.openxmlformats-officedocument.spreadsheetml.sheet -> rejects plugin_disabled:document.excel
// DocumentService.create text/plain -> rejects plugin_disabled:source.file
// packages/modules/retrieval/tests/lexicon-plugin-gate.test.ts: POST /v3/lexicon/synonyms -> 409, GET -> 200
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/document test -- plugin-gate && pnpm --filter @corekg/retrieval test -- lexicon-plugin-gate`
  - Expected: FAIL（manifest 与 gate 缺失）。
- [ ] **Step 3: 实现能力 manifest 与路由/服务门控**
  - 按 Interfaces 创建两个 plugins 文件并导出；在 DocumentService/Tag/Qa/Lexicon routes 注入 gate（默认 allowAll）并在写入口校验；更新 corekg/worker 组合根 catalog 与 assembly 测试 manifest 列表。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/document test -- plugin-gate && pnpm --filter @corekg/retrieval test -- lexicon-plugin-gate && pnpm --filter @corekg/document test -- tag-namespace excel-api qa-pair-api && pnpm --filter @corekg/retrieval test -- lexicon-namespace && pnpm --filter @corekg/workers-ts test -- assembly`
  - Expected: PASS。
- [ ] **Step 5: 提交**
```bash
git add packages/modules/document/src packages/modules/document/tests/plugin-gate.test.ts packages/modules/retrieval/src packages/modules/retrieval/tests/lexicon-plugin-gate.test.ts backend/corekg/src/modules.ts backend/workers/ts/src/handlers.ts backend/workers/ts/tests/assembly.test.ts
git commit -m "feat: gate tag, lexicon, excel and qa capabilities"
```

---

### Task 8: `semantic.graph` 能力插件与图谱挂载已有 Namespace

**Files:**
- Create: `packages/modules/semantic/src/plugins/semantic-graph-plugin.ts`
- Modify: `packages/modules/semantic/src/index.ts`、`services`/`application/graph-service.ts`、`application/graph-ports.ts`、`infrastructure/postgres-graph.repository.ts`、`interfaces/graph.routes.ts`、`interfaces/schemas.ts`、`interfaces/entity.routes.ts`、`relation.routes.ts`、`fact.routes.ts`、`event.routes.ts`、`resolution.routes.ts`、`recognition.routes.ts`、`module.ts`
- Modify: `packages/modules/extraction/src/interfaces/extraction.routes.ts`、`src/application/consumers.ts`、`src/module.ts`、`src/index.ts`
- Modify: `packages/modules/curation/src/interfaces/curation.routes.ts`、`src/application/curation-service.ts`（若需门控）、`src/module.ts`
- Modify: `backend/insgraph/src/modules.ts`、`backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/semantic/tests/graph-service.test.ts`、`domain.test.ts`、`recognition.routes.test.ts`、新增 `plugin-gate.test.ts`
- Test: `packages/modules/extraction/tests/consumers.test.ts`、`packages/modules/curation/tests/review-routes.test.ts`

**Interfaces:**
- Consumes: Task 2 `PluginManifest`、`NamespacePluginGate`、`allowAllPluginGate`；Task 4 `createNamespacePluginGate`、`createPluginModule`。
- Produces:
```ts
export const semanticGraphManifest: PluginManifest = {
  key: "semantic.graph", version: "1.0.0", kinds: ["capability"],
  configSchema: z.strictObject({}), inputs: [], outputs: [],
  resourceTypes: ["graph","entity","relation","fact","event","ontology","candidate","review"],
  ui: { entry: "graph" }, defaultEnabled: true,
};
// GraphService
export interface CreateGraphInput {
  orgId: Id; namespaceId: Id; namespacePublicId: string;
  name: string; description: string; createdBy: Id; template: GraphTemplate | undefined;
}
// GraphRepository 增加 findByNamespaceId(namespaceId: Id): Promise<KnowledgeGraph | undefined>
// GraphScope 移除 namespaces；GraphTransactions 仅含 graphs/ontologies
```
- `POST /v3/graphs`：`createGraphBody` 增加 `namespace_id: z.string().min(1)`（public id）；路由用 `namespaceDirectory` 解析到 internal namespaceId（验证属调用者 org），先 `authorizer.require({ action:"write", resourceType:"space", resourceId: namespaceId, namespaceId })`，再 `gate.requireEnabled(namespaceId, "semantic.graph")`，再 `graphs.create({ ..., namespaceId, namespacePublicId, ... })`；若该 Namespace 已有图谱抛 `409 graph_namespace_conflict`；不再调用 `NamespaceWriter.create`。
- `GraphService.archive` 只 `graphs.update(..., status:"archived")`，不归档 Namespace；`POST /v3/graphs` 不再隐式建 Namespace；`SemanticModuleDeps` 移除 `graphNamespaces`，增加 `gate?: NamespacePluginGate | ((db: Db) => NamespacePluginGate)`。
- 门控写接口：`semantic` 下 graph/tag/edge/node/relation/template 写接口、`POST /v3/entities`、`POST /v3/relations`、`POST /v3/facts`、`POST /v3/events`、`POST /v3/resolutions/*`、`POST /v3/recognitions`、`extraction` `POST /v3/graphs/:id/extractions`、`curation` `POST /v3/reviews/:id/approve|reject`、`POST /v3/graphs/:id/publish|deprecate`，在权限校验后 `requireEnabled(namespaceId, "semantic.graph")`；GET/列表/图查询保持可读。
- 抽取自动触发：`registerExtractionConsumers` deps 增加 `gate?: NamespacePluginGate`；事件 `passage.created` 对应 namespace 的 `semantic.graph` 停用时直接 return，不创建 run；`ExtractionModuleDeps` 增加 `gate` 注入路由。
- `backend/insgraph/src/modules.ts`：删除 `createNamespaceWriter` 与 `graphNamespaces`；构造 `catalog = createPluginCatalog([semanticGraphManifest])`，注册 `createPluginModule(...)`，`createSemanticModule`/`createExtractionModule`/`createCurationModule` 注入 `createNamespacePluginGate({ db, catalog })`；`backend/insgraph/package.json` 确认已加 `@corekg/plugin`。corekg/worker catalog 也加入 `semanticGraphManifest`（corekg 若未装 semantic 依赖，则只在需要 semantic 的 assembly 中使用；worker 已有 `@corekg/semantic` 依赖，直接加入 catalog 与 gate）。

- [ ] **Step 1: 写失败测试**
  - 改写/新增断言：
```ts
// graph-service.test.ts
const ns = await createNamespaceFixture(...);
await expect(service.create({ orgId, namespaceId: ns.id, namespacePublicId: ns.publicId, name: "g1", description: "", createdBy: 1, template: undefined })).resolves.toMatchObject({ namespaceId: ns.id });
// 同 namespace 再次 create rejects status 409
// 另一个 namespace 可再建图，且不新增 namespaces 行数
// archive 后 namespace 仍为 active
// plugin-gate.test.ts: POST /v3/graphs with disabled semantic.graph -> 409 plugin_disabled:semantic.graph；GET /v3/graphs/:id -> 200
// entity/relation/fact/event/curation writes -> 409 when disabled; GET reads 200
// extraction consumer with disabled gate creates no run
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/semantic test -- graph-service plugin-gate && pnpm --filter @corekg/extraction test -- consumers && pnpm --filter @corekg/curation test -- review-routes`
  - Expected: FAIL（manifest/新输入字段/gate 不存在）。
- [ ] **Step 3: 实现图谱容器迁移与门控**
  - 按 Interfaces 修改 GraphService/ports/repo/routes/schemas、删除隐式 Namespace 创建与归档；在 semantic/extraction/curation 写入口注入 gate；更新 insgraph/corekg/worker 组合根与测试。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/semantic test && pnpm --filter @corekg/extraction test && pnpm --filter @corekg/curation test && pnpm --filter @corekg/insgraph typecheck && pnpm --filter @corekg/workers-ts test -- assembly`
  - Expected: PASS（数据库集成/迁移测试缺 env 时 skip）。
- [ ] **Step 5: 提交**
```bash
git add packages/modules/semantic/src packages/modules/semantic/tests packages/modules/extraction/src packages/modules/extraction/tests/consumers.test.ts packages/modules/curation/src packages/modules/curation/tests/review-routes.test.ts backend/insgraph/src/modules.ts backend/corekg/src/modules.ts backend/workers/ts/src/handlers.ts backend/workers/ts/tests/assembly.test.ts
git commit -m "feat: mount semantic graph on existing namespaces with plugin gate"
```

---

### Task 9: 前端 Namespace 插件/能力页与导航门控

**Files:**
- Create: `frontend/web/src/api/v3/domains/plugins.ts`
- Modify: `frontend/web/src/v3/pages/namespace/NamespacePages.tsx`、`frontend/web/src/pages/settings/SettingsSidebar/index.tsx`（移除全局标签/词表入口；`frontend/web/src/pages/settings/layout.tsx` 的旧路径过渡保留）
- Test: `frontend/web/tests/namespace-ui.test.tsx`
- Test: `frontend/web/tests/plugins-ui.test.tsx`

**Interfaces:**
- Consumes: Task 1 `NamespacePluginResponse`；Task 4 `GET/PUT /v3/namespaces/:id/plugins`。
- Produces:
```ts
// frontend/web/src/api/v3/domains/plugins.ts
export function listNamespacePlugins(namespaceId: string): Promise<{ items: NamespacePluginResponse[] }>;
export function updateNamespacePlugin(
  namespaceId: string, key: string,
  input: { enabled?: boolean; config?: unknown },
): Promise<NamespacePluginResponse>;
```
- `NamespaceCapabilitiesPage`：调用 `listNamespacePlugins(id)`；admin 渲染每个插件卡片（`key`、`version`、`enabled` Switch）；Switch 调 `updateNamespacePlugin(id, key, { enabled })` 成功更新本地列表；根据 `enabled === false` 隐藏该插件 `ui.entry` 对应的写入口链接，仍显示“已停用（数据只读）”提示；`ui.entry` 映射：`tags -> /settings/tag-group`、`lexicon -> /settings/synonym`、`qa -> /namespaces/:id/docs`、`excel -> /namespaces/:id/docs`、`graph -> /graph`、`workflows -> /namespaces/:id/workflows`、`database -> /namespaces/:id/database`（Task 13 建页）。普通成员只读展示启停状态，不显示 Switch。
- `NamespaceLayout` 导航：调用插件列表的后备加载失败时不隐藏入口（避免误伤）；若成功且 `processing.workflow` 停用则隐藏「工作流」导航项，否则显示。
- 全局 `SettingsSidebar` 移除标签分类/标签/同义词/行业名词入口；旧 `/settings/tag*` 等路由保留过渡，不删页面文件。

- [ ] **Step 1: 写失败测试**
```ts
// frontend/web/tests/plugins-ui.test.tsx
// stubFetch GET /v3/namespaces/ns1/plugins -> items: [{ key: "document.tags", ..., enabled: true, ui: { entry: "tags" } }, { key: "document.qa", ..., enabled: false, ui: { entry: "qa" } }]
// render NamespaceCapabilitiesPage in MemoryRouter route /namespaces/ns1/capabilities
// await screen.findByText("document.tags"); expect(screen.getByText(/只读/)).toBeTruthy()
// click switch for document.tags -> assert PUT /v3/namespaces/ns1/plugins/document.tags body { enabled: false }
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/web test -- plugins-ui namespace-ui`
  - Expected: FAIL（API/组件行为不存在）。
- [ ] **Step 3: 实现前端插件 API、能力页与导航**
  - 按 Interfaces 新增 API 与页面逻辑；更新现有 `namespace-ui.test.tsx` 以适配新的能力页请求（stub GET 插件接口返回空数组时显示空状态）。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/web test -- plugins-ui namespace-ui && pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint`
  - Expected: PASS。
- [ ] **Step 5: 提交**
```bash
git add frontend/web/src/api/v3/domains/plugins.ts frontend/web/src/v3/pages/namespace/NamespacePages.tsx frontend/web/src/pages/settings/SettingsSidebar frontend/web/tests/namespace-ui.test.tsx frontend/web/tests/plugins-ui.test.tsx
git commit -m "feat: show namespace plugins and gate capability entries"
```

---

### Task 10: 数据库连接器只读查询、连接测试与 SQL 校验

**Files:**
- Create: `packages/integrations/src/source-connectors/database-query.ts`
- Modify: `packages/integrations/src/source-connectors/database.ts`、`index.ts`
- Test: `packages/integrations/tests/database-query-validator.test.ts`
- Test: `packages/integrations/tests/source-connectors-database.test.ts`

**Interfaces:**
- Consumes: 现有 `pgPools`/`mysqlPools`、`readSecret`、`cellText`、只读事务用法。
- Produces:
```ts
// database.ts (existing exports remain)
export interface DatabaseSourceSpec {
  dsnRef: string; schema: string; tables: DatabaseTableConfig[]; batchSize: number;
}
export function validateDatabaseConfigShape(config: unknown): DatabaseSourceSpec; // 不读取环境变量
export interface ReadonlyQueryResult { columns: string[]; rows: string[][]; truncated: boolean; }
export const DEFAULT_READONLY_LIMITS = {
  maxSqlBytes: 128 * 1024, maxRows: 200, maxBytes: 512 * 1024,
  timeoutMs: 15000, maxParams: 256,
} as const;
// database-query.ts
export function validateDatabaseQuery(sql: string, allowedTables: readonly string[]): void;
// database.ts：扩展现有 DatabaseConnector（已有 listTables/readRows 保留）
export interface DatabaseConnector extends SourceConnector {
  testConnection(config: unknown): Promise<void>;
  queryReadonly(config: unknown, sql: string, params?: unknown[]): Promise<ReadonlyQueryResult>;
}
```
- `validateDatabaseConfigShape` 校验：`dsn_ref` 匹配 `SOURCE_[A-Z0-9_]+`、`schema`/表名/列名合法标识符、`tables` 非空、`primary_key` 在 columns 中、`where` 不含 `;`/`--`/`/*`、`batch_size` 1..1000 缺省 200；`databaseConfigOf` 复用 shape 后再 `readSecret` 并由 DSN URL 推 driver。
- `validateDatabaseQuery` 规则：trim 后长度 1..128KiB；拒绝 `;`、`--`、`/*`、`*/`；必须以 `SELECT` 或 `WITH` 开头（大小写不敏感）；拒绝关键字 `insert/update/delete/drop/alter/create/truncate/grant/revoke/call/do/copy/merge/replace/lock/vacuum/analyze/refresh/set/reset`；收集 CTE 名（`(\bwith|,)\s*([a-z_][a-z0-9_]*)\s+as\s*\(`）；提取 `from|join` 后表名（支持 `"t"`/`` `t` ``/`schema.t`），去掉 schema 后必须在 `allowedTables` 或 CTE 名集合内，否则抛 `AppError("invalid_argument", 400, "table_not_allowed")`。文件顶部注明 `// shortcut: 词法级 SQL 校验，不做完整 SQL 解析；需要完整语法覆盖时引入 SQL parser。`
- `testConnection(config)`：`databaseConfigOf(config)` 后用对应缓存 pool 执行 `select 1`，失败抛 `AppError("connection_failed", 400, "connection_failed")`（不返回底层错误文本）。
- `queryReadonly(config, sql, params = [])`：`params.length > 256` 抛 `invalid_argument`；`validateDatabaseQuery(sql, allowedTables)`；PG `begin read only` + `set local statement_timeout = 15000`，MySQL `set session max_execution_time = 15000` + `start transaction read only`；结果转 `cellText`，按 `maxRows=200` 与逐行 `Buffer.byteLength(JSON.stringify(row))` 累计 `maxBytes=512KiB` 截断并设置 `truncated=true`（至少保留完整行，不切半行）；PG/MySQL 超时与驱动错误映射为 `AppError("query_failed", 400, "query_failed")`（超时消息 `query_timeout` 用 408）。不得打印 SQL/结果/DSN。

- [ ] **Step 1: 写单元失败测试（无需数据库）**
```ts
// packages/integrations/tests/database-query-validator.test.ts
expect(() => validateDatabaseQuery("select * from orders where id = $1", ["orders"])).not.toThrow();
expect(() => validateDatabaseQuery("with x as (select * from orders) select * from x", ["orders"])).not.toThrow();
expect(() => validateDatabaseQuery("delete from orders", ["orders"])).toThrow(/read_only/);
expect(() => validateDatabaseQuery("select * from orders; drop table orders", ["orders"])).toThrow();
expect(() => validateDatabaseQuery("select * from orders -- note", ["orders"])).toThrow();
expect(() => validateDatabaseQuery("select * from secret_table", ["orders"])).toThrow(/table_not_allowed/);
expect(() => validateDatabaseQuery("select * from public.\"orders\"", ["orders"])).not.toThrow();
expect(validateDatabaseConfigShape({ dsn_ref: "SOURCE_X", schema: "public", tables: [{ name: "orders", primary_key: "id", columns: ["id"] }] })).toMatchObject({ batchSize: 200 });
expect(() => validateDatabaseConfigShape({ dsn_ref: "DATABASE_URL", schema: "public", tables: [{ name: "orders", primary_key: "id", columns: ["id"] }] })).toThrow(/dsn_ref_must_start_with_SOURCE_/);
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/integrations test -- database-query-validator`
  - Expected: FAIL（新函数不存在）。
- [ ] **Step 3: 实现校验、testConnection 与 queryReadonly**
  - 按 Interfaces 拆分 config shape 与 secret 解析，实现 query validator 与只读执行；扩展 `source-connectors-database.test.ts` 在现有 PG/MySQL env 守卫用例中加：`testConnection(pgConfig)` resolves、`queryReadonly(pgConfig, "select id,name from <pgTable> order by id", [])` 返回 3 行（或按 env 数据）、写语句/非白名单拒绝、`queryReadonly` 返回行数不超过 200 且设置 `truncated`（插入 >200 行仅在该 env 用例中或 mock 参数限制测试）。
  - 如果 env 用例无法造 >512KiB 数据，增加对 `mkResult` 截断 helper 的纯单测（将截断逻辑导出为 `truncateRows` 或通过小 `maxRows` 参数测试）。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/integrations test -- database-query-validator source-connectors-database && pnpm --filter @corekg/integrations typecheck`
  - Expected: PASS（无 PG/MySQL env 时真实连接用例 skip）。
- [ ] **Step 5: 提交**
```bash
git add packages/integrations/src/source-connectors/database-query.ts packages/integrations/src/source-connectors/database.ts packages/integrations/src/source-connectors/index.ts packages/integrations/tests/database-query-validator.test.ts packages/integrations/tests/source-connectors-database.test.ts
git commit -m "feat: add readonly database query validation and connector methods"
```

---

### Task 11: `database_connections` 表、连接服务与来源连接复用

**Files:**
- Create: `database/migrations/v3.3_0002__create_database_connections.sql`
- Create: `packages/modules/source/src/domain/connection.ts`
- Create: `packages/modules/source/src/application/connection-service.ts`、`connection-ports.ts`
- Create: `packages/modules/source/src/infrastructure/postgres-connection.repository.ts`
- Modify: `packages/modules/source/src/application/ports.ts`、`source-service.ts`、`sync-service.ts`、`module.ts`、`index.ts`
- Modify: `backend/workers/ts/src/handlers.ts`（组装 resolver）
- Test: `packages/modules/source/tests/connection-service.test.ts`、`packages/modules/source/tests/source-connection.test.ts`

**Interfaces:**
- Consumes: Task 10 `DatabaseConnector`、`validateDatabaseConfigShape`、`configSecretError`；Task 1 DB contracts 语义（领域类型与 contracts 对齐，字段 camelCase 内部）。
- Produces:
```ts
// domain/connection.ts
export type DatabaseDriver = "postgres" | "mysql";
export type DatabaseConnectionStatus = "active" | "disabled" | "deleted";
export interface DatabaseTableSpec { name: string; primaryKey: string; columns: string[]; where?: string }
export interface DatabaseConnection {
  id: number; publicId: string; orgId: number; namespaceId: number;
  name: string; driver: DatabaseDriver; dsnRef: string; schemaName: string;
  allowedTables: DatabaseTableSpec[]; status: DatabaseConnectionStatus;
  createdBy: number; createdAt: Date; updatedAt: Date;
}
// application/connection-ports.ts
export interface DatabaseConnectionRepository {
  list(namespaceId: number): Promise<DatabaseConnection[]>;
  findById(orgId: number, namespaceId: number, id: number): Promise<DatabaseConnection | undefined>;
  findByPublicId(orgId: number, namespaceId: number, publicId: string): Promise<DatabaseConnection | undefined>;
  insert(trx: Trx, input: { publicId: string; orgId: number; namespaceId: number; name: string; driver: DatabaseDriver; dsnRef: string; schemaName: string; allowedTables: DatabaseTableSpec[]; createdBy: number }): Promise<DatabaseConnection>;
  update(orgId: number, namespaceId: number, id: number, patch: { name?: string; dsnRef?: string; schemaName?: string; allowedTables?: DatabaseTableSpec[]; status?: DatabaseConnectionStatus }): Promise<DatabaseConnection | undefined>;
  softDelete(orgId: number, namespaceId: number, id: number): Promise<void>;
}
export interface ResolvedDatabaseConnection {
  dsnRef: string; schema: string; tables: DatabaseTableSpec[];
}
export interface DatabaseConnectionResolver {
  resolveForSource(input: { orgId: number; namespaceId: number; publicId: string }): Promise<ResolvedDatabaseConnection | undefined>;
}
// application/connection-service.ts
export class DatabaseConnectionService implements DatabaseConnectionResolver {
  constructor(deps: { db: Db; repository: DatabaseConnectionRepository; connector: DatabaseConnector; now?: () => Date });
  list(orgId: number, namespaceId: number): Promise<DatabaseConnection[]>;
  getByPublicId(orgId: number, namespaceId: number, publicId: string): Promise<DatabaseConnection>; // 404 database_connection_not_found
  create(input: { orgId: number; namespaceId: number; actorId: number; values: {
    name: string; driver: DatabaseDriver; dsnRef: string; schemaName: string; allowedTables: DatabaseTableSpec[];
  }}): Promise<DatabaseConnection>;
  update(input: { orgId: number; namespaceId: number; publicId: string; values: { name?: string; dsnRef?: string; schemaName?: string; allowedTables?: DatabaseTableSpec[] } }): Promise<DatabaseConnection>;
  softDelete(orgId: number, namespaceId: number, publicId: string): Promise<void>;
  test(orgId: number, namespaceId: number, publicId: string): Promise<{ connectionStatus: "valid" | "invalid"; failureReason: string }>;
  resolveForSource(input: { orgId: number; namespaceId: number; publicId: string }): Promise<ResolvedDatabaseConnection | undefined>;
}
// source-service.ts
SourceServiceDeps 增加 connections?: DatabaseConnectionResolver;
SourceService.effectiveConfig(source: Source): Promise<unknown>;
```
- 迁移 SQL 使用 Spec §4.3 定义；`allowed_tables` 为 `jsonb` 数组，存储 `[{ name, primary_key, columns, where? }]`（snake_case 落库，camelCase 映射）；`dsn_ref` 只允许 `SOURCE_*`；唯一约束 `uk_database_connections_namespace_name ON database_connections(namespace_id, lower(name)) WHERE status <> 'deleted'`。
- 服务校验：`name` trim 1..128，`dsn_ref` 匹配 `SOURCE_[A-Z0-9_]+`，`schema_name`/表名/列名合法标识符，`allowed_tables` 非空且 primary_key 在 columns，`configSecretError({ dsn_ref, schema: schemaName, tables: snakeCaseTables })` 无错误；非法抛 `400 invalid_argument`；同 namespace 重名映射 `409 database_connection_name_conflict`；不同 namespace 同名允许；跨 namespace/跨 org 查询按 `(org_id, namespace_id)` 过滤返回 404。`resolveForSource` 只查 `status = 'active'` 且同 namespace 行，返回 `{ dsnRef, schema: schemaName, tables: allowedTables }`；不存在返回 undefined。
- `SourceService.effectiveConfig(source)`：非 database 返回 `source.config`；database 且 config 是对象含非空字符串 `connection_id` 时调用 `connections.resolveForSource({ orgId: source.orgId, namespaceId: source.namespaceId, publicId: config.connection_id })`；undefined 抛 `AppError("db_connection_unavailable", 400, "db_connection_unavailable")`；找到则返回 `{ dsn_ref: resolved.dsnRef, schema: resolved.schema, tables: resolved.tables.map(toSnake), ...(config.batch_size === undefined ? {} : { batch_size: config.batch_size }) }`（`connection_id` 优先于任何内联 `dsn_ref/schema/tables`）；没有 `connection_id` 时返回原 config（兼容旧内联）。
- `SourceService.create/update/sync` 校验配置时使用 `await this.effectiveConfig(...)` 并让 connector 校验该 effective config，但数据库存储保留原始 `config`（不落解析后的 DSN）。`SyncService` 在 `run` 内通过注入的 `configResolver?: (source: Source) => Promise<unknown>`（module/worker 传入 `SourceService.effectiveConfig` 或等价 resolver）解析一次后传给 `connector.list({ config: effectiveConfig, ... })`；无 resolver 时用 `source.config`。DbBrowser 兼容路由在 Task 12 使用 effectiveConfig。
- `source/module.ts`：构造 `connector = connectors.get("database")`（要求具备 `testConnection/queryReadonly`），构造 `DatabaseConnectionService` 并传给 SourceService；`createSourceSyncService(db, documents, connectors, gate, configResolver?)` 增加可选 resolver 参数（worker 构建 connection repo/service/resolver 传入；或直接传入 `(source) => effectiveConfig`）。

- [ ] **Step 1: 写失败测试**
```ts
// packages/modules/source/tests/connection-service.test.ts (TEST_DATABASE_URL guarded)
// create/list/get/update/softDelete connection；另一 namespace list 不包含；getByPublicId(otherNs, id) rejects 404
// dsn_ref "DATABASE_URL" -> 400 invalid_argument
// duplicate name same namespace -> 409 database_connection_name_conflict
// resolveForSource returns { schema: "public", tables: [...] } for active row, undefined for other namespace
// packages/modules/source/tests/source-connection.test.ts
// 用 fake connector + fake resolver：database source config { connection_id: "conn1", batch_size: 50 } 创建成功且 stored config 仍是 { connection_id: "conn1", batch_size: 50 }
// unknown/cross-namespace connection_id -> rejects 400 code/message "db_connection_unavailable"
// 旧内联 config { dsn_ref, schema, tables } 仍创建成功
// SyncService 收到 resolved config（fake resolver 返回 tables），connector.list spy 的 input.config 含 resolved dsn_ref/schema/tables
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/source test -- connection-service source-connection`
  - Expected: FAIL（表/服务/resolver 不存在）。
- [ ] **Step 3: 实现迁移、连接模块与来源复用**
  - 创建迁移、domain/ports/repository/service，导出；更新 SourceService/SyncService/module 与 Worker 组装；更新 `source/src/application/ports.ts` 中 database config 类型若需补充 `connection_id?` 字段/解析辅助（不改变旧字段）。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/source test -- connection-service source-connection source-service sync-service && pnpm --filter @corekg/source typecheck`
  - Expected: PASS（无 env 的 DB/同步真实集成测试 skip，fake 用例通过）。
- [ ] **Step 5: 提交**
```bash
git add database/migrations/v3.3_0002__create_database_connections.sql packages/modules/source/src/domain/connection.ts packages/modules/source/src/application/connection-service.ts packages/modules/source/src/application/connection-ports.ts packages/modules/source/src/infrastructure/postgres-connection.repository.ts packages/modules/source/src/application/ports.ts packages/modules/source/src/application/source-service.ts packages/modules/source/src/application/sync-service.ts packages/modules/source/src/module.ts packages/modules/source/src/index.ts backend/workers/ts/src/handlers.ts packages/modules/source/tests/connection-service.test.ts packages/modules/source/tests/source-connection.test.ts
git commit -m "feat: add namespace database connections and source reuse"
```

---

### Task 12: 数据库连接 HTTP API、只读查询审计与旧路由兼容

**Files:**
- Create: `packages/modules/source/src/interfaces/database.routes.ts`
- Modify: `packages/modules/source/src/application/connection-service.ts`、`application/connection-ports.ts`、`module.ts`、`index.ts`
- Modify: `packages/modules/source/src/interfaces/db-browser.routes.ts`、`source.routes.ts`（如 DTO config 形态需要）
- Modify: `backend/corekg/src/modules.ts`（注入 gate）、`backend/workers/ts/src/handlers.ts`（已传 gate/resolver）
- Test: `packages/modules/source/tests/database-routes.test.ts`
- Test: `packages/modules/source/tests/db-browser.test.ts`

**Interfaces:**
- Consumes: Task 1 `databaseConnection*`、`databaseQueryResponseSchema`、`db.query.executed`；Task 10 `queryReadonly`；Task 11 `DatabaseConnectionService`；Task 4 `NamespacePluginGate`。
- Produces:
```ts
// DatabaseConnectionService additions
queryReadonly(input: {
  orgId: number; namespaceId: number; actorId: number; publicId: string; sql: string; params?: unknown[];
}): Promise<{ columns: string[]; rows: string[][]; truncated: boolean; rowCount: number; elapsedMs: number }>;
listTables(orgId: number, namespaceId: number, publicId: string): Promise<Array<{ name: string; primaryKey: string; columns: string[] }>>;
readRows(orgId: number, namespaceId: number, publicId: string, table: string, offset: number, limit: number): Promise<{ columns: string[]; rows: string[][] }>;
// DTO routes (all paths use namespace public id in :ns; connection :id is public id)
GET/POST   /v3/namespaces/:ns/database/connections
GET/PATCH/DELETE /v3/namespaces/:ns/database/connections/:id
POST       /v3/namespaces/:ns/database/connections/:id/test
GET        /v3/namespaces/:ns/database/connections/:id/tables
GET        /v3/namespaces/:ns/database/connections/:id/tables/:table/rows
POST       /v3/namespaces/:ns/database/connections/:id/query
```
- 路由权限与门控：所有路由要求 `Authenticator` + 解析 namespace（`SpaceDirectoryLike`）；`POST/PATCH/DELETE` 与 `/test` 要求 `write` 且 `gate.requireEnabled(namespaceId, "source.database")`；`GET` 列表/详情/tables/rows 与 `POST /query` 要求 `read` 且**不**校验插件启用（停用只读保留，query 返回结果）；`POST /query` body `{ sql: string, params?: unknown[] }`，返回 `databaseQueryResponseSchema` 字段；限额校验/截断由 connector 完成。
- 审计：`queryReadonly` 成功后在同一 `withTransaction` 向 outbox 追加 `db.query.executed`：`aggregate_type: "database_connection"`, `aggregate_id: String(connection.id)`, `org_id: String(orgId)`, `namespace_id: String(namespaceId)`, payload `{ connection_id: String(connection.id), actor_id: String(actorId), row_count: rowCount, elapsed_ms: elapsedMs, sql_sha256: sha256(sql), truncated }`；仅此 6 个 payload 字段；不写 SQL/结果/DSN；错误路径不写敏感日志。
- 旧兼容：`DbBrowserRouteDeps` 增加 `gate?`/`sourceConfig` 解析，`GET /v3/sources/:id/db/tables*` 用 source 的 `effectiveConfig(source)` 解析（支持 `connection_id`）；`POST /v3/sources/db/test` 若 config 含 `connection_id` 则解析同 namespace 连接配置并校验；该写/测试路由要求 `write` 且 `source.database` 启用；旧浏览读保持可读。`SourceService` 提供 `effectiveConfigForRoute(orgId, publicId)` 或在路由注入 resolver，确保不直接查表。
- `backend/corekg/src/modules.ts` 将 Task 4/6 的 gate 传给 `createSourceModule`。

- [ ] **Step 1: 写失败测试**
```ts
// packages/modules/source/tests/database-routes.test.ts
// stub service/connector/auth/spaces/authorizer/gate
// GET /v3/namespaces/ns1/database/connections -> 200 items，namespace_id 为 public id；authorizer 收到 resourceType "space" resourceId nsInternal namespaceId nsInternal
// POST connections when gate disabled -> 409 plugin_disabled:source.database
// POST .../query when gate disabled -> 200（假 connector 返回 2 行）且 outbox 捕获事件 payload keys 严格等于 ["actor_id","connection_id","elapsed_ms","row_count","sql_sha256","truncated"]
// 事件 payload 不含 sql/dsn/rows；sql_sha256 === createHash("sha256").update(sql).digest("hex")
// GET /v3/namespaces/ns1/database/connections/otherNsConnId -> 404
// POST query invalid SQL (fake connector throws) -> 400 且响应体不含 SQL 原文
// packages/modules/source/tests/db-browser.test.ts 增加 connection_id 来源浏览用例与停用 source.database 后 GET 200 / POST test 409
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/source test -- database-routes db-browser`
  - Expected: FAIL（路由未注册/方法不存在）。
- [ ] **Step 3: 实现数据库路由、审计与兼容**
  - 按 Interfaces 实现 service query/list/read 方法与路由；在 `module.ts` 注册 `registerDatabaseRoutes` 并传入 gate/connector/connection service；更新旧 `db-browser.routes.ts` 解析 effective config。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/source test -- database-routes db-browser source-service sync-service db-browser && pnpm --filter @corekg/source typecheck && pnpm --filter @corekg/corekg typecheck`
  - Expected: PASS（真实数据库测试缺 env 时 skip）。
- [ ] **Step 5: 提交**
```bash
git add packages/modules/source/src/interfaces/database.routes.ts packages/modules/source/src/application/connection-service.ts packages/modules/source/src/application/connection-ports.ts packages/modules/source/src/interfaces/db-browser.routes.ts packages/modules/source/src/module.ts packages/modules/source/src/index.ts backend/corekg/src/modules.ts packages/modules/source/tests/database-routes.test.ts packages/modules/source/tests/db-browser.test.ts
git commit -m "feat: expose namespace database connection API with readonly audit"
```

---

### Task 13: 前端数据库连接管理页与 API

**Files:**
- Create: `frontend/web/src/api/v3/domains/database.ts`
- Create: `frontend/web/src/v3/pages/namespace/DatabaseConnectionsPage.tsx`
- Modify: `frontend/web/src/router/index.tsx`、`frontend/web/src/v3/pages/namespace/NamespacePages.tsx`（数据库入口映射）
- Test: `frontend/web/tests/database-ui.test.tsx`

**Interfaces:**
- Consumes: Task 1 类型、Task 12 路由；现有 `rest` client；`NamespaceCapabilitiesPage` `ui.entry === "database"` 链接。
- Produces:
```ts
// database.ts
listDatabaseConnections(nsId: string): Promise<{ items: DatabaseConnectionResponse[] }>;
createDatabaseConnection(nsId: string, input: CreateDatabaseConnectionRequest): Promise<DatabaseConnectionResponse>;
updateDatabaseConnection(nsId: string, id: string, input: UpdateDatabaseConnectionRequest): Promise<DatabaseConnectionResponse>;
deleteDatabaseConnection(nsId: string, id: string): Promise<void>;
testDatabaseConnection(nsId: string, id: string): Promise<DatabaseConnectionTestResponse>;
listDatabaseTables(nsId: string, id: string): Promise<{ items: Array<{ name: string; primary_key: string; columns: string[] }> }>;
listDatabaseRows(nsId: string, id: string, table: string, offset: number, limit: number): Promise<{ columns: string[]; rows: string[][]; offset: number; limit: number }>;
queryDatabase(nsId: string, id: string, input: { sql: string; params?: unknown[] }): Promise<DatabaseQueryResponse>;
```
- 页面：路由 `/namespaces/:id/database`（懒加载）；列出连接名称/驱动/状态；管理员可见新建/编辑/删除/测试按钮（`source.database` 停用时这些按钮隐藏，页面仍显示只读列表）；选择连接可浏览表与行、输入只读 SQL 查询并展示结果，`truncated === true` 显示“结果已截断”提示；不显示解析后的 DSN，只显示 `dsn_ref`。
- API 路径用 `encodeURIComponent`。

- [ ] **Step 1: 写失败测试**
```ts
// frontend/web/tests/database-ui.test.tsx
// stub GET /v3/namespaces/ns1/plugins -> source.database enabled true
// stub GET /v3/namespaces/ns1/database/connections -> one connection
// render /namespaces/ns1/database；expect text "erp" and "SOURCE_ERP"
// POST query returns { columns:["id"], rows:[["1"]], truncated:true, row_count:1, elapsed_ms:2 } -> expect "结果已截断"
// disabled source.database plugin -> 新建按钮不渲染，连接列表仍显示
```
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/web test -- database-ui`
  - Expected: FAIL（API/页面/路由不存在）。
- [ ] **Step 3: 实现数据库 API、页面与路由**
  - 按 Interfaces 新建 API 与页面，router 懒加载路由；`NamespaceCapabilitiesPage` 数据库入口指向 `/namespaces/:id/database`；保持旧 `api/v3/domains/db.ts` 文件不动（兼容）。
- [ ] **Step 4: 运行测试确认通过**
  - Run: `pnpm --filter @corekg/web test -- database-ui plugins-ui namespace-ui && pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint`
  - Expected: PASS。
- [ ] **Step 5: 提交**
```bash
git add frontend/web/src/api/v3/domains/database.ts frontend/web/src/v3/pages/namespace/DatabaseConnectionsPage.tsx frontend/web/src/router/index.tsx frontend/web/src/v3/pages/namespace/NamespacePages.tsx frontend/web/tests/database-ui.test.tsx
git commit -m "feat: add namespace database connections UI"
```

---

### Task 14: Turn-off 矩阵测试、文档回写与全量验证

**Files:**
- Create: `packages/modules/plugin/tests/turn-off-each.test.ts`
- Modify: `docs/design/V3_0_命名空间与插件架构.md`、`docs/design/V3_0_模块索引.md`、`docs/design/V3_2.1_数据源.md`、`docs/design/V3_1.6_事件.md`、`docs/plans/2026-12-15-plugin-database-implementation.md`（状态与实施差异）
- Test: 全量现有测试 + 新增 `turn-off-each.test.ts`

**Interfaces:**
- Consumes: Task 2 catalog/registry/gate、Task 4 plugin service/gate、Tasks 5–8 各插件 manifest 列表、Task 10–12 DB。
- Produces: `docs/...` 状态更新为已实现；记录实际实现差异（如 `database_connections.allowed_tables` 为表描述对象数组、`NamespacePluginResponse.name = key`、`source.database` 只读查询权限为 `read`、只读 SQL 词法校验限制、图谱 `semantic.graph` 只归档图谱不归档 Namespace、v1 每 key 单版本）。

- [ ] **Step 1: 写矩阵测试**
```ts
// packages/modules/plugin/tests/turn-off-each.test.ts
// 从各模块公共入口汇总 builtInManifests（processing/passage/pipeline/source/document/retrieval/semantic）
// 建独立 schema + runMigrations（TEST_DATABASE_URL guarded），创建 org + 两个 namespace
// 对每个 manifest key：service.update(ns1, key, { enabled: false })；
//   expect(await gate.isEnabled(ns1, key)).toBe(false);
//   await expect(gate.requireEnabled(ns1, key)).rejects.toMatchObject({ status: 409, code: "plugin_disabled", message: `plugin_disabled:${key}` });
//   expect(await gate.isEnabled(ns2, key)).toBe(true);
//   service.update(ns1, key, { enabled: true }); expect(await gate.isEnabled(ns1, key)).toBe(true);
// 断言汇总列表长度与各 Task 导出 manifest 去重后 key 一致（没有遗漏新插件）
```
- [ ] **Step 2: 运行测试确认失败/覆盖**
  - Run: `pnpm --filter @corekg/plugin test -- turn-off-each`
  - Expected: 首次若缺少 DB env 则 skip（记录 skip）；有 env 时 PASS；若任一 manifest 未导出则 FAIL 并补齐导出。
- [ ] **Step 3: 文档回写**
  - 更新上述 5 个文档的“实施状态/验收 checkbox/迁移编号/接口差异/风险提示”；`V3_0_命名空间与插件架构.md` 将 M2/M3 插件与数据库项标为已完成并列出本计划 Task 1–13 已落地事实；保留“只读 SQL 不是数据库权限边界”提示；不修改历史迁移与 `V2/`。
- [ ] **Step 4: 全量验证**
  - Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
  - Expected: 全部退出码 0；仅缺 `TEST_DATABASE_URL`/`TEST_SOURCE_MYSQL_URL` 的真实 DB 测试显示 skip，不得有失败。另运行 `pnpm --filter @corekg/plugin test -- turn-off-each`（有 env 时验证矩阵）。
- [ ] **Step 5: 提交**
```bash
git add packages/modules/plugin/tests/turn-off-each.test.ts docs/design/V3_0_命名空间与插件架构.md docs/design/V3_0_模块索引.md docs/design/V3_2.1_数据源.md docs/design/V3_1.6_事件.md docs/plans/2026-12-15-plugin-database-implementation.md
git commit -m "test: cover plugin turn-off matrix and sync docs"
```

---

## 自检记录（计划编写时）

- Spec 覆盖：契约/事件（Task 1）、manifest/catalog/registry/secret-ref（Task 2）、API/Worker 拆分（Task 3）、`namespace_plugins` 与 API/门控（Task 4）、处理工作流（Task 5）、六来源（Task 6）、标签/词表/Excel/QA（Task 7）、图谱挂载已有 Namespace 与只读/写门控（Task 8）、插件/能力前端（Task 9）、数据库只读连接器与 SQL 校验（Task 10）、`database_connections` 与来源 `connection_id`（Task 11）、数据库 HTTP/审计/旧路由兼容（Task 12）、数据库前端（Task 13）、turn-off 矩阵/文档/全量检查（Task 14）。
- 类型一致性：统一使用 `PluginCatalog`（manifest 查询）、`PluginRegistry`（Worker handler）、`NamespacePluginGate`（业务门控）、`DatabaseConnectionResolver`（来源连接复用）、`DatabaseConnector.testConnection/queryReadonly`（数据库执行）；事件字段统一 `internalIdSchema` 字符串。
- Review Focus 对应用例分别落在 Task 4/5/6/7/8/10/11/12/14 的失败测试步骤中。
