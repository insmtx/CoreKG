# Agent 长期记忆 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一等 Agent 资源与四作用域长期记忆：自动写入去重/冲突版本化、权限下推召回、过期压缩/遗忘、Embedding 多版本投影与后台重建。

**Architecture:** `chat` 模块扩展 `agents` 表、组织级 Agent 服务与 `AgentDirectory`；新增 `@corekg/memory` 模块负责 `memory_items`/`memory_versions`/`memory_vectors`、写入/召回/纠错/遗忘/压缩与提取。记忆 API 挂在 `/v3/namespaces/:ns/memory` 下，先做 Namespace ACL 与 `SensitivityGate`，再按 `user | user_agent | agent | namespace` 作用域校验。对话完成通过 JobQueue 异步生成情景记忆；向量投影按 `profile_id` 多版本共存。

**Tech Stack:** TypeScript strict、Fastify、Kysely/PostgreSQL（`pg_trgm`、可选 `pgvector`）、Zod contracts、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-20-storage-layer-design.md`

## Global Constraints

- `agents` 归属 `chat`，记忆表归属新包 `packages/modules/memory`；跨模块只走公开 Port（`AgentDirectory`、`CatalogServicePort`、`SensitivityGate`、`Authorizer`）。
- 记忆写入全部自动生效、无人工审核，但必须去重、冲突检测、置信度、溯源、敏感级别继承、审计与版本留存。
- `confidential/restricted` 读取遵守 `SensitivityGate`，召回与列表必须在 SQL 过滤，不先取后滤。
- `memory_vectors` 仅在 `vector` 扩展可用时存在，缺失时词法/`pg_trgm` 召回仍可用；向量是派生投影，删除写 `forgotten` tombstone 并清理投影。
- 事件/审计不含记忆正文；对外 API 只返回 `public_id`，不返回内部 id。
- 继承阶段 1 的 `CatalogServicePort`/`SensitivityGate` 接口，不重复定义同名类型。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- **作用域越权与 Agent 上下文伪造**：用户 A 不能读写用户 B 的 `user`/`user_agent` 记忆；未带 active `agent_id` 不能访问 `user_agent`/`agent` 作用域；无权 Namespace 请求不得因个人数据行 `namespace_id=0` 绕过 Namespace ACL；对应测试放 Task 3/Task 4。
- **相似冲突与并发写入**：哈希相同不产生新版本；相似冲突更新产生 `version_no+1` 且旧版本 `superseded`；并发重复写入不能产生两个 active 版本；对应测试放 Task 3。
- **删除/遗忘传播**：`forgotten` 后召回、列表、向量投影均不可见，审计留痕但不含正文；对应测试放 Task 3/Task 6。
- **自动抓取失败不阻塞对话**：JobQueue 入队或提取失败时对话响应仍成功，重试不产生重复记忆；对应测试放 Task 5。
- **Embedding 切换与缺扩展**：无 `vector` 扩展时读写与召回不崩；切换 profile 时旧向量仍保留、重建按 profile 隔离且可重复执行；对应测试放 Task 7。

## File Structure

- 迁移与契约：`database/migrations/v3.4_0002__create_agent_memory.sql`、`packages/contracts/src/api/{agents,memory}.ts`、`packages/contracts/src/index.ts`、`packages/contracts/tests/{agents,memory}.test.ts`。
- Agent（chat）：`packages/modules/chat/src/{domain/agent.ts,application/agent-service.ts,application/agent-directory.ts,infrastructure/postgres-agent.repository.ts,interfaces/agent.routes.ts,module.ts,index.ts}`。
- 记忆模块：`packages/modules/memory/{package.json,tsconfig.json,tsconfig.build.json}`、`src/{domain/memory.ts,application/{memory-write-service,memory-recall-service,memory-extraction-service,memory-compaction-service,memory-embedding-service,ports},infrastructure/{postgres-memory.repository,postgres-memory-search,postgres-memory-vector.repository},interfaces/memory.routes.ts,module.ts,index.ts}`。
- 装配：`backend/corekg/src/modules.ts`、`backend/workers/ts/src/{handlers,main}.ts`、`packages/modules/chat/src/application/chat-service.ts`。
- 文档：`docs/design/V3_0_模块索引.md`、根 `AGENTS.md`。

---

### Task 1: 迁移、记忆契约与域规则

**Files:**
- Create: `database/migrations/v3.4_0002__create_agent_memory.sql`
- Create: `packages/contracts/src/api/{agents,memory}.ts`、`packages/contracts/tests/{agents,memory}.test.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `packages/modules/memory/{package.json,tsconfig.json,tsconfig.build.json}`、`src/domain/memory.ts`、`src/index.ts`
- Modify: `docs/design/V3_0_模块索引.md`、根 `AGENTS.md`

