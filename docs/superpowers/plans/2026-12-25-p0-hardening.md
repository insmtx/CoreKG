# P0 工程加固实施计划（Namespace 复合约束 / 数据库连接级授权 / Pipeline 外部操作幂等）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 在第一阶段文档冻结的基础上，按已确认决策补齐三项 P0 工程边界：Namespace 复合约束与隔离测试（RLS 暂缓但保持兼容）、数据库连接级授权、Pipeline 外部操作幂等与恢复。

**Architecture:** 不引入新架构层。Namespace 侧只加 forward-only 数据库约束与测试；数据库授权在 `source` 模块内新增显式 Namespace–Connection 关系与运行时复核；外部操作幂等以 `external_operations` 表 + 框架级 `ExternalOperationService` 承载，覆盖高风险外部调用并接入 Pipeline 租约回收。

**Tech Stack:** TypeScript strict、Kysely + raw `sql`、PostgreSQL、Zod、Vitest、Fastify。

**Spec:** `docs/decisions/2026-12-25-namespace-rls-deferral.md`、`docs/decisions/2026-12-25-database-connection-authorization.md`、`docs/decisions/2026-12-25-namespace-resource-sharing.md`。

## Global Constraints

- 迁移 forward-only，一文件一事务：`v3.5_0006__namespace_composite_constraints.sql`、`v3.5_0007__database_connection_authorization.sql`、`v3.5_0008__external_operations.sql`。
- 不改已有迁移，不手改生成文件，不新增依赖。
- 不恢复旧审批流程；不复用历史 `database_connection_grants` 语义。
- 跨 Namespace 资源共享当前不支持；不新增跨 Namespace 读取入口。
- `namespace_id = 0` 哨兵表（jobs/outbox/audit 等）不强行加复合外键。
- 不实施 PostgreSQL RLS；只保证 schema 用 `namespace_id` 列与复合约束兼容后续 RLS。
- 外部操作结果未知不得被 Worker 自动重试；对账后显式收敛。
- TDD：先写失败测试，再实现；测试连真实 DB 用 `TEST_DATABASE_URL` 守卫。
- 最终运行 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 并贴输出。

## File Structure

- `database/migrations/v3.5_0006__namespace_composite_constraints.sql`
- `database/migrations/v3.5_0007__database_connection_authorization.sql`
- `database/migrations/v3.5_0008__external_operations.sql`
- `packages/modules/tenancy/tests/namespace-composite-constraints.test.ts`
- `packages/modules/source/src/{domain/connection.ts,application/connection-ports.ts,application/connection-service.ts,application/database-execution-service.ts,application/database-history-service.ts,application/database-agent-service.ts,infrastructure/postgres-connection.repository.ts,interfaces/database.routes.ts,module.ts,index.ts}`
- `packages/modules/source/tests/{database-schema.test.ts,connection-service.test.ts,database-routes.test.ts,database-history.test.ts,database-agent.test.ts,database-connection-authorization.test.ts}`
- `packages/contracts/src/api/database-connections.ts`
- `packages/modules/query/src/infrastructure/adapters/database-source.ts`
- `packages/framework/src/operations/{types.ts,postgres-external-operation.repository.ts,external-operation-service.ts,index.ts}` + `packages/framework/src/index.ts`
- `packages/framework/src/jobs/job-runtime.ts`
- `packages/modules/pipeline/src/application/orchestrator.ts`、`packages/modules/pipeline/src/application/dispatcher.ts`、`packages/modules/pipeline/src/application/ports.ts`、`packages/modules/pipeline/src/infrastructure/postgres-pipeline.repository.ts`、`backend/workers/ts/src/{main.ts,handlers.ts}`
- `packages/modules/processing/src/application/parse-service.ts`、`packages/modules/passage/src/application/passage-service.ts`
- `packages/framework/tests/{external-operation.test.ts,job-runtime.test.ts}`
- `packages/modules/pipeline/tests/migrations.test.ts`、`packages/modules/pipeline/tests/orchestrator.test.ts`
- 文档同步：`docs/design/V3_0_核心框架与插件化开发规范.md` 或相关设计文档（仅同步已实现行为）

