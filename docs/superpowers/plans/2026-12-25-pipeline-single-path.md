# 处理链单一化与插件契约执行引擎实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 pipeline 变成唯一入库链路，并把阶段输入输出升级为类型化 Artifact 契约 + run 隔离/幂等/原子发布的可信执行底座（先落地 A/B/C 三个 P0 阶段）。

**Architecture:** 删除 `PIPELINE_ENABLED`、旧 `document.parsed → passage-index` 消费与旧 reparse 入口；`PluginManifest.inputs/outputs` 升级为 `ArtifactContract[]`，profile 增加 `purpose` 做业务终态校验；run 保存 `plan_snapshot`，启动用 `(document_version_id, idempotency_key)` 幂等、版本行锁 + `pipeline_generation`/`fence_token` 串行化；passages/chunks 增加 `run_id` 与 `staged` 状态，publish 阶段原子激活并校验 fencing；步骤增加 attempts/租约与同 run 重试。

**Tech Stack:** TypeScript strict、Fastify、Kysely + raw `sql`、Postgres（Next migration 为 `v3.5_0003`）、Zod、Vitest、React（前端调试页）。

**Spec:** `docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`

## Global Constraints

- TypeScript strict 全套，禁止 `any` 或忽略类型错误。
- 模块公开边界是各包 `src/index.ts`；禁止跨包深层导入；`backend/*` 只做装配。
- 迁移 forward-only：新增 `database/migrations/v3.5_0003__pipeline_contract_and_runs.sql`、`v3.5_0004__staged_pipeline_passages.sql`，不改已有迁移。
- 删除 `PIPELINE_ENABLED` 与旧入库分支，不做兼容/灰度。
- 只移除处理链相关 `NamespacePluginGate`（`processing.workflow`、阶段插件、`parser.*`、`chunker.*`）；`document`/`source`/检索等既有门控保持不变。
- 不新增 `source` 阶段 kind；可编排阶段为 `parser | transform | index | publisher`。
- 测试连真实 DB 用 `TEST_DATABASE_URL` 守卫，缺环境 skip。
- 每个任务结束运行该包测试并 commit；最终跑 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- 同版本并发 `initial`/`reparse`：只能产生预期数量的 run，旧 run 的 index 只写 staged、publish 必须被 `run_superseded` 原子拒绝。
- staged passages 可见性：检索/列表/提取/ES 投影都只能看到 `active` passages，旧 run 索引完成不改变当前结果。
- Artifact 契约违规：Handler 输出缺失 required、类型/版本不符、未声明 key 时步骤必须失败，不得标记成功。
- Profile 校验：重复输出 key、缺 required 输入、purpose 终态不满足、`stage !== true` 均被拒绝，且不依赖阶段顺序硬编码。
- 重复投递/worker 崩溃：同 attempt 重放只生效一次，stale attempt 的完成事件被忽略，过期租约可回收。

---

## File Structure（主要受影响文件）

- `database/migrations/v3.5_0003__pipeline_contract_and_runs.sql`、`v3.5_0004__staged_pipeline_passages.sql`
- `packages/framework/src/plugins/types.ts`、`validate.ts`、`index.ts`
- `packages/contracts/src/artifacts.ts`、`api/plugins.ts`、`api/workflows.ts`、`index.ts`
- `packages/modules/pipeline/src/{domain/profile.ts,domain/run.ts,application/orchestrator.ts,application/dispatcher.ts,application/ports.ts,application/profile-service.ts,application/run-service.ts,infrastructure/postgres-pipeline.repository.ts,infrastructure/postgres-document-version.port.ts,interfaces/profile.routes.ts,interfaces/run.routes.ts,module.ts,runtime.ts,index.ts}`
- 删除：`packages/modules/pipeline/src/plugins/processing-workflow-plugin.ts`、`packages/modules/processing/src/plugins/media-plugins.ts`
- `packages/modules/processing/src/{domain/parser-plugins.ts,plugins/parser-router-plugin.ts,application/parse-service.ts,application/ports.ts,infrastructure/postgres-processing.repository.ts,interfaces/parse.routes.ts,module.ts,index.ts}`
- `packages/modules/passage/src/{plugins/index-plugin.ts,plugins/publish-plugin.ts,plugins/excel-publish-plugin.ts,application/chunker-strategy.ts,application/passage-service.ts,application/consumers.ts,application/ports.ts,infrastructure/postgres-passage.repository.ts,module.ts,index.ts}`
- `packages/modules/document/src/{application/document-service.ts,application/ports.ts,infrastructure/postgres-document.repository.ts,document-ingest.ts,module.ts}`
- `backend/corekg/src/modules.ts`、`backend/corekg/src/api/routes.ts`、`backend/workers/ts/src/handlers.ts`
- `frontend/web/src/v3/pages/namespace/WorkflowsPage.tsx`、`frontend/web/src/v3/shell/navigation.ts`、`frontend/web/src/v3/plugins/catalog.ts`
- `tests/integration/compose.yaml`、冲突文档（见 Task 11）

---

## Phase A：架构收敛

### Task 1: 新增两份 forward-only 迁移

**Files:**
- Create: `database/migrations/v3.5_0003__pipeline_contract_and_runs.sql`
- Create: `database/migrations/v3.5_0004__staged_pipeline_passages.sql`
- Modify: `packages/modules/pipeline/tests/migrations.test.ts`
- Test: `packages/modules/pipeline/tests/migrations.test.ts`

**Interfaces:**
- Produces 表/列（后续任务依赖）：`processing_profiles.purpose`；`pipeline_runs.{origin,idempotency_key,fence_token,plan_snapshot}`；唯一 `(document_version_id, idempotency_key)`；`document_versions.{pipeline_generation,published_run_id}`；`pipeline_artifacts`；`pipeline_step_attempts`；`pipeline_steps.{attempt_count,lease_expires_at}`；`passages/chunks.run_id`；`passages.status` 允许 `staged`；唯一索引 `uk_passages_section` 重建为 `(document_version_id, run_id, chunker_version, section_no) NULLS NOT DISTINCT`。

- [ ] **Step 1: 写失败测试**