**Interfaces:**
- 迁移严格按设计 §6.3 建 `agents`、`memory_items`、`memory_versions`、条件建 `memory_vectors`（仿 `v3.0_0009__create_passages.sql` 的 `DO $$ ... EXCEPTION WHEN feature_not_supported ...` 守卫，并启用 `pg_trgm` 为普通扩展或条件创建 trigram 索引）。
- `memory/domain/memory.ts` 导出：
  - `MEMORY_SCOPES = ["user","user_agent","agent","namespace"] as const`、`MemoryScopeType`
  - `MEMORY_TYPES = ["episodic","semantic","procedural","summary"] as const`、`MemoryType`
  - `MEMORY_STATUSES = ["active","superseded","archived","forgotten"] as const`
  - `retentionClassFor(input: { scopeType: MemoryScopeType; memoryType: MemoryType }): DataClass`：`namespace → memory_shared`，其余 `memory_${memoryType}`（与设计 §6.3 一致）。
  - `CONFLICT_SIMILARITY_VECTOR = 0.92`、`CONFLICT_SIMILARITY_TRGM = 0.75`、`MIN_AUTO_CONFIDENCE = 0.35`、`DEFAULT_IMPORTANCE = 0.5`、`DEFAULT_CONFIDENCE = 0.5`。
- 契约（Zod，snake_case）：`agentCreateSchema { name: 1..128, description?, config? }`、`agentPatchSchema`、`agentResponseSchema`；`memoryCreateSchema { scope_type, memory_type, content: 1..20000, structured?, importance?: 0..1, confidence?: 0..1, sensitivity?, provenance? }`、`memoryRecallSchema { query: 1..2000, scopes?: MemoryScope[], agent_id?, top_k?: 1..100 }`、`memoryItemResponseSchema`、`memoryRecallResponseSchema`、`memoryCorrectSchema { content?; structured?; importance?; confidence?; sensitivity? }`、`memoryExportResponseSchema`。

