# 实时联邦查询 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付统一查询源注册、单源路由与多源独立执行汇总、执行记录审计、结果显式保存为受治理资产，以及内部知识/记忆、关系库/OLAP、对象文件、SaaS/API 与插件查询源适配。

**Architecture:** 新增 `@corekg/query` 模块与迁移 `v3.4_0004__create_query_federation.sql`。`QuerySourceRegistry` 解析各源适配器，`QueryExecutionService` 对单源或显式多源受控并行执行（不做跨源 JOIN），只写 `query_runs` 摘要与哈希；显式保存时把结果表格快照写入 `storage_files`、`query_saved_results`，并通过 `CatalogServicePort` 登记资产与血缘。适配器复用阶段 1/2/3 的公开 Port 与既有 `source` 数据库执行内核。

**Tech Stack:** TypeScript strict、Fastify、Kysely/PostgreSQL、Zod contracts、`@corekg/source`/`@corekg/storage`/`@corekg/memory`/`@corekg/plugin` 公开边界、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-20-storage-layer-design.md`

## Global Constraints

- 查询只允许 `mode='single'`（恰好 1 个 target）或 `mode='aggregate'`（多个 targets 各自独立执行并汇总），**不做跨源 JOIN**。
- 执行前统一做 Namespace ACL + `SensitivityGate` + 源状态/插件门控；数据库连接沿用现有连接状态与授权规则。
- 执行记录不得保存 SQL、查询参数原文、结果集；只保存摘要（≤2048 字符）、SHA-256、源 ids、计数、字节数、耗时、错误码与可空 `agent_id`。
- 单源限额固定默认：超时 15000ms（最大 60000ms）、行数 1000、字节 5MiB；聚合最多 8 个 targets、并发 4；失败源单独返回错误不拖垮其他源。
- 结果默认不落库；`save` 必须校验 `write` 权限、结果形状/大小上限，并单事务写 `storage_files` + `query_saved_results` + 目录资产与血缘。
- 外部源凭据只存 `SOURCE_*` 引用（`configSecretError`/`isAllowedSourceRef`），endpoint 复用 `assertPublicHttpUrl`；响应不返回 SQL/内部 id/`storage_uri`。
- 模块只依赖其他包公开 `index.ts`；迁移只增不改。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- **结果/参数泄露到执行记录**：`query_runs` 与审计/事件不得含 SQL、参数原文或结果行，只含摘要与哈希；对应测试放 Task 3/Task 5。
- **多源部分失败与限额**：慢源超时、超大行/字节、源抛错时 `aggregate` 仍返回其他源结果且失败源有稳定错误码；单源 `single` 拒绝多 target；对应测试放 Task 3。
- **越权查询源与结果保存**：无 Namespace `read` 不能列/跑源；无 `write` 或 `confidential` 无 write 不能保存；无法用无权限源/Namespace 跨租户执行；对应测试放 Task 5。
- **保存结果与血缘一致性**：保存失败必须事务回滚且不留下孤儿对象/存储行；成功保存后目录资产与 lineage 指向 `queried_from`/`saved_from`；对应测试放 Task 4。
- **外部源 SSRF/凭据与插件隔离**：SaaS endpoint 非公网/重定向到私网/缺 `SOURCE_*` 拒绝；插件查询源只能调用当前 Namespace 已启用插件；对应测试放 Task 7/Task 8。

## File Structure

- 迁移/契约：`database/migrations/v3.4_0004__create_query_federation.sql`、`packages/contracts/src/api/query.ts`、`packages/contracts/src/index.ts`、`packages/contracts/tests/query.test.ts`。
- 查询模块：`packages/modules/query/{package.json,tsconfig.json,tsconfig.build.json}`、`src/{domain/query.ts,application/{query-source-service,query-execution-service,query-result-service,query-source-registry,ports}.ts,infrastructure/{postgres-query.repository,adapters/*}.ts,interfaces/query.routes.ts,module.ts,index.ts}`。
- 装配/文档：`backend/corekg/src/modules.ts`、`docs/design/V3_0_模块索引.md`、根 `AGENTS.md`。

---

### Task 1: 查询迁移、契约与域规则

**Files:**
- Create: `database/migrations/v3.4_0004__create_query_federation.sql`
- Create: `packages/contracts/src/api/query.ts`、`packages/contracts/tests/query.test.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `packages/modules/query/{package.json,tsconfig.json,tsconfig.build.json}`、`src/domain/query.ts`、`src/index.ts`
- Modify: `docs/design/V3_0_模块索引.md`、根 `AGENTS.md`

**Interfaces:**
- 迁移严格按设计 §6.4 建 `query_sources`、`query_runs`、`query_saved_results`（含 CHECK、唯一活跃源索引、`(namespace_id,status)`、`(namespace_id, created_at DESC)`）。`query_runs` 不建任何 SQL/参数/结果列。
- 契约（snake_case Zod）：
  - `querySourceRegisterSchema { source_kind, owner_module, owner_key, display_name, capabilities? }`（`source_kind` 枚举 7 种）。
  - `queryRunSchema { mode: "single"|"aggregate", agent_id?, targets: [{ source_id, query?, params?, input? }].min(1).max(8) }`，`single` 时 targets 长度必须为 1。
  - `queryRunResponseSchema { run_id, status, items: [{ source_id, status: "succeeded"|"failed", columns?, rows?, row_count?, bytes_returned?, truncated?, elapsed_ms?, error_code? }], elapsed_ms }`。
  - `querySaveSchema { title: 1..255, columns: string[].max(128), rows: string|null[][].max(1000) }`，行总字节 ≤ 5MiB。
  - `queryRunListResponseSchema`（分页，只含摘要字段）。
- `query/domain/query.ts` 导出：
  - `QUERY_SOURCE_KINDS = ["internal_knowledge","internal_memory","database_connection","object_files","olap","saas_api","plugin"] as const`、`QuerySourceKind`
  - `QUERY_DEFAULT_TIMEOUT_MS = 15_000`、`QUERY_MAX_TIMEOUT_MS = 60_000`、`QUERY_MAX_ROWS = 1_000`、`QUERY_MAX_BYTES = 5 * 1024 * 1024`、`QUERY_MAX_TARGETS = 8`、`QUERY_MAX_CONCURRENCY = 4`、`QUERY_REQUEST_SUMMARY_MAX = 2048`
  - `QuerySourcePort` 按设计 §11.1：`kind`、`describe({orgId, namespaceId, sourcePublicId})`、`execute(input: QueryExecutionInput): Promise<QueryExecutionResult>`；`QueryExecutionInput { orgId; namespaceId; sourcePublicId; principal; agentId?; query?; params?; input?; signal?: AbortSignal; limits: { maxRows; maxBytes; timeoutMs } }`；`QueryExecutionResult { columns: string[]; rows: Array<Array<string | null>>; rowCount: number; bytesReturned: number; truncated: boolean; elapsedMs: number }`。

- [ ] **Step 1: Write failing tests**：contracts 接受 single 单 target、拒绝 single 多 target/aggregate 0 或 >8 targets/超限 rows/字节；domain 常量断言；`canonicalRequestHash` helper 测试相同请求稳定哈希、参数顺序无关。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/query exec vitest run tests/domain.test.ts && pnpm --filter @corekg/contracts exec vitest run tests/query.test.ts`；预期包/导出缺失。
- [ ] **Step 3: Implement** 迁移、contracts、包骨架、域类型与请求哈希/摘要截断 helper；更新包清单文档。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add database/migrations/v3.4_0004__create_query_federation.sql packages/contracts/src/api/query.ts packages/contracts/tests/query.test.ts packages/contracts/src/index.ts packages/modules/query docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "feat(query): add federated query schema and contracts"`

### Task 2: 查询源注册表与 Registry

**Files:**
- Create: `packages/modules/query/src/application/{ports.ts,query-source-service.ts,query-source-registry.ts}`、`src/infrastructure/postgres-query.repository.ts`
- Modify: `packages/modules/query/src/index.ts`
- Test: `packages/modules/query/tests/query-source-service.test.ts`

**Interfaces:**
- `QuerySourceService`：
  - `register(input: { orgId; namespaceId; actorId; sourceKind; ownerModule; ownerKey; displayName; capabilities? }): Promise<QuerySource>`：校验 `capabilities` 中凭据键（`configSecretError` 禁止明文 password/token/secret），同活跃唯一键幂等更新；写审计 `query.source.registered`。
  - `list(orgId, namespaceId): Promise<QuerySource[]>`；`archive({orgId; namespaceId; publicId; actorId})`。
  - `ensureInternalSources(orgId, namespaceId, actorId?): Promise<void>`：为 `internal_knowledge`/`internal_memory` 幂等创建 owner_module `retrieval`/`memory`、owner_key `builtin` 的内置源（无需用户写权限）。
  - `getForExecution(orgId, namespaceId, sourcePublicId): Promise<QuerySource>`：不存在/归档/禁用抛 404/409，强制 namespace 归属。
- `QuerySourceRegistry.register(port: QuerySourcePort)`、`resolve(kind: QuerySourceKind): QuerySourcePort`（无适配器抛 `503 query_source_unavailable`）；`QuerySourceRegistry` 在 module 中按 kind 注册适配器。
- `QuerySource { id; publicId; orgId; namespaceId; sourceKind; ownerModule; ownerKey; displayName; capabilities; status; ... }`。

- [ ] **Step 1: Write failing tests**（PG skipIf）：登记/重复登记幂等/列表只返回当前 Namespace/归档后不可执行；`capabilities` 含明文 `password/token/secret` 拒绝、含 `secret_ref: "SOURCE_X"` 接受；`ensureInternalSources` 幂等；Repository 查询条件含 namespace；审计落库。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/query exec vitest run tests/query-source-service.test.ts`。
- [ ] **Step 3: Implement** repository、service、registry 与类型导出。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/query && git commit -m "feat(query): add query source registry and service"`

### Task 3: 单源/多源执行与执行记录

**Files:**
- Create: `packages/modules/query/src/application/query-execution-service.ts`
- Modify: `packages/modules/query/src/{application/ports.ts,index.ts}`
- Test: `packages/modules/query/tests/query-execution-service.test.ts`

**Interfaces:**
- `QueryExecutionServiceDeps { db: Db; repository: QueryRepository; sources: QuerySourceService; registry: QuerySourceRegistry; now?: () => Date }`。
- `QueryPrincipal { kind: "user"|"api_key"; userId; orgId; apiKeyId?; sysRole? }`；`execute(actor: QueryActor, input: { mode: "single"|"aggregate"; agentId?: number; targets: QueryTarget[] }): Promise<QueryRunResult>`；`QueryActor` 含 `orgId/namespaceId/principal`。
- 行为：
  - `mode='single'` 校验恰一个 target，否则 400；`aggregate` 最多 8 targets，按 `QUERY_MAX_CONCURRENCY=4` 有界并行；每源独立 try/catch，超时用 AbortController/定时器（默认 15000ms，可由源 capabilities 下调但不超 60000ms）并返回 `error_code="query_timeout"`；结果按 `maxRows/maxBytes` 截断并设置 `truncated`；单源失败不抛给聚合，但全部失败仍返回聚合响应（每个 item failed）并在 run 记录 `status='failed'`。
  - 执行前校验 `source.namespaceId === actor.namespaceId`、源 active、适配器存在；记录 `query_runs`：`principal_kind`/`principal_id`/`agent_id`/`run_kind`/`source_ids`/`request_summary`（只列源 public_id 与 target 键摘要，不写 SQL/参数原文）/`request_sha256`/status/row_count/bytes_returned/elapsed_ms/truncated/error_code；写审计 `query.run.executed` 与 outbox（只元数据）。
  - 单源结果与聚合结果均不落库，不返回 SQL/params。

- [ ] **Step 1: Write failing tests**（PG skipIf，fake source ports）：single 单源成功；single 多 target 400；aggregate 两源一个抛错一个成功，返回各自状态、run `status='failed'`/汇总计数正确；慢源超时返回 `query_timeout`；超行数/字节截断并 `truncated=true`；并行不超 concurrency（fake 记录最大并发 ≤4）；查询参数含敏感 SQL 时 `query_runs` 无 SQL/结果原文且 `request_summary` 长度 ≤2048；`query_runs.agent_id` 记录传入值；principal 为 api_key 时 principal_id=apiKeyId。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/query exec vitest run tests/query-execution-service.test.ts`。
- [ ] **Step 3: Implement** 执行服务、并发/限额/超时工具、运行记录仓储写入与审计/outbox。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/query && git commit -m "feat(query): execute single and aggregate query sources"`

### Task 4: 结果显式保存为治理资产

**Files:**
- Create: `packages/modules/query/src/application/query-result-service.ts`
- Modify: `packages/modules/query/src/{application/ports.ts,index.ts}`
- Test: `packages/modules/query/tests/query-result-service.test.ts`

**Interfaces:**
- `QueryResultServiceDeps { db: Db; repository: QueryRepository; files: FileServicePort; catalog?: CatalogServicePort; outbox?: OutboxWriter; now?: () => Date }`。
- `FileServicePort`（由 `@corekg/storage` `FileService` 满足的结构接口）：`putTableSnapshot(input: { orgId; namespaceId; ownerKey: "query"; purpose: "saved_result"; filename; columns: string[]; rows: Array<Array<string | null>>; sensitivity?; createdBy: number }): Promise<{ fileId: number; filePublicId: string }>`；本任务在 storage `FileService` 增加该薄方法：序列化 UTF-8 JSON `{columns, rows}` 后调用 `putFile({ownerKind:"platform", mediaKind:"table", ...})`，返回内部 `fileId` 与 `publicId`。
- `save(actor, input: { runPublicId: string; title: string; columns: string[]; rows: Array<Array<string | null>>; sensitivity?: SensitivityLevel }): Promise<{ savedResult: QuerySavedResult; assetPublicId?: string }>`：
  - 校验 run 存在且属于 `actor.orgId/namespaceId`、run 状态成功或失败均可但需至少有成功源（若 body 为空拒绝）；行/列/字节限额同契约；标题 trim。
  - 敏感级别继承：请求 `sensitivity` 与 run 来源最高级（run 记录无法存敏感级别，按权限校验调用者可保存的最高级别；默认 `internal`；若请求 `restricted` 需 `sys_admin`）。
  - 单事务写 `query_saved_results(public_id, org_id, namespace_id, run_id, file_id...)` + 审计 `query.result.saved` + outbox `query.result.saved`；对象写入先于 DB 事务，DB 失败删除对象补偿。
  - 若注入 `CatalogServicePort`：登记 `asset_type='saved_query_result'`、`retention_class='saved_query_result'`、`owner_module="query"`、`owner_key=savedResult.publicId`；并记录 lineage `saved_from`（run 关联源对应 query_source 资产，如果存在）与 `queried_from`（源资产，若 catalog 能按其 `ownerKey` 查到）——通过 `CatalogServicePort` 查询/登记；无 catalog 时 skip 不报错但审计标记。
- 保存后的 `saved_query_results` 关联 `storage_files`，读取通过 storage 下载接口按权限校验。

- [ ] **Step 1: Write failing tests**（PG skipIf + fake file/catalog）：成功保存写入 `query_saved_results` 与 storage file、catalog asset `saved_query_result` 和 lineage 边；跨 Namespace run 404；`confidential` 无 write 保存 403；非法行列/超字节 400/413；DB 写失败时已写对象被删（fake 抛错）；响应不含 `storage_uri`。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/query exec vitest run tests/query-result-service.test.ts`。
- [ ] **Step 3: Implement** storage `FileService.putTableSnapshot`、`QueryResultService`、表格快照序列化与补偿删除、事务入库、catalog 联动（缺省可选）。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/query packages/modules/storage && git commit -m "feat(query): save query results as governed assets"`

### Task 5: 查询契约路由与后端装配

**Files:**
- Create: `packages/modules/query/src/interfaces/query.routes.ts`、`src/module.ts`
- Modify: `packages/modules/query/src/index.ts`, `backend/corekg/src/modules.ts`
- Test: `packages/modules/query/tests/query-routes.test.ts`

**Interfaces:**
- 路由（统一认证 → 解析 `:ns` → 按动作校验 Namespace ACL + `SensitivityGate`；读需 `read`，源登记/保存需 `write`）：
  - `GET /v3/namespaces/:ns/query/sources`（先 `ensureInternalSources`，按权限/状态过滤，响应不含内部 id）。
  - `POST /v3/namespaces/:ns/query/sources`（登记内部/外部源，需 `write`，`capabilities` 凭据校验）。
  - `POST /v3/namespaces/:ns/query/run`：解析 `agent_id`（若传则经 `AgentDirectory` 校验 active），调用执行服务；返回结果与 `run_id`。
  - `POST /v3/namespaces/:ns/query/runs/:id/save`：需 `write`，调用 `QueryResultService.save`。
  - `GET /v3/namespaces/:ns/query/runs`：按权限过滤分页，只返回摘要字段。
- `createQueryModule(deps: { authenticator; spaces; authorizer; sensitivity; agentDirectory; storage; catalog?; retrieval?; memory?; source?; plugin?; ...适配器注入 })` 注册各 `QuerySourcePort` 到 registry；`backend/corekg/src/modules.ts` 在 memory 与 plugin 模块后装配并注入 holder 中的 `RetrievalService`、`MemoryRecallPort`、`PluginServiceDirectory`/`Invoker`、`FileService`、`CatalogServicePort`。

- [ ] **Step 1: Write failing tests**：路由测试（PG skipIf + fake auth/adapters）GET sources 返回内置源且按 Namespace 过滤；POST sources 普通用户无 write 403；POST run single/aggregate 返回结构正确、响应无 SQL/内部 id；agent_id 归档 Agent 400/404；save 需 write 且 `confidential` 校验；GET runs 分页；响应不泄露 `storage_uri`。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/query exec vitest run tests/query-routes.test.ts`。
- [ ] **Step 3: Implement** 路由、DTO、module 装配与 backend 注册（适配器可在 Task 6-8 逐步接入，先注册 fake/内置）。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/query backend/corekg/src/modules.ts && git commit -m "feat(query): add query API routes and backend wiring"`

### Task 6: 内部知识/记忆适配器

**Files:**
- Create: `packages/modules/query/src/infrastructure/adapters/internal-knowledge-source.ts`、`internal-memory-source.ts`
- Modify: `packages/modules/query/src/module.ts`、`package.json`（依赖 `@corekg/retrieval`、`@corekg/memory` 公开包）
- Test: `packages/modules/query/tests/internal-sources.test.ts`

**Interfaces:**
- `InternalKnowledgeSource implements QuerySourcePort`：`kind="internal_knowledge"`；`execute` 调注入的 `RetrievalPort { query(input: { orgId; namespaceIds; query; aclSubject; topK; includeEvidence }) }`（结构接口匹配 `RetrievalService.query`），把 items 转成 `{columns:["passage_id","document_id","content","score"], rows}`，`query` 为空 400；路径/权限由 retrieval 内 ACL 完成；结果按 limits 截断。
- `InternalMemorySource implements QuerySourcePort`：`kind="internal_memory"`；调 `MemoryRecallPort { recall(actor, input) }`（阶段 2 公开接口），`params.scopes`/`top_k` 可选；`aclSubject` 用当前 principal；结果列 `["memory_id","scope","type","content","confidence"]`；按 limits 截断。
- 两个适配器 `describe` 返回名称、能力与上限；不得暴露内部 numeric id（或按 retrieval/memory 公开 id 字段映射）。

- [ ] **Step 1: Write failing tests**：用 fake RetrievalPort/MemoryRecallPort 验证列与行映射、空查询 400、结果截断与字节限额；真实适配器测试用 fake service 验证调用参数包含正确 namespace/ACL subject；source 不存在/归档返回错误码。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/query exec vitest run tests/internal-sources.test.ts`。
- [ ] **Step 3: Implement** 两个适配器与 module 注册；backend 注入 retrieval `RetrievalService` 与 memory `MemoryRecallService` 实例（通过 holder）。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/query backend/corekg/src/modules.ts && git commit -m "feat(query): add internal knowledge and memory adapters"`

### Task 7: 数据库/OLAP 与对象文件适配器

**Files:**
- Create: `packages/modules/query/src/infrastructure/adapters/database-source.ts`、`object-files-source.ts`
- Modify: `packages/modules/query/src/module.ts`、`package.json`（依赖 `@corekg/source`、`@corekg/storage`）
- Test: `packages/modules/query/tests/database-and-files-sources.test.ts`

**Interfaces:**
- `DatabaseSource implements QuerySourcePort`（`kind` 为 `database_connection` 或 `olap`）：注入 `connections: Pick<DatabaseConnectionService,"getByPublicId">`、`connector`（`queryReadonly`/`validateReadonlyQuery`）、`grants?`；`capabilities.capabilities.connection_id` 为连接 public_id；执行前校验连接 active，若 principal 为 api_key 调用 grants `effectiveLevelForConnection` 要求至少 `read`，用户按 Namespace ACL（已由路由执行）；SQL 从 `input.query` 或 `input.input.sql` 取，参数化数组校验；调用 `connector.queryReadonly(databaseConnectorConfig(connection), sql, params)`；异常映射稳定错误码（不回传 DSN/驱动原文）；按 limits 截断。
- `ObjectFilesSource implements QuerySourcePort`：注入 `FileServicePort`（list/open 或 metadata list）+ `SensitivityGate`；`input.params` 支持 `filename?、media_kind?、sensitivity?、limit?、offset?`；只查询当前 Namespace 且调用者可读的 `storage_files`（`readScope` 下推，`sensitivityLevels` 与 `restrictedAllowIds`），不默认生成下载 URL、不搬字节；返回列 `["file_id","filename","mime_type","media_kind","size_bytes","sensitivity","created_at"]`；`FILE_DOWNLOAD` 不在查询动作中。
- 注册两个适配器；`query_sources` 中 database/olap 源可经 POST sources 登记，`capabilities` 校验 `connection_id`/`secret_ref`。

- [ ] **Step 1: Write failing tests**：fake connector 验证 SQL/参数传递与结果映射、api_key 无 grant 拒绝、连接 disabled 拒绝、驱动抛错错误码稳定且不含 DSN；object_files 只返回 readScope 允许敏感级别、过滤 filename/media_kind、分页、跨 Namespace 不泄露、响应无 storage_uri；两类适配器都按 limits 截断。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/query exec vitest run tests/database-and-files-sources.test.ts`。
- [ ] **Step 3: Implement** 适配器、源登记能力校验与 module 注册；backend 注入 `createSourceConnectors`/`DatabaseConnectionService`/grants/storage 服务。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/query backend/corekg/src/modules.ts && git commit -m "feat(query): add database olap and object file adapters"`

### Task 8: SaaS/API 与插件适配器

**Files:**
- Create: `packages/modules/query/src/infrastructure/adapters/saas-api-source.ts`、`plugin-source.ts`
- Modify: `packages/modules/query/src/module.ts`、`package.json`（依赖 `@corekg/plugin`）
- Test: `packages/modules/query/tests/saas-and-plugin-sources.test.ts`

**Interfaces:**
- `SaasApiSource implements QuerySourcePort`：`capabilities` 读取 `endpoint`、`method`（GET/POST）、`secret_ref`（必须 `^SOURCE_[A-Z0-9_]+$`）、`params_schema?`、`response_mapping?`、`pagination?`、`timeout_ms?`；`endpoint` 用 `assertPublicHttpUrl`，请求 `redirect:"manual"`，超时/响应字节 ≤5MiB；`secret_ref` 从 env 读取，缺失 500 `query_source_secret_missing`（不泄露值）；把 JSON 响应（对象数组或 `items`/`rows` 路径）映射为 `columns/rows`；非 2xx/非法 JSON 抛稳定错误码；按 limits 截断。测试用本地 HTTP server（`127.0.0.1`）需测试注入允许私网选项或 fake fetch；生产默认拒绝私网。
- `PluginSource implements QuerySourcePort`：`kind="plugin"`；注入 `PluginServiceDirectory` 与 `PluginServiceInvoker`；执行时 `source.ownerKey` 是插件 key，校验 `directory.findActive({orgId, namespaceId, pluginKey})` 存在且 capability 匹配；调 `invoker.invoke({orgId, namespaceId, pluginKey, path: capability.path ?? "/query", body: { query, params, input }, timeoutMs, maxBytes})`；只接受 JSON 对象/数组映射为 columns/rows；超时/过大错误码透传；不把内部 token 返回。
- `backend/corekg` 注入 `createPluginServiceDirectory(db)` 与 `createPluginServiceInvoker({db, callbackSecret: process.env.PLUGIN_CALLBACK_SECRET ?? ""})`。

- [ ] **Step 1: Write failing tests**：SaaS 适配器 fake fetch 验证 endpoint/method/secret header/响应映射、缺 secret 500、非公网/重定向拒绝、非 JSON/非 2xx 稳定错误、超限截断；Plugin 适配器 fake directory/invoker 验证未激活/插件禁用拒绝、调用参数正确、响应映射、错误透传、审计不含 body；两类均不泄露凭据/SQL。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/query exec vitest run tests/saas-and-plugin-sources.test.ts`。
- [ ] **Step 3: Implement** 两个适配器、module 装配与 backend 注入；部署环境示例确认 `SOURCE_*`/`PLUGIN_CALLBACK_SECRET` 使用方式。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/query backend/corekg/src/modules.ts deployment/env && git commit -m "feat(query): add saas api and plugin query adapters"`

### Task 9: 文档收口与全量检查

**Files:**
- Modify: `docs/design/V3_0_模块索引.md`、根 `AGENTS.md`（补充 query 包、迁移 `v3.4_0004`、外部查询源与限额说明）
- Test: 复用前序测试。

- [ ] **Step 1: Update docs**（不覆盖用户未提交改动）。
- [ ] **Step 2: Run full checks:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build`；预期全部 PASS（DB/外部环境用例按 skip 守卫）。
- [ ] **Step 3: Commit:** `git add docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "docs(query): document federated query module"`

## Self-Review

- 覆盖设计 §6.4 表、§11 查询源契约/适配范围/API/执行记录/结果保存、§14 验收标准中的单源/多源、无跨源 JOIN、结果不落库与保存资产、目录血缘联动。
- 类型一致性：`QuerySourcePort`、`QueryExecutionInput/Result`、`QuerySourceRegistry`、`PluginServiceDirectory`/`Invoker`、`FileServicePort` 在任务间签名一致；阶段 1–3 未实现的薄接口（如 `FileService.putFile` 已存在）已在本计划依赖处标注。