在 `migrations.test.ts` 增加断言：迁移后上述列/表存在；`uk_pipeline_runs_version` 不存在；同一 `(document_version_id, idempotency_key)` 插入两条失败、相同版本不同 key 可插入两条；`passages.status='staged'` 可插入。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/pipeline test -- migrations`
Expected: FAIL（colum/table 不存在）。无 `TEST_DATABASE_URL` 时 skip，可用本地 PG 验证。

- [ ] **Step 3: 编写迁移 SQL**

`v3.5_0003`：
- `ALTER TABLE processing_profiles ADD COLUMN purpose varchar(16) NOT NULL DEFAULT 'document_ingestion' CHECK (purpose IN ('document_ingestion','document_parsing','custom'));`
- `DROP INDEX IF EXISTS uk_pipeline_runs_version;`
- `ALTER TABLE pipeline_runs ADD COLUMN origin varchar(16) NOT NULL DEFAULT 'initial' CHECK (origin IN ('initial','reparse')), ADD COLUMN idempotency_key varchar(128) NOT NULL DEFAULT '', ADD COLUMN fence_token bigint NOT NULL DEFAULT 0, ADD COLUMN plan_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;`
- `UPDATE pipeline_runs SET idempotency_key = 'legacy:' || id;` 后再 `CREATE UNIQUE INDEX uk_pipeline_runs_idempotency ON pipeline_runs(document_version_id, idempotency_key);` 与 `CREATE INDEX idx_pipeline_runs_version_order ON pipeline_runs(document_version_id, started_at DESC);`
- `ALTER TABLE document_versions ADD COLUMN pipeline_generation bigint NOT NULL DEFAULT 0, ADD COLUMN published_run_id bigint;`
- `CREATE TABLE pipeline_artifacts (... unique (run_id, key));`（字段按设计 §11，含 public_id/org_id/namespace_id/run_id/step_id/key/type/schema_version/cardinality/value/created_at）
- `CREATE TABLE pipeline_step_attempts (... unique (step_id, attempt_no));`
- `ALTER TABLE pipeline_steps ADD COLUMN attempt_count int NOT NULL DEFAULT 0, ADD COLUMN lease_expires_at timestamptz;`

`v3.5_0004`：
- `ALTER TABLE passages ADD COLUMN run_id bigint REFERENCES pipeline_runs(id) ON DELETE RESTRICT;`
- `ALTER TABLE chunks ADD COLUMN run_id bigint REFERENCES pipeline_runs(id) ON DELETE RESTRICT;`
- 更新 `ck_passages_status` 为 `IN ('active','staged','invalid')`；
- `DROP INDEX uk_passages_section; CREATE UNIQUE INDEX uk_passages_section ON passages(document_version_id, run_id, chunker_version, section_no) NULLS NOT DISTINCT;`
- `CREATE INDEX idx_passages_run ON passages(run_id); CREATE INDEX idx_chunks_run ON chunks(run_id);`

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @corekg/pipeline test -- migrations`
Expected: PASS（无 DB 时 skip）。

- [ ] **Step 5: Commit**

`git add database/migrations/v3.5_0003__pipeline_contract_and_runs.sql database/migrations/v3.5_0004__staged_pipeline_passages.sql packages/modules/pipeline/tests/migrations.test.ts && git commit -m "feat(db): add pipeline contract, idempotency, artifact and staged passage schema"`

---

### Task 2: Framework ArtifactContract 与 contracts API 扩展

**Files:**
- Modify: `packages/framework/src/plugins/types.ts`、`packages/framework/src/plugins/validate.ts`、`packages/framework/src/index.ts`
- Create: `packages/contracts/src/artifacts.ts`
- Modify: `packages/contracts/src/api/plugins.ts`、`packages/contracts/src/api/workflows.ts`、`packages/contracts/src/index.ts`
- Modify: `packages/modules/plugin/src/application/plugin-service.ts`（响应映射补充 `stage`、`inputs`、`outputs`）
- Test: `packages/framework/tests/plugins/validate.test.ts`（或现有 manifest 校验测试）、`packages/contracts/tests/workflows.test.ts`、`packages/modules/plugin/tests/plugin-routes.test.ts`

**Interfaces:**
- `export interface ArtifactContract { key: string; type: string; schemaVersion: string; required: boolean; cardinality: "one" | "many" }`
- `PluginManifest.inputs: ArtifactContract[]`、`outputs: ArtifactContract[]`、`stage?: boolean`
- `export const ARTIFACTS = { documentVersion, ir, passages, publishedVersion }`（键、type、schemaVersion 与设计 §5.2 完全一致）
- contracts `artifactContractSchema`、`workflowProfileCreateSchema.purpose`（enum 默认 `document_ingestion`）、`workflowStepResponseSchema` 增加 `duration_ms`、`attempt_count`、`attempts`、`artifacts`（input/output 保持兼容但补充结构化 `input_artifacts/output_artifacts`）；`namespacePluginResponseSchema` 增加 `stage: boolean`、`inputs: ArtifactContract[]`、`outputs: ArtifactContract[]`。

- [ ] **Step 1: 写失败测试**