- [ ] **Step 1: Write failing tests**：contracts 校验 scopes/types/importance/confidence 边界与 `agent_id` 可选；domain 测试 `retentionClassFor` 四种组合、常量值精确匹配；文档包含新包与迁移。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/memory exec vitest run tests/domain.test.ts && pnpm --filter @corekg/contracts exec vitest run tests/agents.test.ts tests/memory.test.ts`；预期包/导出缺失。
- [ ] **Step 3: Implement** 迁移（`agents` 含 `status active|archived`、唯一活跃名/`public_id`；`memory_items` 含 scope/subject CHECK、生成列 `content_tsv` + GIN、`expires_at` 索引；`memory_versions` 唯一 `(memory_id, version_no)`；`memory_vectors` 按条件创建并唯一 `(memory_id, memory_version_id, profile_id)`）、contracts schema/类型、memory 包配置与域规则、文档包清单。
- [ ] **Step 4: Run tests:** 同 Step 2 命令（迁移由后续 DB 测试执行），全部 PASS。
- [ ] **Step 5: Commit:** `git add database/migrations/v3.4_0002__create_agent_memory.sql packages/contracts/src/api/agents.ts packages/contracts/src/api/memory.ts packages/contracts/tests/agents.test.ts packages/contracts/tests/memory.test.ts packages/contracts/src/index.ts packages/modules/memory docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "feat(memory): add agent memory schema and contracts"`

### Task 2: Agent 资源、Port 与路由

**Files:**
- Create: `packages/modules/chat/src/{domain/agent.ts,application/agent-service.ts,application/agent-directory.ts,infrastructure/postgres-agent.repository.ts,interfaces/agent.routes.ts}`
- Modify: `packages/modules/chat/src/{module.ts,index.ts}`, `backend/corekg/src/modules.ts`
- Test: `packages/modules/chat/tests/agent.test.ts`

**Interfaces:**
- 域类型：`Agent { id; publicId; orgId; namespaceId; name; description; config; status: "active"|"archived"; createdBy; createdAt; updatedAt }`。
- `AgentDirectory.findByPublicId(orgId: number, publicId: string): Promise<Agent | undefined>`、`AgentDirectory.exists(orgId: number, agentId: number): Promise<boolean>`、`AgentDirectory.get(orgId: number, agentId: number): Promise<Agent | undefined>`。
- `AgentService.create({ orgId; actorId; name; description?; config? }): Promise<Agent>`、`list(orgId): Promise<Agent[]>`、`patch({ orgId; actorId; publicId; name?; description?; config? }): Promise<Agent>`、`archive({ orgId; actorId; publicId }): Promise<void>`。
- 路由：`GET /v3/agents`（组织成员可列 active 及自己创建的）、`POST /v3/agents`、`PATCH /v3/agents/:id`、`POST /v3/agents/:id/archive`；创建/修改/归档仅 `sys_admin` 或 `created_by` 本人；所有写操作写审计与 Outbox `agent.created/updated/archived`。
- `ChatModuleDeps` 增加可选 `agents?: Resolvable<AgentService>` 或内部总是装配 `AgentService`（使用 context.db）；`onAgentDirectory?: (directory: AgentDirectory) => void` 供 backend 传给 memory/query。

- [ ] **Step 1: Write failing tests**（PG skipIf）：创建/列出/修改/归档；非创建者且非 `sys_admin` 修改 403；归档后 `exists` 仍返回 true 但 `findByPublicId` 仅 active 使用（memory 校验 Agent active）；审计/事件落库；同名冲突 409；响应不暴露内部 id。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/chat exec vitest run tests/agent.test.ts`。
- [ ] **Step 3: Implement** domain/repository/service/directory/routes 与 module 装配，导出 `AgentDirectory`、`AgentService` 及相关类型；backend 注册时收集 `agentDirectory`。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/chat backend/corekg/src/modules.ts && git commit -m "feat(chat): add first-class agent resource"`

### Task 3: 记忆权威写入、版本、去重与遗忘

**Files:**
- Create: `packages/modules/memory/src/application/{ports.ts,memory-write-service.ts}`、`src/infrastructure/postgres-memory.repository.ts`
- Modify: `packages/modules/memory/src/{index.ts,domain/memory.ts}`
- Test: `packages/modules/memory/tests/memory-write.test.ts`

**Interfaces:**
- `MemoryActor { orgId: number; namespaceId: number; userId: number; apiKeyId?: number; agentId?: number; sysRole?: string }`（`namespaceId` 是路由解析后的 Namespace）。
- `MemoryScopeRef { scopeType: MemoryScopeType; userId?: number; agentId?: number; namespaceId?: number }`。
- `MemoryWriteServiceDeps { db: Db; repository: MemoryRepository; catalog?: CatalogServicePort; now?: () => Date }`；注入 `MemoryConflictPort` 可选（默认仓储实现）。
- `MemoryWriteService.write(actor: MemoryActor, input: WriteMemoryInput): Promise<MemoryWriteResult>`：
  - scope 授权：`user` 仅 `subject_user_id=actor.userId`；`user_agent` 需 `actor.agentId` 匹配且 agent active；`agent` 需 `actor.agentId` 匹配且 agent active；`namespace` 需 actor 对 `actor.namespaceId` 有 `write`（路由已验，服务复核 scope 参数）；所有 scope 先确认 actor 对路由 Namespace 有访问（由注入的 `MemoryNamespaceAccess` 回调或路由传入已授权标志）。
  - `confidence < 0.35`：写审计 `memory.write.skipped`，返回 `{ skipped: "low_confidence" }`，不落记忆。
  - 同作用域同 `content_hash` 且 `status='active'`：返回既有记录 `{ deduplicated: true, item }`。
  - 相似冲突（同 scope/type，向量可用时余弦 ≥0.92，否则 `pg_trgm` ≥0.75）：同事务在原 `memory_items` 追加 `memory_versions(version_no+1)`，旧版本置 `superseded`，更新 `memory_items` 当前内容/`current_version_id`/敏感级别/置信度/时间戳。
  - 无冲突：新建 `memory_items` + `memory_versions(version_no=1)`。
  - 敏感级别继承：输入与 provenance 来源最高级别取最大；`sensitivity` 默认 `internal`。
  - 首次为该 Namespace 记忆空间登记目录资产（`CatalogServicePort.registerAsset({assetType:"memory_space", ownerModule:"memory", ownerKey: namespaceId 对应 public key})`，若可用）。
- `MemoryWriteService.correct(actor, publicId, patch): Promise<MemoryItem>`：作用域权限同写入/本人，追加新版本并归档旧版本；`MemoryWriteService.forget(actor, publicId): Promise<void>`：置 `status='forgotten'`、清空/删除 `memory_vectors` 对应行、保留版本/审计（审计不含正文）。
- 仓储方法：`findActiveByHash`、`findSimilarConflict`（vector/profile 或 trigram）、`create`、`appendVersion`、`findByPublicId`、`list`、`recall`、`forget`、`archive`、`listExpirable`。

- [ ] **Step 1: Write failing tests**（PG skipIf）：四作用域创建与跨主体拒绝；低置信度跳过并审计；精确重复不新增版本；trigram 相似 ≥0.75 产生 v2 且旧版本 superseded；敏感级别继承；`correct` 追加版本；`forget` 后不可读且向量投影删除、审计无正文；并发同内容写入只留一条 active（唯一索引/事务处理）。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/memory exec vitest run tests/memory-write.test.ts`。
- [ ] **Step 3: Implement** Repository（Kysely/SQL）、`MemoryWriteService`、作用域解析 helper、审计与 Outbox `memory.item.written/corrected/forgotten`（仅 ids、scope、type、hash、version）。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/memory && git commit -m "feat(memory): add versioned memory write and forget"`

### Task 4: 记忆召回、API 路由与装配

**Files:**
- Create: `packages/modules/memory/src/application/memory-recall-service.ts`、`src/infrastructure/postgres-memory-search.ts`、`src/interfaces/memory.routes.ts`、`src/module.ts`
- Modify: `packages/modules/memory/src/{index.ts,application/ports.ts}`, `packages/modules/memory/src/application/memory-write-service.ts`（暴露 list/export）
- Modify: `backend/corekg/src/modules.ts`
- Test: `packages/modules/memory/tests/memory-recall.test.ts`、`memory-routes.test.ts`

**Interfaces:**
- `MemoryRecallService.recall(actor, input: { query; scopes?: MemoryScopeType[]; agentId?: number; topK?: number }): Promise<MemoryRecallResult>`：
  - 排序优先级 `user_agent > user > agent > namespace`；显式 `scopes` 时按指定顺序/集合；
  - 先作用域与 `SensitivityGate.readScope` 过滤（SQL 带 namespace_ids/scope/subject/sensitivity 条件），再 `content_tsv` 关键词 + `pg_trgm` + 可选向量混合，最后按 `importance*confidence*recency*access` 重排；返回每条 scope/source/confidence/provenance；
  - 向量候选必须回表校验状态/权限；跨 Namespace 只返回 actor 可读 Namespace；每次都更新 `last_accessed_at/access_count`（采样或同步更新均可）。
- `MemoryWriteService.list(actor, filter: { scopeType?; memoryType?; limit; offset })` 与 `export(actor, filter)` 复用同样权限下推，导出返回 JSON 数组（不含内部 id），写审计 `memory.exported`。
- 路由（挂 `/v3/namespaces/:ns/memory`）：`GET /items`、`POST /items`、`POST /recall`、`GET /export`、`PATCH /items/:id`、`DELETE /items/:id`；统一认证 → 解析 `:ns` → 按读写校验 Namespace ACL → 解析可选 `agent_id` 为 active Agent → 调服务；写需 `write`，读需 `read`，敏感级别通过 `SensitivityGate`。
- `createMemoryModule(deps: { authenticator; spaces; authorizer; sensitivity; agentDirectory; catalog?; embedding?; gate? })`；backend/corekg 注册并保证 `chat` 的 `AgentDirectory` 已注入（模块对象可传 resolver/onAgentDirectory 两阶段引用，参照现有 `modelGateway` holder）。

- [ ] **Step 1: Write failing tests**：召回作用域优先级；无 `agent_id` 访问 `user_agent/agent` 拒绝；越权用户访问他人记忆 404/403；`confidential` 无 write 不返回、`restricted` 非 admin 不返回；`forgotten/superseded`（旧版本）不返回；路由测试（PG skipIf + fake auth）覆盖 CRUD、导出审计、响应无内部 id、Namespace ACL 先于个人数据；无向量扩展时仍返回词法结果并带 `degraded:["vector_unavailable"]`。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/memory exec vitest run tests/memory-recall.test.ts tests/memory-routes.test.ts`。
- [ ] **Step 3: Implement** 搜索仓储（SQL 计算 trigram/tsv/可选 vector、权限下推）、召回服务、路由、module 与 backend 装配；从 `packages/modules/memory/src/index.ts` 导出路由/服务与 `MemoryRecallPort`（供阶段 4 查询适配器使用）。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/memory backend/corekg/src/modules.ts && git commit -m "feat(memory): add scoped recall and memory API"`

### Task 5: 对话完成后的异步自动提取

**Files:**
- Create: `packages/modules/memory/src/application/memory-extraction-service.ts`、`src/application/memory-enqueuer.ts`
- Modify: `packages/modules/chat/src/application/chat-service.ts`、`packages/modules/chat/src/module.ts`、`backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/memory/tests/memory-extraction.test.ts`、`packages/modules/chat/tests/memory-hook.test.ts`

**Interfaces:**
- `MEMORY_QUEUE = "memory"`、`MEMORY_EXTRACT_JOB_TYPE = "memory_extract"`。
- `ChatServiceDeps.onTurnCompleted?: (event: { orgId; namespaceId; userId; sessionId; userMessageId; assistantMessageId; question; answer }) => Promise<void> | void`；在持久化 completed assistant 消息后、响应返回前**fire-and-forget 调用并捕获错误**（记录日志，不让对话失败）；`namespaceId` 取 `session.namespaceIds[0] ?? 0`。
- `MemoryExtractor` Port：`extract(input: { orgId; namespaceId; userId; question; answer; userMessageId; assistantMessageId }): Promise<ExtractedMemory[]>`；默认实现 `ConversationEpisodeExtractor` 生成一条 `episodic` 记忆：content 为问答摘要（截断至 2000 字符）、`provenance={message_ids:[...], session_id}`、confidence 0.6、importance 0.4、sensitivity 继承（默认 internal）。
- `MemoryEnqueuer.submit(event): Promise<void>` 用 `PostgresJobQueue.submit`，`queue=MEMORY_QUEUE`、`jobType=MEMORY_EXTRACT_JOB_TYPE`、`idempotencyKey=memory:extract:{assistantMessageId}`、`maxAttempts=3`。
- `MemoryExtractionService.extractConversation(payload)` 调 extractor 并通过 `MemoryWriteService.write` 写入（默认 `user` scope，若 payload 带 `agentId` 且 active 则写 `user_agent`）。
- Worker `handlers` 注册 `[MEMORY_EXTRACT_JOB_TYPE]`；`main.ts` 默认 `JOB_QUEUES` 增加 `memory`。

- [ ] **Step 1: Write failing tests**：chat 完成一轮后 hook 被调用一次且 hook 抛错时响应仍成功；enqueuer 相同 `assistantMessageId` 只创建一个 job；extraction 任务写一条 episodic 记忆且 provenance 引用消息 id；重复执行同一 job 因 hash/幂等不产生重复 active 记忆；提取失败可抛错供队列重试。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/memory exec vitest run tests/memory-extraction.test.ts && pnpm --filter @corekg/chat exec vitest run tests/memory-hook.test.ts`。
- [ ] **Step 3: Implement** enqueuer、extractor 默认实现、extraction service、chat hook 与 module 注入（backend/chat module 传 onTurnCompleted -> enqueuer）、worker handler 与队列配置。
- [ ] **Step 4: Run tests:** 同 Step 2 命令 + `pnpm --filter @corekg/workers exec vitest run`（无测试则 typecheck），全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/memory packages/modules/chat backend/workers/ts && git commit -m "feat(memory): auto-extract episodic memory after chat turns"`

### Task 6: 记忆压缩、衰减与保留执行

**Files:**
- Create: `packages/modules/memory/src/application/memory-compaction-service.ts`
- Modify: `packages/modules/memory/src/{index.ts,application/ports.ts}`, `backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/memory/tests/memory-compaction.test.ts`

**Interfaces:**
- 常量 `MEMORY_COMPACTION_JOB_TYPE = "memory_compaction"`，队列复用阶段 1 `maintenance`。
- `MemoryCompactionService.run(input: { orgId?: number; now?: Date; limit?: number }): Promise<{ summarized: number; decayed: number; archived: number; forgotten: number }>`：
  - 对过旧（按 `CatalogServicePort.resolveRetention` 解析 `memory_episodic` 等保留期）或低重要度的 `episodic` 记忆按 `(scope_type, subject, namespace_id)` 合并为 `summary` 记忆，写 `memory_versions` 与 provenance 引用被合并 ids；被合并项 `status='superseded'`、`superseded_by_id=summary.id`；
  - 对长期未访问记忆按重要度/时间衰减（降低 importance/confidence），低于阈值归档 `archived`；语义/程序记忆不因时间被错误合并；
  - 到期且 `delete_mode='soft_then_purge'` 的 `semantic/episodic/procedural/summary/shared` 走 `forgotten` 并删除向量投影；`tombstone_only` 只归档/保留。
- `createMemoryCompactionHandler(deps)` 返回 `JobHandler`，payload `{ orgId?; now?; limit? }`；worker `handlers` 注册。

- [ ] **Step 1: Write failing tests**（PG skipIf）：多条同作用域旧 episodic 合并为一条 summary，旧项 `superseded` 且 `superseded_by_id` 指向 summary；semantic 不被错误合并；长期未访问低价值项归档；保留策略过期触发 forget 且向量投影清理；重复执行不重复合并；对象/向量清理失败可重试；handler 调用 service。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/memory exec vitest run tests/memory-compaction.test.ts`。
- [ ] **Step 3: Implement** compaction service 与 handler，导出并注册到 worker；事务内状态变更 + 审计/Outbox，向量清理幂等。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/memory backend/workers/ts && git commit -m "feat(memory): add retention compaction and decay job"`

### Task 7: Embedding 多版本投影与后台重建

**Files:**
- Create: `packages/modules/memory/src/application/memory-embedding-service.ts`、`src/infrastructure/postgres-memory-vector.repository.ts`
- Modify: `packages/modules/memory/src/{index.ts,application/ports.ts,module.ts}`, `backend/corekg/src/modules.ts`, `backend/workers/ts/src/{handlers,main}.ts`
- Test: `packages/modules/memory/tests/memory-embedding.test.ts`

**Interfaces:**
- 常量 `MEMORY_REEMBED_JOB_TYPE = "memory_reembed"`（队列 `memory`）。
- `MemoryEmbeddingGateway` Port：`primaryProfile(orgId: number): Promise<{ id: number; dimensions: number } | undefined>`、`embed(orgId: number, texts: string[]): Promise<number[][]>`（由 backend 用 model-gateway 适配，参照 passage `EmbeddingGateway` 结构）。
- `MemoryEmbeddingService.writeVectors(input: { orgId; memoryId: number; memoryVersionId: number; profileId: number; embedding: number[] }): Promise<void>`（幂等 upsert，向量扩展不可用时不抛错并返回 skipped）；`rebuild(input: { orgId: number; profileId: number; batchSize?: number }): Promise<{ embedded: number; skipped: number; done: boolean }>` 按 active primary 记忆版本分批生成并写入该 profile，重复调用直到 `done`；`recallVector(input: { actor; query: string; profileId?: number })` 供召回（默认 primaryProfile id，旧 profile 仍可按显式 id 查询）。
- `createMemoryReembedHandler(deps)` 调 `rebuild` 循环至 done 或达到 20 批；worker 注册；backend 注入 gateway。
- 记忆写入成功后若 gateway/profile/vector 可用则写 `memory_vectors`，失败只记录降级不阻塞写入。

- [ ] **Step 1: Write failing tests**：无 `vector` 扩展时 `writeVectors/rebuild` 返回 skipped 且不抛；隐藏 PGVECTOR 可用测试用 `describe.skipIf(!vectorAvailable)`：同记忆两个 profile 向量并存、`recallVector` 按 profile 隔离、rebuild 幂等、新 profile 不影响旧 profile、forgotten 后重建不生成向量。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/memory exec vitest run tests/memory-embedding.test.ts`。
- [ ] **Step 3: Implement** gateway port、vector repository、embedding service、handler、module/backend/worker 装配；召回使用 primary profile，未配置/不可用降级到词法。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/memory backend/corekg/src/modules.ts backend/workers/ts && git commit -m "feat(memory): add versioned embedding projection and rebuild"`

### Task 8: 文档收口与全量检查

**Files:**
- Modify: `docs/design/V3_0_模块索引.md`、根 `AGENTS.md`（补充 memory 包与 `v3.4_0002`、worker 队列 `memory`/`maintenance`）
- Test: 复用前序测试。

- [ ] **Step 1: Update docs**（不覆盖用户未提交的其他文档改动）。
- [ ] **Step 2: Run full checks:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build`；预期全部 PASS（无 `TEST_DATABASE_URL` 时 DB 用例 skip，PGVECTOR 用例按扩展跳过）。
- [ ] **Step 3: Commit:** `git add docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "docs(memory): document agent memory module"`

## Self-Review

- 覆盖设计 §6.3 表、§10.1 四作用域与授权、§10.2 去重/冲突/版本/抓取、§10.3 召回/压缩/遗忘/向量演进；验收标准中记忆相关项均有测试任务对应。
- 类型一致性：`MemoryWriteService`/`MemoryRecallService`/`CatalogServicePort`/`SensitivityGate` 命名在任务间一致；阶段 4 只需消费 `MemoryRecallPort` 与 `AgentDirectory`。