---

## Phase 1：Namespace 复合约束与隔离

### Task 1: 复合唯一键/复合外键 + 缺失 Namespace FK

- [x] 先写 `packages/modules/tenancy/tests/namespace-composite-constraints.test.ts`：跑迁移，断言核心表存在 `UNIQUE (namespace_id, id)` 与复合 FK；插入跨 Namespace 的 `document_versions/passages/chunks/evidences/pipeline_steps/pipeline_artifacts/tags/lexicon_entries` 行被拒绝；`pipeline_runs/steps/tag_groups/tags/lexicon_entries` 的 namespace FK 存在。
- [x] 新建 `v3.5_0006__namespace_composite_constraints.sql`：
  - 补 `pipeline_runs`、`pipeline_steps`、`tag_groups`、`tags`、`lexicon_entries` 的 `fk_*_namespace`。
  - 为 `documents`、`document_versions`、`document_nodes`、`passages`、`chunks`、`evidences`、`sources`、`processing_profiles`、`pipeline_runs`、`pipeline_steps`、`pipeline_artifacts`、`tag_groups`、`tags`、`lexicon_entries` 建 `UNIQUE (namespace_id, id)`。
  - 为文档链、证据链、Pipeline 链、标签/词表父子链建复合 FK（含 `passages/chunks` 的 `run_id` 复合约束；`evidences.passage_id` 采用 PostgreSQL `ON DELETE SET NULL (passage_id)`）。
- [x] 运行该测试通过；跑相关现有迁移测试确认无回归。

### Task 2: Namespace 隔离架构测试

- [x] 新增 `packages/modules/tenancy/tests/namespace-isolation-architecture.test.ts`：
  - 断言上述核心表全部带 `namespace_id NOT NULL` 与复合唯一键（防回归）；
  - 扫描 `packages/modules/*/src/infrastructure` 中针对核心表的 `select/delete/update` 语句，禁止出现无 `namespace_id` 约束的跨 Namespace 直接 ID 查询模式（已授权先查后按 id 维护的既有路径登记 allowlist，不新增）。
- [x] 运行测试通过。

---

## Phase 2：数据库连接级授权

### Task 3: 新授权表与回填迁移

- [x] 先扩展 `packages/modules/source/tests/database-schema.test.ts`：断言新表 `database_connection_authorizations` 字段、唯一键 `(connection_id, namespace_id)`、索引 `(namespace_id, status)`/`(connection_id, status)`，回填生成 owner namespace active 授权，状态仅 `active|disabled|revoked`。
- [x] 新建 `v3.5_0007__database_connection_authorization.sql`：建表 + 回填所有 `status <> 'deleted'` 连接的 owner active 授权；不复用旧表。
- [x] 运行 schema 测试通过。

### Task 4: 授权仓储与领域服务

- [x] 先写失败单测/集成测试 `database-connection-authorization.test.ts`（真实 DB）：
  - 创建连接自动产生 owner active 授权；
  - 授权给第二个 Namespace 后，该 Namespace 可查询/列表/保存查询；
  - 未授权 Namespace 访问返回 `database_connection_not_found`（或明确 403，不泄露存在性）；
  - 禁用/撤销授权后运行时查询、历史、快照、收藏读取均被重新拒绝；
  - 禁用连接后运行时拒绝；
  - `replaceIdentity` 轮换后授权继承到新连接且旧连接授权失效；
  - 授权/撤销/禁用写审计。
- [x] 实现：`connection-ports.ts` 增加授权端口方法；`postgres-connection.repository.ts` 增加授权查询/写入/轮换继承/删除清理；`connection-service.ts` 增加 `grant/revoke/setAuthorizationStatus/listAuthorizations` 与 owner 校验、审计写入、`resolveAuthorizedByPublicId/ById`、`listAuthorized`；运行时方法强制 active 授权。
- [x] 更新 `DatabaseExecutionService`、`DatabaseHistoryService`、`DatabaseAgentService`、`query` 的 `database-source.ts` 改用授权解析；保持 owner 管理路径独立。
- [x] 更新既有 fake repository 测试替身；保证原测试通过。