framework：manifest 含非法 artifact（缺 type / 空 key / cardinality 非 one|many）注册失败；合法通过。
contracts：profile create 接受 `purpose: "custom"`、默认 `document_ingestion`；拒绝未知 purpose；plugin response schema 解析带 `stage/inputs/outputs` 的对象。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/framework test -- plugins` 与 `pnpm --filter @corekg/contracts test -- workflows`
Expected: FAIL（类型/字段不存在）。

- [ ] **Step 3: 实现类型与校验**

- 更新 `PluginManifest`；`validatePluginManifest` 增加 `stage` 布尔检查与 `inputs/outputs` 每项 `key/type/schemaVersion` 非空、`cardinality in one|many`、`required` 布尔。
- 新增 `packages/contracts/src/artifacts.ts` 导出 `ARTIFACTS` 与 zod schema；在 `packages/contracts/src/index.ts` 导出。
- 更新 `api/plugins.ts` 响应 schema；`api/workflows.ts` 的 profile create/response 增加 `purpose`，step response 增加 attempts/artifacts 结构（先允许空数组默认）。
- 更新 `plugin-service.ts` 组装 `/v3/namespaces/:id/plugins` 响应时输出 `stage: manifest.stage === true` 与 artifact 契约数组；更新 route 测试断言。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @corekg/framework test -- plugins && pnpm --filter @corekg/contracts test`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add packages/framework/src/plugins packages/framework/src/index.ts packages/contracts/src packages/contracts/tests && git commit -m "feat(framework,contracts): add typed artifact contracts and profile purpose"`

---

### Task 3: 内置插件 manifest 升级、拆分 excel.publish、删除空壳 manifest

**Files:**
- Modify: `packages/modules/processing/src/domain/parser-plugins.ts`、`packages/modules/processing/src/plugins/parser-router-plugin.ts`、`packages/modules/processing/src/plugins/media-plugins.ts`（删除）、`packages/modules/passage/src/plugins/index-plugin.ts`、`packages/modules/passage/src/plugins/publish-plugin.ts`、`packages/modules/passage/src/application/chunker-strategy.ts`、`packages/modules/passage/src/index.ts`、`packages/modules/processing/src/index.ts`、`packages/modules/pipeline/src/index.ts`（删除 processingWorkflowManifest 导出）
- Create: `packages/modules/passage/src/plugins/excel-publish-plugin.ts`
- Test: `packages/modules/passage/tests/plugin-manifests.test.ts`（新建）、`packages/modules/passage/tests/chunker-strategies.test.ts`、`packages/modules/processing/tests/*` 相关 manifest 断言

**Interfaces:**
- `parserRouterManifest`: `stage: true`, `inputs: [ARTIFACTS.documentVersion]`, `outputs: [ARTIFACTS.ir]`
- `passageIndexManifest`: `stage: true`, `inputs: [ARTIFACTS.ir]`, `outputs: [ARTIFACTS.passages]`, `supports: ["text"]`
- `passagePublishManifest`: `stage: true`, `supports: ["text"]`, `inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages]`, `outputs: [ARTIFACTS.publishedVersion]`
- `excelPublishManifest`（key `excel.publish`, version `1.0.0`, kind publisher）：`stage: true`, `supports: ["excel"]`, `inputs: [ARTIFACTS.documentVersion, ARTIFACTS.ir]`, `outputs: [ARTIFACTS.publishedVersion]`
- `createExcelPublishHandler` 复用 `PassageService.publishVersion`（与 passage.publish 同依赖形状）
- 删除导出：`processingWorkflowManifest`、`mediaTransformManifests`、`chunkerStrategyManifests`（保留 `chunkerStrategies` 本身）；`parser.*` manifest 保留但 `stage` 不设 true。

- [ ] **Step 1: 写失败测试**

断言四个阶段 manifest 的 `inputs/outputs` 与上表一致、`stage === true`；`chunkerStrategyManifests`/`processingWorkflowManifest`/`mediaTransformManifests` 不再导出（可用静态 grep/import 测试或构建失败验证）。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/passage test && pnpm --filter @corekg/processing test`
Expected: FAIL。

- [ ] **Step 3: 实现 manifest 调整与清理**

按接口更新四个 manifest/helper（`parser-plugins.ts` 的 `inputs/outputs` 用 `ARTIFACTS.documentVersion`/`ARTIFACTS.ir`）；新增 `excelPublishHandler`/manifest；删除 `processing-workflow-plugin.ts`、`media-plugins.ts`、`chunkerStrategyManifests` 与相关导出；更新全仓引用（编译/类型检查暴露的引用一并清理）。

- [ ] **Step 4: 跑相关包测试**

Run: `pnpm --filter @corekg/passage test && pnpm --filter @corekg/processing test && pnpm --filter @corekg/pipeline test`
Expected: PASS（部分旧测试断言在后续任务更新；本任务内允许导出缺失导致的测试编译错误需同步修完）。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "feat(plugins): typed stage manifests, split excel publish, remove shell manifests"`

---

## Phase B：数据流契约

### Task 4: Profile purpose、契约校验与去 profile 门控

**Files:**
- Modify: `packages/modules/pipeline/src/domain/profile.ts`、`application/profile-service.ts`、`interfaces/profile.routes.ts`、`application/orchestrator.ts`（仅去 gate + purpose 传参；start 重写见 Task 5）、`application/dispatcher.ts`（去 gate）
- Modify: `packages/modules/processing/src/plugins/parser-router-plugin.ts`（去 parser gate）、`packages/modules/passage/src/application/passage-service.ts`（去 chunker gate）
- Test: `packages/modules/pipeline/tests/profile-service.test.ts`、`packages/modules/pipeline/tests/plugin-gate.test.ts`（改为无门控/权限行为）、`packages/modules/pipeline/tests/orchestrator.test.ts`、`packages/modules/processing/tests/*`、`packages/modules/passage/tests/*`

**Interfaces:**
- `ProcessingProfile.purpose: "document_ingestion" | "document_parsing" | "custom"`
- `validateProfileStages(input: { purpose: ProfilePurpose; contentKind: ContentKind; stages: StageSpec[] }, catalog: PluginCatalog): void`
- 校验逻辑按设计 §5.4：stages 非空 → 插件存在/`stage===true`/kind/supports/config → Artifact 契约（初始 `document_version`、required 输入存在且 type+schemaVersion 匹配、输出 key 不得重复）→ purpose 终态（`document_ingestion`→`published_version`，`document_parsing`→`ir`，`custom`→无）。
- `ProfileService.create/createVersion` 接受 `purpose`（默认从 create 入参或现有 profile）；`activate` 只校验目录/契约；删除 `gate` 依赖与 `processing.workflow` 检查。
- `registerProfileRoutes` 删除 `requireWorkflowEnabled`，DTO 增加 `purpose`；创建/版本路由传 `purpose`。
- `PipelineOrchestrator`/dispatcher 删除 `NamespacePluginGate` 与全部 `requireEnabled`。
- parser-router 删除 `gate` 与 `parserPluginKey` 检查；passage `buildVersion` 删除 chunker gate 检查。

- [ ] **Step 1: 写失败测试**

- `validateProfileStages`：合法自由组合（含 parser→index→publish、parser→excel publish、purpose=custom 的 index 单阶段）；拒绝：空 stages、未知插件、`stage` 缺失/parser.* 作阶段、kind mismatch、supports 不匹配、配置非法、缺 required 输入、type/schemaVersion 不匹配、重复输出 key、`document_ingestion` 缺 `published_version`、`document_parsing` 缺 `ir`；不限制 parser 唯一/首位、index 数量（重复输出会冲突）。
- ProfileService：无插件启停也可创建/建版本/激活；仍需空间写权限（routes 测试既有 403 保持）。
- 更新 orchestrator/profile/plugin-gate 测试，删除对 `processing.workflow`/gate 的依赖。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/pipeline test -- profile orchestrator plugin-gate`
Expected: FAIL。

- [ ] **Step 3: 实现校验与去门控**

按接口重写 `validateProfileStages`（返回结构化错误信息如 `profile_invalid: ...`）；调整 `ProcessingProfile` 与仓库读写 `purpose`（`postgres-pipeline.repository.ts` 的 insert/list row 映射）；更新服务/路由/处理器依赖；移除 gate 相关参数与导出（保留 framework `NamespacePluginGate` 给其他模块）。

- [ ] **Step 4: 跑相关包测试**

Run: `pnpm --filter @corekg/pipeline test -- profile orchestrator plugin-gate && pnpm --filter @corekg/processing test && pnpm --filter @corekg/passage test`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "feat(pipeline): purpose-aware artifact validation and remove processing chain gates"`

---

### Task 5: 单一入库链路、删除开关与旧 reparse

**Files:**
- Modify: `packages/modules/pipeline/src/{application/ports.ts,application/orchestrator.ts,infrastructure/postgres-pipeline.repository.ts,interfaces/run.routes.ts,module.ts,runtime.ts,index.ts}`
- Modify: `packages/modules/document/src/{application/document-service.ts,application/ports.ts,infrastructure/postgres-document.repository.ts,document-ingest.ts,module.ts}`
- Modify: `packages/modules/processing/src/{application/parse-service.ts,application/ports.ts,interfaces/parse.routes.ts,module.ts}`
- Modify: `packages/modules/passage/src/{application/consumers.ts,module.ts}`
- Modify: `backend/corekg/src/{modules.ts,api/routes.ts}`、`backend/workers/ts/src/handlers.ts`
- Modify: `tests/integration/compose.yaml`
- Test: `packages/modules/document/tests/{document-service.test.ts,pipeline-starter.test.ts}`、`backend/workers/ts/tests/assembly.test.ts`、`packages/modules/pipeline/tests/{orchestrator.test.ts,pipeline-repository.test.ts}`

**Interfaces:**
- `PipelineStartInput` 增加 `origin: "initial" | "reparse"` 与 `idempotencyKey?: string`。
- `PipelineStarter.start(input: PipelineStartInput): Promise<{ runPublicId: string; runId: number }>`（同步更新 `runtime.ts` 的 `starter.start` 返回值）。
- `PipelineRepository` 新增：
  - `findRunByIdempotencyKey(versionId: number, key: string): Promise<PipelineRun | undefined>`
  - `lockVersionForStart(trx, versionId): Promise<{ orgId; namespaceId; documentId; generation: number; contentKind } | undefined>`
  - `bumpGeneration(trx, versionId): Promise<number>`
  - `cancelRunningRuns(trx, versionId, reason: string): Promise<number>`
  - `createRun` 输入增加 `origin/idempotencyKey/fenceToken/planSnapshot`（Task 6 填 snapshot 内容，本任务先落 `{}` 或基础对象）；`createSteps` 阶段 spec 可带 `inputRef`。
  - 删除 `findRunByVersion`。
- `DocumentServiceDeps` 删除 `parseQueue`；`reparse(input)` 增加可选 `idempotencyKey?: string`，返回 `{ versionPublicId: string; runId: string }`；`DocumentRepository` 增加 `resetVersionForReparse(trx, versionId): Promise<void>`；`DocumentService.requireContentEnabled` 保留既有 `source.file`/`document.excel` 门控。`backend/corekg/src/api/routes.ts` 的 `POST /api/file/:id/reparse` 接受 body 可选 `idempotency_key` 并透传，响应返回 `run_id` 代替 `task_id`。
- `ParseEnqueuer`（document 端口）删除；processing `ParseService.enqueue` 的 `pipeline` 改为必填 `ParsePipelineMeta`（含 `runId/stepId/stepNo/attemptNo?/chain`），删除 `force` 与 `reparse` 分支；`createParseEnqueuer` 仅返回 `{ enqueue }`。
- 删除 `parse.routes.ts` 中 `/internal/v3/parse/versions/:versionId/reparse`。
- `registerPassageConsumers(registry, { service })` 只注册 `document.deleted`。
- `createPipelineModule` 不再读取 `env`/`pipelineEnabled`；删除 `pipelineEnabled()` 导出；`backend/corekg` 与 `backend/workers/ts` 总是构建并注入 pipelineStarter、总是注册 dispatcher/orchestrator consumers；catalog 去掉已删 manifest。

- [ ] **Step 1: 写失败测试**

- 装配测试：不再传 `PIPELINE_ENABLED`，`createWorkerComponents(fakeDb, {})` 仍有 pipelineStarter、注册 pipeline consumers、不注册 `document.parsed` passage consumer；catalog 不含 `processing.workflow/transform.multimodal/transform.asr/chunker.*`。
- DocumentService：上传/新版本/reparse 都调用 `pipelineStarter.start`，reparse 传 `origin:"reparse"`、重置版本状态并返回 runId；同 `idempotencyKey` 返回同一 run，不同 key 建新 run。
- Orchestrator.start：相同 `(versionId, idempotencyKey)` 幂等；新 key 锁版本、递增 generation、取消旧 running run（status canceled/error `superseded_by:...`）并创建新 run。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/pipeline test -- orchestrator pipeline-repository && pnpm --filter @corekg/document test && pnpm --filter @corekg/workers test`（或根 `backend/workers/ts` 包名）
Expected: FAIL。

- [ ] **Step 3: 实现单一链路与启动语义**

- 重写 `PipelineOrchestrator.start`：在一个事务里锁 `document_versions` 行 → 若同 idempotencyKey run 存在直接返回 → 解析 profile（无默认时无法懒建? 保留懒建默认 profile：在事务外解析/创建后重入锁；默认模板更新为 text `parser-router→passage.index→passage.publish`、excel `parser-router→excel.publish`）→ `bumpGeneration` → `cancelRunningRuns` → 创建 run（origin/idempotencyKey/fenceToken/planSnapshot/profileVersion）与 steps → 写 `pipeline.run.started` 和第一步 requested。`idempotencyKey` 默认：initial=`initial`，reparse=`createId()`。
- DocumentService 上传/新版本 `enqueueParse` 改调用 starter（origin initial，key `initial`）；删除旧 parseQueue 分支；`reparse` 选版本 → 事务内 `resetVersionForReparse` → `starter.start({origin:"reparse", idempotencyKey: input.idempotencyKey})` → 审计记录 `run_id`。
- 文档路由与 `/api/file/:id/reparse` 改为返回 `run_id`（移除 `task_id` 字段；`CreateDocumentResult` 去掉 `taskId`）。
- Processing `ParseService.enqueue` 必填 pipeline 元数据；删除 `reparse` 与路由；`src/module.ts` 的 `createParseEnqueuer` 返回 `{ enqueue }`。
- Passage `consumers.ts` 删旧分支；`createPassageModule`/`createPassageServices` 删除 chunker gate 相关注入（`gate` 不再用于 passage chunker）。
- 后端装配去 `pipelineOn`/`pipelineEnabled`，模块注册永远执行；workers 去 `enabled` 分支；`compose.yaml` 删除两处 `PIPELINE_ENABLED`。
- 清理 `processing.workflow` 导入/引用（若 Task 4 未全清）。

- [ ] **Step 4: 跑相关测试与 typecheck**

Run: `pnpm --filter @corekg/pipeline test && pnpm --filter @corekg/document test && pnpm --filter @corekg/processing test && pnpm --filter @corekg/passage test && pnpm typecheck`
Expected: PASS（允许因未更新的其他测试后续任务处理；本任务范围内须通过）。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "refactor(ingest): make pipeline the single ingestion path and remove PIPELINE_ENABLED"`

---

### Task 6: Run 快照、Artifact Ledger 校验传递、Handler 结果协议与发布拆分

**Files:**
- Modify: `packages/framework/src/plugins/types.ts`、`packages/modules/pipeline/src/domain/run.ts`、`application/ports.ts`、`application/orchestrator.ts`、`application/dispatcher.ts`、`infrastructure/postgres-pipeline.repository.ts`、`application/run-service.ts`
- Modify: `packages/modules/passage/src/plugins/{publish-plugin.ts,index-plugin.ts,excel-publish-plugin.ts}`、`application/passage-service.ts`、`application/ports.ts`、`infrastructure/postgres-passage.repository.ts`
- Modify: `packages/contracts/src/events/registry.ts`（新增 `document.published` schema）
- Test: `packages/modules/pipeline/tests/{orchestrator.test.ts,dispatcher.test.ts,run-state.test.ts,run-routes.test.ts}`、`packages/modules/passage/tests/*`、`packages/contracts/tests/*`

**Interfaces:**
- `StepArtifact = { key: string; type: string; schema_version: string; cardinality: "one" | "many"; value: unknown }`
- `PluginStepResult = { status: "completed"; artifacts: StepArtifact[] } | { status: "accepted" }`
- `PluginHandler.handle(step: StepRequest): Promise<PluginStepResult>`（`StepRequest` 增加 `attemptNo: number`）
- `PipelineRepository` 新增：`insertArtifacts(trx, runId, stepId, artifacts)`、`findArtifacts(runId)`、`updateStepInput(trx, stepId, input)`、`markRunStepFailed...`（已有）；`findSteps` 返回 input/output 兼容。
- `PipelineRun` 增加 `origin`、`idempotencyKey`、`fenceToken`、`planSnapshot`。
- `RunService.get` 返回 step `artifacts: { input: StepArtifact[]; output: StepArtifact[] }`（从 `input_ref/output_ref` 或 artifacts 表组装）与 `duration_ms`。
- Passage `publishVersion` 支持 `pipeline?: { runId: number; stepNo: number; attemptNo: number }`（本任务先按现有 immediate 发布语义实现，staging/fencing 在 Task 8 补齐）；`passage.publish` 与 `excel.publish` handler 返回 `{status:"completed", artifacts:[published_version]}`，不再自行写 step 完成事件；emit `document.published`（同发布事务/outbox）。
- Dispatcher：查 `plugins.get(key)`；缺失 `failStep("handler_unavailable:<key>")`；执行 handler（`host.execute`/handler 抛出的错误捕获后转 `pipeline.step.failed`，不吞错）；`completed` 返回则追加 `pipeline.step.completed`（payload 含 `run_id/step_id/step_no/attempt_no/artifacts`）；`accepted` 不追加完成事件（等待异步回调）。
- Orchestrator：
  - start 时把解析后的 stages（含 manifest contract 快照/configHash/purpose/contentKind）写入 `plan_snapshot`。
  - `handleCompleted({ run_id, step_id, step_no, attempt_no, artifacts })`：校验 attempt、执行状态、run running；校验 artifacts 对 manifest 快照 outputs（key 均声明、required 全产出、type/schemaVersion/cardinality 一致、无重复 key）→ 失败则 step failed+run failed `artifact_contract_violation`；通过则落 `pipeline_artifacts` 与 step output_ref（作为 map）、计算下一步输入（初始 `document_version` artifact 上下文 + 已落 artifacts，按下一步 manifest inputs 过滤与校验，缺 required 输入则失败 `artifact_contract_violation`）→ 写 input_ref、mark running、发 requested（payload 含 attempt_no、inputs）。
  - 首步 input_ref/output 使用 artifact map：`{ document_version: { ...contract, value: {...} } }`；outputs 用 `{ ir: { ... } }` 形式保持 API 可读。
- 事件 payload 更新 `pipeline.step.requested` 增加 `attempt_no` 与 `inputs`（artifact map）；`pipeline.step.completed/failed` 增加 `attempt_no/artifacts`；契约 registry 同步。

- [ ] **Step 1: 写失败测试**

- Orchestrator：run 快照写入与读取；handler 输出合法 artifacts 后下一步 inputs 含上一步 artifact；缺失 required 输出 / 未声明输出 / type 不匹配 → step/run failed 且不推进；下一步缺 required 输入 → 失败；duplicate artifact key 输出拒绝。
- Dispatcher：handler 返回 accepted 不发完成事件；返回 completed 发 `pipeline.step.completed` 带 artifacts；无 handler 明确失败。
- Publish/Excel publish：调用 service，返回 `published_version` artifact；`document.published` 事件存在。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/pipeline test -- orchestrator dispatcher run-state` 与 `pnpm --filter @corekg/contracts test`
Expected: FAIL。

- [ ] **Step 3: 实现协议与 orchestrator**

修改 framework types/index 导出；更新 orchestrator/repository/dispatcher；实现 artifact map 校验函数（放在 `packages/modules/pipeline/src/domain/artifacts.ts`，纯函数 `validateStepOutputs(declared, artifacts)`、`resolveStepInputs(declaredInputs, contextArtifacts, producedArtifacts)`）；更新 publish/excel.publish handler 与 passage service；添加 `document.published` 契约与事件写入。

- [ ] **Step 4: 跑相关测试**

Run: `pnpm --filter @corekg/pipeline test && pnpm --filter @corekg/passage test && pnpm --filter @corekg/contracts test`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "feat(pipeline): artifact contract ledger, run snapshot and typed step results"`

---

### Task 7: 异步阶段（parser-router / parse-service / index job）输出 artifacts

**Files:**
- Modify: `packages/modules/processing/src/{plugins/parser-router-plugin.ts,application/parse-service.ts,application/ports.ts,infrastructure/postgres-processing.repository.ts}`
- Modify: `packages/modules/passage/src/plugins/index-plugin.ts`
- Modify: `packages/modules/pipeline/src/application/orchestrator.ts`（handleFailed attempt 语义）
- Test: `packages/modules/processing/tests/*`、`packages/modules/passage/tests/*`、`packages/modules/pipeline/tests/orchestrator.test.ts`

**Interfaces:**
- parser-router handler 返回 `{status:"accepted"}`；enqueue pipeline meta 增加 `attemptNo`；`parse-service.complete/completeExcel` 的 `pipeline.step.completed` payload 改为 `attempt_no` + `artifacts: [ { key: "ir", type: "corekg.document.ir", schema_version: "1.0", cardinality: "one", value: { ir_uri, ir_version, parser, ... } } ]`；`fail` 的 `pipeline.step.failed` 带 `attempt_no`（仅在 final attempt 时发送，与现逻辑一致）。
- index handler 返回 `{status:"accepted"}`；`index job handler` 完成时发 `pipeline.step.completed` payload `attempt_no` + `artifacts: [{ key:"passages", type:"corekg.passages", schema_version:"1.0", cardinality:"one", value:{ version_id, passage_count, chunk_count } }]`；payload 中带 `attemptNo`（由 step.enqueue 传入）。
- `ParsePipelineMeta` 增加 `attemptNo: number`；job 幂等键含 attempt：`parse:${runId}:${stepNo}:${attemptNo}`、`index:${runId}:${stepNo}:${attemptNo}`（Task 9 重试使用）。
- 删除 `document.parsed` payload 中 `reparse` 特判依赖（Task 5 已删旧消费者；如无其他消费者，移除 outbox-publisher 中 `reparse` 特判，保留事件本身）。

- [ ] **Step 1: 写失败测试**

parse complete（text 与 excel）产出带正确 key/type/schema_version 的 `pipeline.step.completed` artifacts；index job 成功产出 `passages` artifact；parser-router accepted 不自行发 completed；`document.parsed` 不再驱动任何 passage-index 消费。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/processing test && pnpm --filter @corekg/passage test`
Expected: FAIL。

- [ ] **Step 3: 实现异步完成契约**

更新 parse-service 事件 payload 与 meta；更新 index-plugin job payload/幂等键/完成事件；更新 parser-router enqueue meta；处理 `fail` 事件携带 attempt；更新 orchestrator `handleFailed` 读取 attempt（若提供且不匹配忽略）。

- [ ] **Step 4: 跑相关测试**

Run: `pnpm --filter @corekg/processing test && pnpm --filter @corekg/passage test && pnpm --filter @corekg/pipeline test`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "feat(pipeline): async stages emit typed artifacts and attempt-aware events"`

---

## Phase C：运行可靠性

### Task 8: Staged passages、fencing 与原子发布

**Files:**
- Modify: `packages/modules/passage/src/{application/passage-service.ts,application/ports.ts,infrastructure/postgres-passage.repository.ts,plugins/publish-plugin.ts,plugins/excel-publish-plugin.ts,plugins/index-plugin.ts}`
- Modify: `packages/modules/passage/src/infrastructure/postgres-passage-search.ts`（如需过滤确认）、`postgres-passage-list.ts`、`elasticsearch-index-service.ts`（审计 `p.status='active'`）
- Modify: `packages/modules/passage/src/application/ports.ts` 的 `PassageServiceDeps`/repo 方法
- Modify: `packages/modules/document/src/application/document-service.ts`（evidence/发布回调适配，如需要）
- Test: `packages/modules/passage/tests/passage-service.integration.test.ts`、`packages/modules/passage/tests/*`、`packages/modules/pipeline/tests/orchestrator.test.ts`

**Interfaces:**
- `PassageRepository.saveVersion` 输入增加 `runId?: number | null; status?: "active" | "staged"`；upsert 的 conflict target 改为 `(document_version_id, run_id, chunker_version, section_no)`；写入 passages 时带 `run_id` 与 status；chunks 带 `run_id`；`invalidateRunPassages`/`activateRunPassages` 新方法：
  - `countRunPassages(versionId: number, runId: number | null): Promise<number>`（staged run 计数/active direct 计数）
  - `activateRunPassages(trx, { versionId, runId }): Promise<void>`：将本 run staged passages→active，同版本其它 run passages→invalid、chunks/vectors invalid（保留 direct NULL run 行为：若有 active 且 runId 不同亦失效）
  - `invalidateOtherRuns` 与现有 `invalidateVersion` 协调：`invalidateVersion(versionId)` 仍失效全部（用于切换不同 version 旧版本）
  - 发布锁定校验 SQL：`lockVersionForPublish(trx, versionId)` 返回 `{ generation, publishedRunId, contentKind, parseStatus, versionStatus }`；`findRunForPublish(runId)` 返回 `{ status, fenceToken, documentVersionId }`；`setPublishedRun(trx, versionId, runId)`。
- `PassageService.buildVersion(input)` 增加 `runId?: number`；有 runId 时 `publish:false` 语义且写 staged（不写 evidence、不改 `index_status='indexed'`，可设 `index_status='indexing'`? 仅在 run 为最新时由发布阶段设置；本任务：staged 不修改全局 index_status）；`PassageService.publishVersion(input: { versionId; actorId?; runId?: number; stepNo?: number })`：
  - 无 runId（rollback/直接调用）保持旧行为；
  - 有 runId：事务内锁版本并校验 `run.status === 'running'` 且 `run.fence_token === document_versions.pipeline_generation` 且 run.documentVersionId === versionId，否则抛出 `AppError("run_superseded", 409, ...)`（不修改状态）；
  - 通过后激活本 run passages、写 evidence（文本）、设 `index_status='indexed'`、`published_run_id=runId`、`switchCurrentVersion`（invalidate 旧版本）、emit `document.published`、`passage.created/invalidated`。
- `index-plugin` 的 `createIndexJobHandler` 调 `service.buildVersion({ ..., runId: Number(payload.runId) })`；完成事件 `passages` artifact 值包含 `version_id/passage_count/chunk_count`（实际计数）。
- Publish handlers 从 `step.inputs` 解析 `run_id`/`version_id`（context artifact value + passages artifact value），调用 `publishVersion`；捕获 `run_superseded` 返回 `{status:"completed"?}` → 应以失败事件 `pipeline.step.failed`/返回 failure 语义：handler 抛出可识别错误，让 orchestrator 将 step/run failed `run_superseded`（不要手写重复事件）。

- [ ] **Step 1: 写失败测试（优先真实 DB 集成测试）**

- 同版本 run A 完成 index 写 staged，检索/列表看不到 A 的 passages；run B 启动后 `pipeline_generation` 递增、A 被 cancel；A 的 publish 调用抛 `run_superseded` 且 `current_version_id`/active passages 不变。
- run B index + publish 成功后：只有 B 的 passages/chunks 为 active，A 的 staged 仍不可见，`published_run_id=B`，`index_status='indexed'`；evidence 仅 B 存在。
- 两个 reparse 并发：都可完成 index staged，只有最新 run 能 publish；旧 run publish 拒绝。
- direct `buildVersion`（无 runId）行为保持通过旧测试。

- [ ] **Step 2: 运行测试确认失败**

Run: `TEST_DATABASE_URL=... pnpm --filter @corekg/passage test`
Expected: FAIL。

- [ ] **Step 3: 实现 staged/fencing/发布**

按接口改 repository/service/plugins；全量 grep passages 查询确认过滤 `p.status='active'`；修改 evidence/统计/发布事务；处理 excel 分支（无 passages，按 version/run 校验后切换、`index_status='indexed'`、published_run_id）。

- [ ] **Step 4: 跑测试**

Run: `TEST_DATABASE_URL=... pnpm --filter @corekg/passage test && pnpm --filter @corekg/pipeline test`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "feat(passage): run-isolated staged passages and fenced atomic publish"`

---

### Task 9: Step attempts、租约、重试接口与 Run 调试详情

**Files:**
- Modify: `packages/modules/pipeline/src/{domain/run.ts,application/ports.ts,application/orchestrator.ts,application/run-service.ts,infrastructure/postgres-pipeline.repository.ts,interfaces/run.routes.ts}`
- Modify: `packages/contracts/src/api/workflows.ts`
- Modify: `packages/framework/src/plugins/types.ts`（如需 `StepAttempt` 类型）
- Test: `packages/modules/pipeline/tests/{orchestrator.test.ts,pipeline-repository.test.ts,run-routes.test.ts}`、前端（Task 10）

**Interfaces:**
- Repository methods：
  - `createAttempt(trx, { stepId, attemptNo }): Promise<void>`（status running, lease_expires_at=now()+interval）
  - `completeAttempt(trx, { stepId, attemptNo, status, error? }): Promise<void>`
  - `findAttempts(stepId): Promise<StepAttempt[]>`
  - `incrementAttemptCount(trx, stepId): Promise<number>`
  - `resetStepForRetry(trx, stepId): Promise<boolean>`
  - `findExpiredAttempts(now, limit): Promise<Array<{ stepId; runId; attemptNo }>>` / `expireAttempt(trx, stepId, attemptNo)`
  - `invalidateAttempts`? Step completion checks `attempt_no` against current attempt.
- `PipelineStep` 增加 `attemptCount`、`leaseExpiresAt`；`PipelineRun` 已有快照字段。
- Orchestrator：
  - 首步与后续 step running 前创建 attempt #1；`pipeline.step.requested` payload 带 `attempt_no`（从 attempt 记录）。
  - `handleCompleted`/`handleFailed` 若 payload 带 `attempt_no` 且与当前运行 attempt 不符则忽略；相同 attempt 重复完成幂等（step 非 running 忽略）。
  - `retryStep(runPublicId, namespaceId)`：仅 run.failed 且失败 step（或最后 attempt 步骤）可重试；锁 run，`resetStepForRetry`（status pending→running），`incrementAttemptCount`，创建新 attempt，重发 `pipeline.step.requested`（inputs 从该 step input_ref 恢复），run 回到 running；保留历史 attempts。
  - `recoverExpiredAttempts(now)`：标记过期 attempt `timed_out`、按剩余次数重试或置 step/run failed（提供方法供 worker 维护循环/测试调用；本版最少实现方法 + 单测）。
- Run routes：`POST /v3/pipeline-runs/:id/retry`（写权限 -> `RunService.retry` -> orchestrator；`createPipelineModule` 把 orchestrator 注入 `RunService`/`RunRouteDeps`）；`GET /v3/pipeline-runs/:id` step 返回 `duration_ms`、`attempt_count`、`attempts[]`、`artifacts`。
- Contracts `workflowStepAttemptSchema` -> step response `attempts` 字段。

- [ ] **Step 1: 写失败测试**

- 重复投递同一 attempt：首次完成推进/完成 run；第二次同 attempt 被忽略且不重复落 artifacts。
- stale attempt（旧 attempt_no）完成事件被忽略。
- 失败 step retry：同 run 新建 attempt #2，历史 attempts 保留，再次完成 run succeeded；不创建新 run。
- 过期 attempt 可被回收标记 timed_out；未耗尽可重试。
- Run detail 返回 attempts/duration/artifacts；retry 路由权限 403/成功。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/pipeline test -- orchestrator run-routes pipeline-repository`
Expected: FAIL。

- [ ] **Step 3: 实现 attempts/retry/详情**

更新接口/仓库/orchestrator/run-service/routes 与 contracts；dispatcher 记录 attempt 与 lease（在消费 requested 时）并通过 `pipeline.step.completed/failed` 携带 attempt_no；处理 stale。

- [ ] **Step 4: 跑测试**

Run: `pnpm --filter @corekg/pipeline test && pnpm --filter @corekg/contracts test`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "feat(pipeline): step attempts, retry and run debug details"`

---

### Task 10: 前端 Workflows 调试页面与入口常驻

**Files:**
- Modify: `frontend/web/src/v3/shell/navigation.ts`、`frontend/web/src/v3/pages/namespace/WorkflowsPage.tsx`、`frontend/web/src/v3/plugins/catalog.ts`、相关 i18n 文案（workflows/plugin 文案）
- Modify: 前端 API 类型（若依赖生成/手写 contracts 映射）
- Test: 前端既有测试（vitest）新增/更新 `WorkflowsPage`、`navigation`、`catalog` 测试（按前端现有测试布局）

**Interfaces:**
- 导航：`workflows` 入口无条件出现在空间菜单，不再判断 `processing.workflow`。
- `WorkflowsPage`：
  - 移除 `PLUGIN_KEY='processing.workflow'`、`workflowPlugin` 禁用判断、`DisabledPluginNotice`；不依赖插件列表加载门控。
  - 阶段可选列表来自插件接口中 `stage === true` 的插件；删除 `parserFirst/publisherLast/indexAtMostOne/excelOnly` 校验逻辑；允许添加/删除/上下移动任意阶段（1..20）。
  - 增加 purpose 字段展示/选择；保存错误展示后端消息。
  - Run 详情展示 step 的 `duration_ms`、`attempt_count`、`attempts`、`input/output artifacts`、error、config hash；保留状态筛选与轮询。
- `catalog.ts` 删除 `processing.workflow`、`transform.multimodal`、`transform.asr`、`chunker.*` 条目及引用；`frontend/web` 不再引用 `PIPELINE_ENABLED`。

- [ ] **Step 1: 写失败前端测试**

导航测试：plugins 不含 `processing.workflow` 时 workflows 仍出现；Workflows 页面：可添加两个同名阶段由后端模拟报错展示、无 `parserFirst` 客户端拦截、展示 attempt/artifact 数据；catalog 不含已删 key。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/web test`
Expected: FAIL。

- [ ] **Step 3: 实现前端调整**

修改导航、页面、目录与文案；补齐 API 响应字段映射（purpose、attempts、artifacts、stage 字段）；保持样式与现有组件模式。

- [ ] **Step 4: 跑前端 lint/test/typecheck**

Run: `pnpm --filter @corekg/web test && pnpm --filter @corekg/web lint`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "feat(web): workflows debugger always-on with artifact and attempt details"`

---

### Task 11: 文档同步、残留清理与全量门禁

**Files:**
- Modify: `docs/design/V3_0_命名空间与插件架构.md`、`docs/design/V3_0_模块索引.md`、`docs/design/V3_2.3_处理.md`、`docs/superpowers/specs/2026-12-08-pluginized-ingest-governance-design.md`、`docs/plans/2026-12-16-knowledge-base-secondary-development-plan.md`、`docs/plans/2026-12-16-rag-knowledge-base-module-overview.md`
- Modify: `tests/integration/compose.yaml`（若 Task 5 未删净）、`tests/integration/pipeline.test.mjs`（如存在则更新为重解析两次 run 断言）
- Test: 全仓 grep + 全量检查

**Interfaces:**
- 文档统一口径：pipeline 唯一入库链路、无 `PIPELINE_ENABLED`、profile purpose/Artifact 契约、staged/原子发布、事件语义（`document.parsed` 只表示解析完成、`document.published` 表示发布）、插件三层（Catalog/Runtime Registry/Namespace Policy）、移除处理链门控与空壳 manifest。

- [ ] **Step 1: 全仓检索残留**

Run: `grep -rn "PIPELINE_ENABLED\|processing.workflow\|transform.multimodal\|transform.asr\|chunkerStrategyManifests\|document.parsed → passage-index\|parserFirst\|publisherLast\|indexAtMostOne" --exclude-dir=node_modules --exclude-dir=dist .`
Expected: 仅剩设计/计划历史说明中允许的引用（如本计划/设计文档）或全部清理。

- [ ] **Step 2: 更新冲突文档与集成测试**

按 Interfaces 改写各文档相关段落；删除 compose 残留；补充重解析两次 run 的集成断言（受环境守卫）。

- [ ] **Step 3: 运行全量门禁**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: 全部 PASS；记录实际输出。

- [ ] **Step 4: Commit**

`git add ... && git commit -m "docs: align pipeline single-path and artifact contract specifications"`

---

### Task 12: 并发与恢复集成测试收口（真实数据库）

**Files:**
- Create/Modify: `packages/modules/pipeline/tests/concurrency.integration.test.ts`（`TEST_DATABASE_URL` 守卫）
- Create/Modify: `packages/modules/passage/tests/staged-publish.integration.test.ts`（如 Task 8 未覆盖完整）
- Modify: `packages/modules/pipeline/tests/migrations.test.ts`

**Interfaces:**
- 复用 Task 1/5/8/9 已实现的 repository/orchestrator/service，不新增生产接口。

- [ ] **Step 1: 写失败并发集成测试**

覆盖 Review Focus：
- 并发两个 initial（同 key）→ 仅 1 run；
- 并发两个 reparse（不同 key）→ 2 run，旧 run publish `run_superseded`，新 run 成功，active 结果属于新 run；
- 旧 run index 完成后检索不可见；新 run publish 后旧 run 迟到 publish 不改变结果；
- publish 失败（如版本被 invalid/校验失败）不污染当前生效版本；
- step 重复完成/stale attempt 幂等；
- profile 修改后历史 run `plan_snapshot` 不变。

- [ ] **Step 2: 运行测试确认失败/缺口**

Run: `TEST_DATABASE_URL=... pnpm --filter @corekg/pipeline test -- concurrency`
Expected: FAIL（对应实现缺口）。

- [ ] **Step 3: 修复缺口（如有）**

仅修复测试暴露的生产缺口；不新增设计外机制。

- [ ] **Step 4: 跑测试**

Run: `TEST_DATABASE_URL=... pnpm --filter @corekg/pipeline test && TEST_DATABASE_URL=... pnpm --filter @corekg/passage test`
Expected: PASS。

- [ ] **Step 5: Commit**

`git add ... && git commit -m "test(pipeline): concurrent run, fencing and recovery integration coverage"`

---

## 完成标准

- Task 1–12 全部完成并提交。
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 通过（贴实际输出）。
- 设计文档 §14 测试矩阵覆盖项均有对应测试（含真实 DB 并发测试在具备 `TEST_DATABASE_URL` 的环境通过；缺环境可 skip 但需在交付说明中标注）。
- 全仓无 `PIPELINE_ENABLED`、无处理链 `processing.workflow` gate 引用、空壳 manifest 已删除。