### Task 5: 授权 API 与契约

- [x] 先写路由测试：授权列表/授予/禁用/撤销端点、owner-only 校验、读写审计、未授权调用方 404/403。
- [x] 更新 `packages/contracts/src/api/database-connections.ts`（授权 DTO 与请求 schema）；`database.routes.ts` 注册端点；`module.ts`/`index.ts` 导出必要类型。
- [x] 运行 source + query 测试通过。

---

## Phase 3：Pipeline 外部操作幂等与恢复

### Task 6: `external_operations` 表与框架服务

- [x] 先写失败测试 `packages/framework/tests/external-operation.test.ts`（真实 DB）：同 key 同 request_hash 成功重放不重复调用；同 key 不同 hash 冲突；running 租约未过期拒绝并发；running 租约过期转 `unknown` 且不执行；`unknown` 阻止自动重试直到显式对账；明确失败可重试或按状态收敛；并发唯一约束。
- [x] 新建 `v3.5_0008__external_operations.sql`：表 `external_operations`（`public_id`、`org_id`、`namespace_id`、`operation_type`、`operation_key`、`request_hash`、`status`、`result_reference jsonb`、`error`、`attempts`、`lease_expires_at`、时间戳），唯一 `(org_id, operation_key)`，索引 `(namespace_id, status)`、`(status, lease_expires_at)`。
- [x] 实现 `packages/framework/src/operations/`：类型、Postgres 仓储、`ExternalOperationService`（`execute`/`claim`/`complete`/`fail`/`reconcile`/`listUnknown`），定义 `ExternalOperationUnknownError`（非自动重试标记）；框架 `index.ts` 导出。
- [x] 运行框架测试通过。

### Task 7: 接入高风险外部调用与 Worker 恢复

- [x] 先写测试：
  - `JobRuntime` 遇到 `ExternalOperationUnknownError` 调用 `queue.fail`（或转入 dead_letter/unknown 状态），不调用 `queue.retry`；
  - `PipelineOrchestrator.recoverExpiredAttempts` 存在 unknown 外部操作时阻止自动重跑；`retryStep` 在 unknown 未对账时返回 409；
  - `ParseService` IR/asset 对象存储写入走外部操作幂等键（run+step+attempt 不变的逻辑 key）；`complete` 重放不重复产生副作用；
  - `PassageService` embedding 调用按版本/批次/内容哈希生成 key，调用走 `ExternalOperationService`，未知结果不并入 failed/自动重试。
- [x] 实现：
  - `ParseService` 析构增加可选 `externalOperations`（默认由 `db` 构造），接入 `writeIr` 与 `storeAsset`，并把未知结果错误传入 `fail` 时阻止 job retry；
  - `PassageService` 接入 `ExternalOperationService` 的 embedding 调用（通过端口注入，默认基于 db）；
  - `PipelineOrchestrator` 在 `retryStep` / `recoverExpiredAttempts` 前检查该 run 的 unknown 外部操作并拒绝自动重试（给出 `external_operation_unresolved` 409）；
  - `backend/workers/ts/src/main.ts` 定时调用 `orchestrator.recoverExpiredAttempts`（由 `createWorkerComponents` 暴露 orchestrator），间隔可配置并有防重入。
  - `backend/workers/ts/src/handlers.ts` 注入外部操作服务到 parse/passage 服务。
- [x] 运行 framework / processing / passage / pipeline / worker 测试通过。

### Task 8: 文档同步与总验证

- [x] 同步设计/ADR 中“已实现”状态与迁移编号。
- [x] 用本地 PG `127.0.0.1:5434` 设置 `TEST_DATABASE_URL` 运行受影响包测试。
- [x] 运行 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`，贴实际输出。
- [x] 仅暂存本轮改动并提交（不触碰工作区已有无关删除/修改）。
