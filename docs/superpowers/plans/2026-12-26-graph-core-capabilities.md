# InsGraph 核心功能补齐 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按 v3 蓝图交付 InsGraph 的 P0 安全加固与阶段 0–4 语义底座/治理闭环/本体抽取/知识消费/高级运营能力。

**Architecture:** 以阶段为交付门：P0 先建立 `AuthorizedGraphReadContext` 与统一 `ReadFilter` 下推；阶段 0 新增本体家族/不可变版本/EOV 绑定、逻辑 key、`EntityOperationService`、修订/Outbox 基础 Port；后续阶段只复用这些 Port，不各自补语义。业务代码落 `packages/modules/{permission,semantic,extraction,curation,retrieval}`，迁移 forward-only，契约先行，前端只消费 contracts。

**Tech Stack:** TypeScript strict、Fastify、Kysely/PostgreSQL、Zod contracts、Vitest、pnpm/turbo。

**Spec:** `docs/superpowers/specs/2026-12-26-graph-core-capabilities-design.md`（配套：`2026-12-26-graph-core-capabilities-revision-tasks.md`、`2026-12-26-graph-core-capabilities-design-change-report.md`）

## Global Constraints

- 不新增第二套存储/索引/事件通道；图谱表为权威，向量/关键词索引为派生数据。
- 业务代码只进 `packages/modules/<context>` 四层结构；`backend/*` 只装配；外部只从各包 `src/index.ts` 导入。
- `public_id` 是唯一对外标识；内部 bigint 不进 API/事件/日志；新表带 `org_id`、`namespace_id`（或可推导父外键）与 `(namespace_id, status)` 索引。
- 迁移放 `database/migrations/`，只增不改，按 `docs/contributing/migration-spec.md` 执行 Expand → Migrate → Contract。
- 所有受保护读写必须显式携带服务端授权层构造的 `AuthorizedGraphReadContext`（opaque/branded，业务调用方不可构造）；ACL 必须在数据库查询/聚合/计数/重排/答案生成前生效。
- 原始 Merge/Split 单事务整体原子提交；仅反向恢复允许部分成功。操作业务内容/变更集不可变，生命周期投影受约束更新；无 `failed` 状态。
- Entity 强制不变量：`status='merged' ⇔ merged_into IS NOT NULL`；`deprecated` 不表示合并。
- EOV 与绑定历史不可变；被 EOV 引用的 `ontology_version` 内容（含子表）发布后永久不可改删；`archived` 只禁止新增成员引用，不破坏历史引用。
- 索引/缓存/异步任务必须复核权限与版本；不承诺 LLM 确定性重放，只承诺可审计复现（保存真实输入与实际输出）。
- 新路由先改 `packages/contracts`，再重新生成客户端/SDK；事件先登记 `packages/contracts/src/events/registry.ts` 与 `V3_1.6_事件.md`。
- 每阶段合并前执行 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`（或 `make check`）；连接真实 PG 的测试用 `TEST_DATABASE_URL` 守卫，缺环境 skip。
- 全局非目标：不做完整双时态回放、自动发布/自动合并与 GraphRAG 仅阶段 4、不接 AGE/Nebula/Neo4j、不引入跨 Namespace 资源共享。

## Review Focus

- **授权能力可伪造**：业务代码用普通对象字面量模拟 `AuthorizedGraphReadContext`、传任意 `ReadFilter` 或跨 Namespace 复用，必须 fail-closed 拒绝而非仅靠 TS 类型；测试放 P0 Task 1。
- **不可见对象的间接推断**：节点可直接读但邻居/路径/计数/子图截断/证据摘要泄漏 restricted 对象或无权证据，结果与计数都必须一致隐藏；测试放 P0 Task 2。
- **归档后历史 EOV 漂移**：版本转 `archived` 后被触发器/外键失败或内容被改写导致历史解析变化；测试放阶段 0 Task 1/2。
- **部分撤销重试不满足前置条件**：冲突表象消失但版本已变/存在后续操作时被直接恢复；已 restored 项重复递增版本；测试放阶段 0 Task 4。
- **索引版本漂移与 ACL 后置**：旧索引覆盖新版本、一致性窗口内旧索引被召回、ACL 在聚合/计数/rerank 之后才过滤；测试放阶段 3 Task 3。

## File Structure

- `packages/modules/permission/src/{application/authorized-graph-read.ts,infrastructure/postgres-read-filter.ts,index.ts}`：可信授权能力与 SQL 下推。
- `packages/modules/semantic/src/{domain/effective-ontology.ts,domain/entity-operations.ts,domain/revisions.ts,application/ontology-resolver.ts,application/eov-binding-service.ts,application/entity-operation-service.ts,application/entity-revision-store.ts,infrastructure/postgres-*.ts,interfaces/*.routes.ts,module.ts,index.ts}`：阶段 0–3 图谱能力。
- `packages/modules/extraction/src/{application/extraction-run-service.ts,application/candidate-service.ts,domain/extraction.ts,infrastructure/*,interfaces/*.routes.ts,module.ts}`：阶段 2 抽取闭环。
- `packages/modules/curation/src/{application/publish-record-service.ts,application/curation-service.ts,interfaces/*}`：阶段 2 发布/审核。
- `packages/modules/retrieval/src/{application/graph-retriever.ts,application/retrieval-service.ts}` 与 `package.json`：阶段 3 统一检索（`GraphSearchPort` 定义在 `@corekg/semantic`）。
- `packages/contracts/src/{api/graph-core.ts,events/registry.ts}`：DTO 与事件 schema。
- `database/migrations/v3.6_0001__p0_graph_acl.sql` 起按阶段编号；`backend/corekg/src/modules.ts`、`backend/workers/ts/src/{handlers,main}.ts` 只装配。
- `frontend/web/src/**` 按现有路由与交互规范接入，不在模块内复制业务规则。

---

## 阶段 P0：安全加固（先于阶段 1 验收）

### Task P0.1: `AuthorizedGraphReadContext` 可信授权能力

**Files:**
- Create: `packages/modules/permission/src/application/authorized-graph-read.ts`
- Modify: `packages/modules/permission/src/index.ts`（semantic 查询面接入与契约由 P0.2 完成）
- Test: `packages/modules/permission/tests/authorized-graph-read.test.ts`

**Interfaces:**
- Produces: `type AuthorizedGraphReadContext = { readonly __brand: "AuthorizedGraphReadContext" } & { readonly namespaceId: Id; readonly caller: AuthenticatedCaller; ... }`（仅 `@corekg/permission` 内构造，构造函数不导出）；`interface GraphReadContextAuthority { issue(input: { caller: AuthenticatedCaller; namespaceId: Id; resourceTypes: ResourceType[] }): Promise<AuthorizedGraphReadContext>; verify(ctx: unknown, expected: { orgId: Id; namespaceId: Id }): ReadFilter; }`；`createGraphReadContextAuthority(deps: { readFilter: ReadFilter; authorize: Authorizer }): GraphReadContextAuthority`。
- `verify` 对缺失/伪造/跨 Namespace/权限版本失配抛 `AppError("permission_denied", 403, "graph_read_context_invalid")`，返回内部 `ReadFilter` 实例；`ReadFilter` 不在公开接口由调用方传入。

- [ ] **Step 1: Write failing tests** `authorized-graph-read.test.ts`：用 `createGraphReadContextAuthority` 签发后可 `verify`；普通对象字面量、`Object.create({})`、`caller` 篡改、跨 Namespace、`expected.orgId` 不符全部 403；`readFilter` 类型不出现在构造参数公开签名（type test）。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/permission exec vitest run tests/authorized-graph-read.test.ts`；预期导出缺失。
- [ ] **Step 3: Implement** 用模块私有 `WeakMap<object, {orgId;namespaceId;caller;readFilter;permissionVersion}>` 保存真实上下文，公开类型声明唯一 symbol brand 且构造函数不导出；`issue` 调用 `authorizer.require(...)` 校验 Namespace 读权限后存 WeakMap；`verify` 只查 WeakMap 并核对 org/namespace/当前授权结果（权限版本变化时重新校验）。从 `permission/index.ts` 只导出类型与 authority 工厂。
- [ ] **Step 4: Run test to verify it passes:** 同 Step 2 命令 PASS。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(permission): add trusted graph read context capability"`

### Task P0.2: P0 图谱查询 ACL 下推、证据权限与异步任务复核

**Files:**
- Create: `database/migrations/v3.6_0001__p0_graph_acl.sql`（仅在缺索引/约束时）
- Modify: `packages/modules/semantic/src/{application/graph-query-service.ts,application/graph-chat-reader.ts,application/graph-ports.ts,infrastructure/postgres-graph-query.repository.ts,infrastructure/postgres-graph.repository.ts,interfaces/graph-query.routes.ts,interfaces/graph.routes.ts,module.ts}`、`packages/modules/evidence/src/**`（如需）、`backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/semantic/tests/p0-graph-acl.test.ts`, `packages/modules/semantic/tests/p0-indirect-leak.test.ts`, `packages/workers-tests` 或 worker 对应测试文件

**Interfaces:**
- Consumes: `GraphReadContextAuthority.verify` 返回 `ReadFilter`。
- `GraphQueryService`、`GraphChatReader` 与所有新查询面改为接收 `AuthorizedGraphReadContext`；Port 在 `GraphQueryRepository` 查询参数中只接受 `ReadFilter`（由 service 验证后注入），不暴露原始 `caller` 过滤参数。

- [ ] **Step 1: Write failing tests**：`restricted`/显式 deny 的节点、关系、事实、事件不出现在节点详情/邻居/路径/子图/计数；间接泄漏覆盖“可见节点连接到不可见邻居”“子图截断计数”“路径数组中转节点”“搜索命中计数”；证据 ACL 分别校验文档/Passage/证据；异步任务被取消权限后执行抛 403/停止。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/semantic exec vitest run tests/p0-graph-acl.test.ts tests/p0-indirect-leak.test.ts`；预期接口签名或过滤断言失败。
- [ ] **Step 3: Implement** 所有 SQL 在 `WHERE`/`JOIN` 前应用 `readFilter.readableSql("entity"|"relation"|"fact"|"evidence", caller, alias)` 与 `visibility='restricted'` 条件；递归 CTE 路径按节点过滤且防环、`statement_timeout`；计数用同过滤 SQL；证据查询走证据自身授权；`semantic.graph` 插件停用门控覆盖写路径与新任务；worker 消费前复核 Namespace/插件/资源当前可访问性。若查询存储或索引缺少必要 `(namespace_id,status)`/ACL 关联索引，补迁移索引。
- [ ] **Step 4: Run tests:** 同 Step 2；预期 PASS。运行 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 作为 P0 门禁。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): enforce graph read ACL and task permission recheck"`

---

## 阶段 0：语义底座

### Task 0.1: 本体家族、不可变版本与 EOV 迁移

**Files:**
- Create: `database/migrations/v3.6_0002__create_ontology_foundation.sql`, `database/migrations/v3.6_0003__create_entity_operations.sql`, `packages/modules/semantic/src/domain/effective-ontology.ts`, `packages/modules/semantic/src/domain/entity-operations.ts`
- Modify: `packages/modules/semantic/src/domain/ontology.ts`, `packages/modules/semantic/src/index.ts`
- Test: `packages/modules/semantic/tests/ontology-foundation-migration.test.ts`

**Interfaces:**
- 迁移严格按蓝图 §7 阶段 0：`ontology_families`、`ontology_effective_versions`、`ontology_effective_version_members`、`graph_ontology_binding_events`、`knowledge_graphs.ontology_binding_id`、`ontologies.ontology_family_id/version/parent_family_id/description/published_at/created_by`、`ontology_classes.class_key`、`ontology_properties.property_key/is_identifier`、`ontology_relations.relation_key/match_weight/excludes_matching`、`ontology_rules.expr_json`、同家族唯一 published 部分索引、行业种子本体；`entities/relations/facts/events/candidates/extraction_runs.effective_ontology_version_id`、`entities.class_key`、`relations.relation_key`、`facts.property_key/property_id`；`entity_operations`、`entity_operation_changes`；旧实体状态归一化与 merged 双向约束。
- 约束要点：EOV/member/binding 行禁止 UPDATE/DELETE；member 插入时目标必须当前 `published` 且非 draft；目标版本归档不改写历史成员；已发布/归档本体版本及其子表禁止改删；`ontologies.parent_family_id` 引用 `ontology_families(id)`；`entity_operations.status IN ('completed','reverted','partially_reverted')`、变更集 `revert_status IN ('pending','restored','conflict')`。

- [ ] **Step 1: Write failing migration tests**（`TEST_DATABASE_URL` skipIf）：从空库跑全部迁移；创建 family/version/published EOV/member 成功；向 member 插入 draft 版本失败；publish 新版本把旧版本置 archived 后仍可读取旧 member 并解析旧 EOV；尝试修改/删除 archived 版本或其类/属性/关系行失败；尝试修改/删除 EOV/member/binding 失败；`parent_family_id` 存 version id 被 FK 拒绝；实体 `merged_into` 非空但 `status='deprecated'` 被 CHECK 拒绝；旧 `published`/merged 行回填后符合约束。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/semantic exec vitest run tests/ontology-foundation-migration.test.ts`；预期表/对象不存在。
- [ ] **Step 3: Implement** 按 `docs/contributing/migration-spec.md` 写迁移（先 Expand 加列/表/回填函数，再在迁移末尾建触发器/约束；不修改既有迁移）；使用数据库触发器（`RAISE EXCEPTION`）约束成员插入资格与不可变表/发布内容，触发器只校验 INSERT 时状态、不持续要求历史 member 目标 `published`；实体状态回填后加 `CHECK ((status='merged') = (merged_into IS NOT NULL))`。domain 增加 EOV/操作类型与状态联合导出。
- [ ] **Step 4: Run test to verify it passes:** 同 Step 2 命令 PASS。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add ontology family, EOV and entity operation foundation"`

### Task 0.2: `OntologyResolverPort` 逻辑 key 解析与继承

**Files:**
- Create: `packages/modules/semantic/src/application/ontology-resolver.ts`, `packages/modules/semantic/src/infrastructure/postgres-ontology-resolver.ts`
- Modify: `packages/modules/semantic/src/application/{ports.ts,ontology-service.ts,graph-ontology-service.ts}`, `packages/modules/semantic/src/index.ts`
- Test: `packages/modules/semantic/tests/ontology-resolver.test.ts`

**Interfaces:**
- Produces: `interface OntologyResolverPort { resolveEffective(graphId: Id): Promise<EffectiveOntologyView>; resolveClass(input: { graphId: Id; eovId?: Id; classKey: string }): Promise<ResolvedClass | undefined>; resolveProperty(input: { graphId: Id; classKey: string; propertyKey: string }): Promise<ResolvedProperty | undefined>; resolveRelation(input: { graphId: Id; relationKey: string }): Promise<ResolvedRelation | undefined>; validateClassValue(input: { graphId: Id; classKey: string; properties: Record<string, unknown> }): Promise<ValidationResult>; }`；`EffectiveOntologyView { eovId: Id; contentHash: string; resolvedView: unknown }`。
- 解析规则：沿 `parent_family_id` 父链按 key 合并，子层可新增/收紧必填/enum 子集，不可改类型/放宽/删除继承项；冲突抛 `AppError("ontology_conflict", 422, ...)`；来源追踪含 layer/family/version。

- [ ] **Step 1: Write failing tests**：三层平台/行业/客户本体按 key 继承并返回每项来源；重命名只改 `name` 不改 key，按 key 解析仍命中；同名不同 key 是两项；子层放宽 `required=false` 或扩大 enum、改类型、删除继承项被拒；父本体发布新版本后，已绑定图谱的 EOV 解析结果不变；按 EOV 解析能读到已归档成员版本。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/semantic exec vitest run tests/ontology-resolver.test.ts`。
- [ ] **Step 3: Implement** domain 层做纯合并/收紧校验，Postgres 仓储按 EOV `resolved_view` + 成员版本读取；历史对象可传 `eovId` 解析指定 EOV；当前绑定由图谱当前 `ontology_binding_id` 提供。更新旧 `OntologyService` 读取路径通过 resolver 解析业务校验，不再按 `name` 找跨版本定义。
- [ ] **Step 4: Run test:** 同 Step 2 PASS。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): resolve effective ontology by logical keys"`

### Task 0.3: `EffectiveOntologyBindingPort` EOV 生成、升级预览/接受/回滚

**Files:**
- Create: `packages/modules/semantic/src/application/eov-binding-service.ts`, `packages/modules/semantic/src/application/graph-binding-ports.ts`, `packages/modules/semantic/src/infrastructure/postgres-eov-binding.repository.ts`, `packages/modules/semantic/src/interfaces/ontology-binding.routes.ts`
- Modify: `packages/modules/semantic/src/module.ts`, `packages/modules/semantic/src/index.ts`, `packages/modules/semantic/src/application/graph-service.ts`, `packages/contracts/src/api/*.ts`, `packages/contracts/src/index.ts`
- Test: `packages/modules/semantic/tests/eov-binding.test.ts`, `packages/modules/semantic/tests/eov-routes.test.ts`

**Interfaces:**
- Produces: `interface EffectiveOntologyBindingPort { current(graphId: Id): Promise<Id>; previewUpgrade(graphId: Id): Promise<UpgradeImpact>; acceptUpgrade(input: { graphId: Id; actorId: Id }): Promise<{ eovId: Id; bindingEventId: Id }>; rollback(input: { graphId: Id; targetEovPublicId: string; actorId: Id }): Promise<{ eovId: Id; bindingEventId: Id }>; }`；`GET/POST /v3/graphs/:id/ontology-upgrades`（按蓝图 §6.1 路由表）。
- 每次 `publish`/local bump/accept/rollback 同事务写新 EOV + `graph_ontology_binding_events`，旧 EOV/事件不可改删；回滚只把绑定指回历史 EOV；有阻塞破坏时升级 409 并返回影响报告。

- [ ] **Step 1: Write failing tests**：新建图谱/写入本地 Tag/Edge 生成首个/新 EOV 与 `change_kind=initial|local_change` 绑定事件；父本体发布不改变当前绑定；`previewUpgrade` 返回受影响对象与阻塞项；有阻塞项 `acceptUpgrade` 409；接受升级生成新 EOV 与 `upgrade` 事件；回滚生成 `rollback` 事件并指向此前 EOV，历史 EOV/升级记录行未变；跨图谱/不存在 EOV 404/409；路由校验权限与 public_id 输出。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/semantic exec vitest run tests/eov-binding.test.ts tests/eov-routes.test.ts`。
- [ ] **Step 3: Implement** application service 单事务完成 EOV 构建/哈希/成员锁定/绑定更新/Outbox；路由注册到 semantic module；旧对象写入/修改走当前绑定 EOV 校验并写 `effective_ontology_version_id`；本地 Tag/Edge bump 改为同事务生成 EOV。
- [ ] **Step 4: Run tests:** 同 Step 2 PASS。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add immutable EOV binding and upgrade rollback"`

### Task 0.4: `EntityOperationService` 原子合并/拆分与条件恢复

**Files:**
- Create: `packages/modules/semantic/src/application/entity-operation-service.ts`, `packages/modules/semantic/src/application/entity-operation-ports.ts`, `packages/modules/semantic/src/infrastructure/postgres-entity-operation.repository.ts`, `packages/modules/semantic/src/interfaces/entity-operation.routes.ts`
- Modify: `packages/modules/semantic/src/{application/resolution-service.ts,application/graph-ports.ts,module.ts,index.ts}`, `packages/contracts/src/api/*.ts`
- Test: `packages/modules/semantic/tests/entity-operation.test.ts`, `packages/modules/semantic/tests/entity-operation-revert.test.ts`

**Interfaces:**
- Produces: `class EntityOperationService { merge(input: MergeInput): Promise<EntityOperationResult>; split(input: SplitInput): Promise<EntityOperationResult>; revert(input: { operationPublicId: string; idempotencyKey: string; actorId: Id; reason: string }): Promise<RevertResult>; }`；`EntityOperationResult { operationPublicId: string; canonicalPublicId?: string; affected: Array<{ targetType: TargetType; targetPublicId: string; action: ChangeAction }> }`；`RevertResult { operationStatus: "reverted" | "partially_reverted"; restored: TargetRef[]; conflicts: Array<{ target: TargetRef; diff: unknown }> }`。
- 锁顺序固定 `entity → relation → fact → event → alias → evidence_link` + 同类型 `target_id` 升序；请求带 `idempotency_key`；原始 merge/split 单事务全成或全败；`revert` 生成新反向操作，首次 `reverses_operation_id=原操作`、`retry_of_operation_id=NULL`；重试 `reverses_operation_id=原操作`、`retry_of_operation_id=上次反向操作`。

- [ ] **Step 1: Write failing tests**：合并重指关系/事实/事件/别名/证据并记录完整 before/after 与版本；被合并实体 `status='merged'` 且 `merged_into` 非空，`deprecated` 实体不参与合并；原始合并中途失败（注入 repo 失败）整笔回滚且无 operation/changes/半合并；合并→改部分对象→撤销：未改项恢复原状态/merged_into/证据/别名，改项 `conflict` 且不覆盖；`restored` 重试幂等不增版本；冲突表象消失但版本已变仍保持 conflict 不恢复；冲突消除且通过完整前置校验才恢复；每次重试新增反向操作并保留原始关联；同 `idempotency_key` 重试不重复操作/变更集；并发修改下不覆盖（409 或冲突）；死锁重试同 key 幂等；历史遗留无变更集合并撤销 409 `operation_not_revertable`。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/semantic exec vitest run tests/entity-operation.test.ts tests/entity-operation-revert.test.ts`。
- [ ] **Step 3: Implement** domain 状态/前置条件校验 + application 单事务编排 + 仓储行锁/乐观版本/锁排序/超时/有限死锁重试/幂等键唯一；`entity_operation_changes` before/after 不可变，只允许受约束更新生命周期投影；`revert_status` 按对象独立；写 Outbox `entity.merged`/`entity.updated` 等事件；`ResolutionService.merge/split` 委托该服务，保留旧路由兼容。
- [ ] **Step 4: Run tests:** 同 Step 2 PASS。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add atomic entity operations and conditional revert"`

### Task 0.5: 修订写入抽象、当前认知基础与 Outbox 事件契约

**Files:**
- Create: `packages/modules/semantic/src/application/entity-revision-store.ts`, `packages/modules/semantic/src/domain/revisions.ts`, `packages/modules/semantic/src/application/graph-event-publisher.ts`
- Modify: `packages/contracts/src/events/registry.ts`, `packages/modules/semantic/src/{index.ts,module.ts}`, `packages/modules/semantic/src/infrastructure/postgres-{fact,event}.repository.ts`, `docs/design/V3_1.6_事件.md`
- Test: `packages/modules/semantic/tests/entity-revision-store.test.ts`, `packages/contracts/tests/graph-events.test.ts`

**Interfaces:**
- Produces: `interface EntityRevisionStorePort { appendRevision(trx: Transaction<Database>, input: AppendRevisionInput): Promise<RevisionRecord>; current(input: { orgId: Id; entityId: Id; kind: "fact" | "event"; at: string }): Promise<RevisionRecord[]>; asOf(input: { orgId: Id; entityId: Id; asOf?: string; recordedAsOf?: string }): Promise<RevisionRecord[]>; }`；`AppendRevisionInput { orgId; namespaceId; targetType: "fact"|"event"; targetId: Id; effectiveFrom: string; effectiveTo?: string | null; value: unknown; changeKind: "publish"|"update"|"deprecate"|"restore"|"conflict_mark"; actorId: Id; eovId: Id; idempotencyKey?: string }`。
- `GraphEventPublisher.publish(trx, event)` 复用 `PostgresOutboxWriter`，业务写入与 Outbox 同事务；同事务重复调用按幂等键/事件 ID 不重发。
- 本阶段先交付 Port 契约、纯领域半开区间/交集校验与事务性 Outbox 封装；`fact_revisions`/`event_revisions` 表与完整仓储在阶段 1 Task 4 落地并接入该 Port（避免阶段 0 建无行为表）。

- [ ] **Step 1: Write failing tests**：契约测试验证 `ontology.updated`（带 `effective_ontology_version_id`/binding/change_kind）、`fact.updated`、`event.created/updated/deprecated`、`graph.publish_policy.updated`（阶段 4 定义兼容）schema 与样例；Outbox 写入与业务写入同事务（回滚则无事件）；`[start,end)` 边界与双参数交集纯函数正确；fake revision store 满足 Port 的追加/当前认知/as_of/recorded_as_of 契约测试；Outbox 事件重复投递消费端幂等键生效。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/contracts exec vitest run tests/graph-events.test.ts && pnpm --filter @corekg/semantic exec vitest run tests/entity-revision-store.test.ts`。
- [ ] **Step 3: Implement** 领域修订/区间纯函数、`GraphEventPublisher` 封装、contracts 事件 schema 与样例、`EntityRevisionStore` 抽象与内存/事务契约测试；更新 `V3_1.6_事件.md` 登记表。
- [ ] **Step 4: Run tests:** 同 Step 2 PASS；运行 `make check` 作为阶段 0 门禁，核对阶段交付契约：`OntologyResolverPort`、`EffectiveOntologyBindingPort`、`EntityOperationService`、`EntityRevisionStorePort`、Outbox 发布接口均公开可注入且有接口测试。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add revision store port and graph event contracts"`

---

## 阶段 1：知识治理闭环

### Task 1.1: 别名管理 API

**Files:**
- Modify: `packages/modules/semantic/src/application/entity-service.ts`, `packages/modules/semantic/src/infrastructure/postgres-entity.repository.ts`, `packages/modules/semantic/src/interfaces/entity.routes.ts`, `packages/contracts/src/api/*.ts`
- Test: `packages/modules/semantic/tests/entity-alias.test.ts`

**Interfaces:** `EntityService.addAlias/removeAlias/listAliases`；`GET/POST/DELETE /v3/entities/:id/aliases`；别名 `source: manual|extraction|merge`；归一化唯一冲突返回 409 `alias_conflict` 带占用方 public_id；别名写 Outbox。

- [ ] **Step 1: Write failing tests** for add/list/delete、normalized conflict、source 枚举、merged entity 别名迁移语义、权限错误。
- [ ] **Step 2: Run test to verify fail:** `pnpm --filter @corekg/semantic exec vitest run tests/entity-alias.test.ts`。
- [ ] **Step 3: Implement** domain/service/repo/routes + contracts；更新节点 PATCH 支持 `aliases[]`。
- [ ] **Step 4: Run test:** 同 Step 2 PASS。
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add entity alias management"`

### Task 1.2: 消歧候选生成（可解释/可复现，人工确认）

**Files:**
- Create: `database/migrations/v3.6_0005__add_resolution_governance.sql`, `packages/modules/semantic/src/application/resolution-matcher.ts`, `packages/modules/semantic/src/domain/resolution-match.ts`
- Modify: `packages/modules/semantic/src/{application/resolution-service.ts,application/resolution-ports.ts,infrastructure/postgres-resolution.repository.ts,interfaces/resolution.routes.ts,module.ts}`, `packages/contracts/src/api/*.ts`
- Test: `packages/modules/semantic/tests/resolution-matcher.test.ts`

**Interfaces:** `ResolutionMatcher.match(input): Promise<CandidateExplanation>` 覆盖精确名/别名/标识属性/普通属性/邻居加权（排除关系负向证据）/向量/LLM 判定 1–6 层；LLM 结果持久化 `explanation`（schema_version）、`match_input_hash`、`matcher_version`、`model_profile_id`、`prompt_version`；迁移补 `resolution_candidates.explanation/match_input_hash/matcher_version/model_profile_id/prompt_version/decided_by/decided_at/reason`，重复命中保留更高分/层级，`(namespace_id, entity_a, entity_b)` 唯一，已拒绝不复活除非 `force=true`；候选生成**不自动合并**。

- [ ] **Step 1: Write failing tests**：属性冲突不产生高分；标识属性匹配 > 普通属性；邻居按权重、排除关系产生负向证据；LLM 输出必填结构化解释且快照可复现；重复候选保留更高分；已拒绝不复活；生成事件触发候选；阶段 1 无自动合并调用。
- [ ] **Step 2: Run test:** `pnpm --filter @corekg/semantic exec vitest run tests/resolution-matcher.test.ts`（预期失败）。
- [ ] **Step 3: Implement** 迁移 + domain 评分/解释 + application 异步 `graph.resolve` 队列（Namespace 互斥、幂等键 `resolve:<graphId>:<entityId>:<stage>`）+ repo/routes/contracts。
- [ ] **Step 4: Run test PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add explainable resolution candidates"`

### Task 1.3: 合并/拆分/撤销 API 与前端消歧中心

**Files:**
- Modify: `packages/modules/semantic/src/interfaces/resolution.routes.ts`, `packages/modules/semantic/src/interfaces/entity.routes.ts`, `packages/modules/semantic/src/module.ts`, `packages/contracts/src/api/*.ts`
- Create/Modify frontend: `frontend/web/src/**/resolution-center`（沿用现有路由/页面结构）、节点面板集成
- Test: `packages/modules/semantic/tests/entity-operation-routes.test.ts`, 前端组件测试（现有测试模式）

**Interfaces:** 路由接阶段 0 Task 0.4 的 `EntityOperationService`；`POST /v3/resolutions/:id/merge|split|reject`、`POST /v3/entity-operations/:id/revert`、操作历史/diff 查询；前端消歧中心展示候选解释/证据、合并/拆分/拒绝、历史/diff/冲突重试入口；GraphInspector 节点面板支持别名增删与操作历史入口；合并后画布 canonical 跳转。

- [ ] **Step 1: Write failing tests**：路由合并走原子服务与幂等键；冲突重试同接口传新 key；历史/diff 输出不含内部 bigint；前端候选列表解释/冲突 diff 组件渲染；节点面板别名增删交互。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** contracts 路由 DTO、service 路由委托、前端页面与交互；故障/降级文案遵循 `docs/contributing/frontend-interaction-spec.md`。
- [ ] **Step 4: Run tests PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(governance): wire merge split revert APIs and resolution UI"`

### Task 1.4: 事实/事件修订历史、时间线、冲突中心与双时间查询

**Files:**
- Create: `database/migrations/v3.6_0006__create_fact_event_revisions.sql`, `packages/modules/semantic/src/infrastructure/postgres-entity-revision.store.ts`, `packages/modules/semantic/src/interfaces/revision.routes.ts`
- Modify: `packages/modules/semantic/src/application/{fact-service.ts,event-service.ts}`, `packages/modules/semantic/src/infrastructure/postgres-{fact,event}.repository.ts`, `packages/modules/semantic/src/interfaces/{fact,event}.routes.ts`, `packages/modules/semantic/src/module.ts`, `packages/contracts/src/api/*.ts`
- Modify frontend: 事实/事件详情、修订历史、时间线、冲突中心、证据追溯页面（现有路由/组件模式）
- Test: `packages/modules/semantic/tests/fact-event-revisions.test.ts`, 前端组件/页面测试

**Interfaces:** 落地 `fact_revisions`、`event_revisions`（`version`、`effective_start`、`effective_end`、`recorded_at`、`superseded_at`、`change_kind`、`actor_id`、`eov_id`）；同事实/事件记录区间排他约束/串行锁；`PATCH/撤销/冲突处理` 追加新修订、旧 `current` 置 `superseded`；详情/修订历史/时间线/冲突中心/`as_of`+`recorded_as_of` 交集查询 API。实现阶段 0 `EntityRevisionStorePort`。

- [ ] **Step 1: Write failing tests**：每次编辑/撤销追加版本且旧认知可按 `recorded_as_of` 查；`[start,end)` 边界、同事实记录区间不重叠（并发写入 409/串行）、`superseded_at IS NULL` 当前认知；仅 `as_of`、仅 `recorded_as_of`、两者同时交集结果正确；冲突不静默覆盖旧值并持久化冲突/处理动作；撤销发领域事件。
- [ ] **Step 2: Run test fail。**
- [ ] **Step 3: Implement** 迁移+仓储+service/routes/contracts；冲突计算与时间线查询复用阶段 0 区间纯函数与 `EffectiveOntologyBindingPort`；前端接入详情、修订历史、编辑/撤销、冲突处理、时间线、`as_of`/`recorded_as_of` 与证据追溯展示，撤销/重试错误文案遵循交互规范。
- [ ] **Step 4: Run test PASS；`make check` 作为阶段 1 门禁并核对阶段交付契约。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add fact event revisions and temporal queries"`

### Task 1.5: 实体向量索引（消歧第 4 层）与嵌入任务

**Files:**
- Create: `database/migrations/v3.6_0007__create_graph_search_vectors.sql`, `packages/modules/semantic/src/application/graph-index-service.ts`, `packages/modules/semantic/src/application/graph-search-port.ts`, `packages/modules/semantic/src/infrastructure/postgres-graph-search.repository.ts`
- Modify: `packages/modules/semantic/src/module.ts`, `backend/workers/ts/src/{handlers,main}.ts`, `packages/contracts/src/events/registry.ts`
- Test: `packages/modules/semantic/tests/graph-index-service.test.ts`

**Interfaces:** `GraphSearchPort.search(params, auth: AuthorizedGraphReadContext)`（阶段 1 初版实体向量检索，授权校验由 `GraphReadContextAuthority` 注入）；`graph_search_vectors(id, org_id, namespace_id, target_type, target_id, target_version, content_hash, status, embedding vector?)`（pgvector 条件建表）；Outbox 事件触发 `graph.index` 幂等重建队列；索引任务写入前比较权威 `version`/`content_hash` 拒绝旧版本覆盖；写路径撤销/删除/合并标记 stale。仅提供消歧内部语义检索能力，不开放 UI 搜索入口（阶段 3 扩展）。

- [ ] **Step 1: Write failing tests**：发布/修订/撤销/合并同事务写 Outbox；重复消费幂等；旧版本索引不能覆盖新版本；命中索引版本/哈希不一致剔除；撤销/删除/合并后旧索引失效；`search` 只接受真实签发的授权上下文，伪造/跨 Namespace 拒绝。
- [ ] **Step 2: Run test fail。**
- [ ] **Step 3: Implement** 迁移（无 pgvector 时跳过向量列/建表并由任务标不可用）、索引服务、Outbox 消费者注册、GraphSearchPort 初版。
- [ ] **Step 4: Run test PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(semantic): add derived graph vector index with outbox"`

---

## 阶段 2：本体与抽取闭环

### Task 2.1: 通用本体 CRUD、校验、发布与行业复用

**Files:**
- Create: `database/migrations/v3.6_0008__extend_ontology_management.sql`, `packages/modules/semantic/src/application/ontology-management-service.ts`, `packages/modules/semantic/src/domain/ontology-rules.ts`, `packages/modules/semantic/src/interfaces/ontology.routes.ts`
- Modify: `packages/modules/semantic/src/infrastructure/postgres-ontology.repository.ts`, `packages/modules/semantic/src/infrastructure/postgres-eov-binding.repository.ts`, `packages/modules/semantic/src/application/{ontology-service.ts,ontology-resolver.ts,eov-binding-service.ts,ports.ts,graph-binding-ports.ts}`, `packages/modules/semantic/src/domain/ontology-resolution.ts`, `packages/modules/semantic/src/module.ts`, `packages/contracts/src/api/*.ts`
- Test: `packages/modules/semantic/tests/ontology-management.test.ts`, `packages/modules/semantic/tests/ontology-rules.test.ts`

**Interfaces:** `/v3/ontologies*`：CRUD（仅 draft 可改）、validate、impact、publish（draft→published、同家族旧 published→archived、子表不复制）、`parent_family_id` 引用家族；`ontology_rules.expr_json` 声明式规则 DSL 保存校验语法/引用，执行于候选发布/实体/关系/事实更新/升级影响检查；行业本体通过 `parent_family_id` 复用不复制；种子示例行业本体验收。

- [ ] **Step 1: Write failing tests**：客户本体 draft→校验→发布版本行，旧版本归档且子表 id 稳定；重命名不改 key；行业本体多客户引用不复制；规则 DSL 非法语法/引用校验失败；规则违规对象发布被拒且错误可读；非 draft PATCH 409；平台/行业仅迁移种子可写。
- [ ] **Step 2: Run test fail。**
- [ ] **Step 3: Implement** domain DSL 解析/执行、application 服务单事务、repo/routes/contracts。
- [ ] **Step 4: Run test PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(ontology): add versioned ontology management and rule DSL"`

### Task 2.2: 图谱有效本体视图、升级预览/接受/回滚 UI

**Files:**
- Modify: `packages/modules/semantic/src/interfaces/ontology-binding.routes.ts`, `packages/modules/semantic/src/application/eov-binding-service.ts`, `packages/modules/semantic/src/application/graph-binding-ports.ts`, `packages/modules/semantic/src/infrastructure/postgres-eov-binding.repository.ts`, `packages/contracts/src/api/{ontology-binding.ts,ontology.ts,index.ts}`, `packages/contracts/src/index.ts`
- Create/Modify frontend: `frontend/web/src/api/v3/domains/ontology.ts`, `frontend/web/src/api/v3/client.ts`, `frontend/web/src/v3/pages/ontology/*`, `frontend/web/src/v3/pages/graph/GraphOntologyPage.tsx`, `frontend/web/src/v3/pages/graph/paths.ts`, `frontend/web/src/v3/router.tsx`, `frontend/web/src/router/index.tsx`, `frontend/web/src/v3/pages/graph/{GraphDetailPage.tsx,GraphEditPage.tsx}`, `frontend/web/src/locales/*/pages.json`
- Test: `packages/modules/semantic/tests/ontology-upgrade-ui-contract.test.ts`, `packages/contracts/tests/ontology.test.ts`, `frontend/web/tests/{ontology-api,v3-ontology-management,v3-graph-ontology}.test.*` + existing route tests

**Interfaces:** `GET /v3/graphs/:id/ontology-view` 返回当前 EOV 定义/来源/绑定历史；升级预览显示受影响对象/阻塞项；接受/回滚复用阶段 0 Port，回滚只追加绑定事件；前端本体列表/草稿编辑/校验/发布/升级预览/回滚界面。

- [ ] **Step 1: Write failing tests**：view 返回 resolved_view 来源与 public_id；升级预览只读不写绑定；接受阻塞 409 展示；回滚后视图指向历史 EOV 且历史记录保留；前端按钮禁用/错误文案符合交互规范。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** 路由/DTO 与前端页面；所有写操作权限/插件门控。
- [ ] **Step 4: Run tests PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(ontology): add effective ontology view and upgrade UI"`

### Task 2.3: 抽取运行快照、实际输出、预算中止与块级重试

**Files:**
- Create: `database/migrations/v3.6_0009__extend_extraction_runs.sql`, `packages/modules/extraction/src/application/extraction-run-service.ts`, `packages/modules/extraction/src/infrastructure/model-profile-directory.ts`, `packages/contracts/src/api/extraction.ts`
- Modify: `packages/modules/extraction/src/{domain/extraction.ts,application/extraction-runner.ts,application/extraction-service.ts,application/extraction-output.ts,application/ports.ts,application/extraction-enqueuer.ts,infrastructure/postgres-extraction.repository.ts,interfaces/extraction.routes.ts,interfaces/serializers.ts,module.ts,index.ts}`, `packages/modules/model-gateway/src/application/model-gateway-service.ts`, `backend/workers/ts/src/**`, `backend/insgraph/src/modules.ts`, `packages/contracts/src/api/index.ts`, `packages/contracts/src/index.ts`
- Test: `packages/modules/extraction/tests/extraction-run-snapshot.test.ts`

**Interfaces:** 迁移 `extraction_runs.effective_ontology_version_id/max_input_chars/retry_count/run_snapshot/output_snapshot_ref`、唯一索引替换、`extraction_run_blocks(id, run_id, block_index, input_hash, passage_ids, status, attempt, error, output_snapshot jsonb, output_content_hash, created_at, updated_at)`；块状态 `queued|running|succeeded|failed|skipped_budget`；每块持久化模型原始响应与解析后输出（或受控存储引用+哈希）；`run_snapshot` 保存文档/版本/Passage 哈希/模型解析信息/Prompt/参数，网关缺失标 `unresolved` 并告警；预算超限块标 `skipped_budget`，已产出候选保留；`POST /v3/extractions/:id/retry` 仅 `failed`/`budget_exceeded` 重入队未成功块，参数不变，幂等键 `extract-block:<runId>:<blockIndex>:<inputHash>:<attempt>`；抽取触发支持文档/版本选择。

- [ ] **Step 1: Write failing tests**：运行后可还原输入/Prompt/模型/参数/实际输出；重复块重试不重复候选；预算中止保留已产出候选且 run `budget_exceeded`；失败块重试只跑失败/skipped；运行中/成功重试 409；失败块后续发布幂等。
- [ ] **Step 2: Run test fail。**
- [ ] **Step 3: Implement** 迁移、domain 状态机、runner 按块执行/持久化、worker 队列、service/routes/contracts。
- [ ] **Step 4: Run test PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(extraction): persist run snapshots and block-level retries"`

### Task 2.4: 逐候选证据核验（Code Point）、候选编辑与发布映射

**Files:**
- Create: `database/migrations/v3.6_0010__add_candidate_governance.sql`, `packages/modules/extraction/src/application/candidate-service.ts`, `packages/modules/extraction/src/infrastructure/source-candidate-reader.ts`, `packages/modules/semantic/src/application/candidate-validation.ts`, `packages/contracts/src/candidate-evidence.ts`
- Modify: `packages/modules/extraction/src/{domain/extraction.ts,application/{ports.ts,extraction-output.ts,extraction-runner.ts,extraction-service.ts},infrastructure/{postgres-extraction.repository.ts,review-candidate-store.ts},interfaces/{extraction.routes.ts,serializers.ts},module.ts,index.ts}`, `packages/modules/semantic/src/{application/{ports.ts,entity-service.ts,fact-service.ts,event-service.ts,entity-operation-service.ts},infrastructure/{graph-publication.writer.ts,postgres-entity-operation.repository.ts},interfaces/{fact.routes.ts,event.routes.ts},module.ts,index.ts}`, `packages/modules/curation/src/{application/{curation-service.ts,ports.ts},infrastructure/postgres-curation.repository.ts,interfaces/{curation.routes.ts,serializers.ts},module.ts,index.ts}`, `packages/contracts/src/api/{extraction.ts,fact.ts,event.ts,index.ts}` + new candidate DTO contracts, `backend/insgraph/src/modules.ts`, `backend/workers/ts/src/handlers.ts`
- Test: `packages/modules/extraction/tests/candidate-evidence.test.ts`, `packages/modules/extraction/tests/code-point-offset.test.ts`, curation revalidation/mapping tests; update existing extraction/curation/semantic fixtures

**Interfaces:** 迁移 `candidates.version/edited_by/edited_at/validation_errors`（`effective_ontology_version_id` 已在 `v3.6_0002`）、状态机 `proposed/under_review/conflicted/published/rejected`、`candidate_edits`、`candidate_publications`；证据核验基于文档版本+Passage 哈希+quote+Code Point 左闭右开偏移；未知类/关系/predicate/规则违规写候选 `validation_errors` 不直接进 failures；候选编辑后重新校验，非法拒绝发布；发布记录候选→正式对象 `merged_into/split_into` 双向追溯；文档重解析后旧证据仍可追溯；抽取/审核列表分页与过滤。前端不改（Task 2.6）。

- [ ] **Step 1: Write failing tests**：跨语言（中文/emoji/组合字符）Code Point 偏移正确（如 `"a😀中"` quote `"😀中"` 偏移 `start=1,end=3`）；文档重解析后旧证据哈希/偏移定位；候选编辑合法通过、非法带 `validation_errors` 被拒；发布生成候选→实体/关系/事实/事件映射可双向追溯；未知类/关系不直接失败而进候选。
- [ ] **Step 2: Run test fail。**
- [ ] **Step 3: Implement** 迁移、证据核验纯函数（共享给 worker/frontend 契约）、候选 service/routes、发布映射写入；复用阶段 0 `OntologyResolverPort` 校验与 `EffectiveOntologyBindingPort` 写 EOV。
- [ ] **Step 4: Run test PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(extraction): add candidate evidence verification and publication mapping"`

### Task 2.5: 发布记录快照/恢复/历史、审核角色与禁止自审

**Files:**
- Create: `database/migrations/v3.6_0011__extend_publish_records.sql`, `packages/modules/curation/src/application/publish-record-service.ts`, `packages/modules/semantic/src/application/graph-object-snapshot.ts`, `packages/modules/semantic/src/application/publish-record-restorer.ts`, `packages/modules/semantic/src/application/object-history-service.ts`, `packages/modules/semantic/src/infrastructure/postgres-object-history.repository.ts`, `packages/modules/semantic/src/interfaces/history.routes.ts`, `packages/modules/permission/src/application/namespace-role.ts`
- Modify: `database/migrations/v3.6_0011__extend_publish_records.sql` is the only migration; `packages/modules/curation/package.json` (workspace dep `@corekg/contracts`, lockfile only if changed), `packages/modules/curation/src/{application/{curation-service.ts,ports.ts},domain/curation.ts,infrastructure/postgres-curation.repository.ts,interfaces/{curation.routes.ts,serializers.ts},module.ts,index.ts}`, `packages/modules/semantic/src/{domain/graph.ts,application/{entity-service.ts,relation-service.ts,fact-service.ts,event-service.ts,graph-service.ts,graph-ports.ts,graph-query-ports.ts,graph-conflict-service.ts,knowledge-transactions.ts,ports.ts},infrastructure/{graph-publication.writer.ts,postgres-graph.repository.ts,postgres-entity.repository.ts,postgres-relation.repository.ts,postgres-fact.repository.ts,postgres-event.repository.ts,postgres-knowledge.transactions.ts,postgres-graph-query.repository.ts,graph-directory.ts},interfaces/{entity.routes.ts,relation.routes.ts,fact.routes.ts,event.routes.ts,graph.routes.ts,revision.routes.ts,serializers.ts,schemas.ts},module.ts,index.ts}`, `packages/modules/permission/src/{application/ports.ts,application/namespace-role.ts,infrastructure/postgres-permission.repository.ts,module.ts,index.ts}`, `packages/modules/extraction/src/{domain/extraction.ts,infrastructure/{review-candidate-store.ts,postgres-extraction.repository.ts}}`, `packages/contracts/src/api/{graph.ts,candidate.ts,index.ts}`, `packages/contracts/src/index.ts`, `backend/insgraph/src/modules.ts`
- Test: `packages/modules/curation/tests/publish-record.test.ts`, `packages/modules/permission/tests/namespace-role.test.ts`, `packages/modules/semantic/tests/publish-record-history.test.ts`, update curation/extraction/semantic/permission fixtures

**Interfaces:** 迁移 `publish_records` 快照/auto/actor_type/policy_hash/effective_ontology_version_id 与 action 枚举扩展；发布写入完整字段快照；恢复生成新版本不改历史；审核角色与禁止自审（审批人与提交人相同 403）；发布历史查看；阶段 2 自动发布/合并关闭。

- [ ] **Step 1: Write failing tests**：发布后快照可完整还原对象字段；恢复生成新记录/版本且旧记录不变；提交人自审被拒；manager 角色可审核；自动策略关闭时无自动动作；发布记录列表权限正确。
- [ ] **Step 2: Run test fail。**
- [ ] **Step 3: Implement** 迁移、快照/恢复 service、repo/routes/contracts；默认 `auto=false`/无策略。
- [ ] **Step 4: Run test PASS；`make check` 作为阶段 2 门禁并核对阶段交付契约。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(curation): add publish snapshots restore and review separation"`

### Task 2.6: 本体/抽取/审核前端闭环

**Files:**
- Create: `frontend/web/src/v3/pages/graph/LocalOntologyModals.tsx`（共享本地 Tag/Edge 弹窗）；可选 `frontend/web/src/v3/pages/graph/ReviewRunDetail.tsx`、`ReviewCandidateModal.tsx`、`PublishRecordsSection.tsx`（按需拆分）
- Modify frontend: `frontend/web/src/api/v3/domains/graph.ts`；`frontend/web/src/v3/pages/{OntologyManagementPage.tsx,OntologyDetailPage.tsx}`（列表/家族视图、类树）；`frontend/web/src/v3/pages/graph/{ReviewPanel.tsx,GraphOntologyPage.tsx,GraphEditPage.tsx,GraphInspector.tsx,NodeKnowledge.tsx}`（必要时 `GraphDetailPage.tsx` 仅传参）；`frontend/web/src/locales/{zh-CN,en-US,zh-TW,fr-FR}/pages.json`（新增 key 四语言一致）
- Modify backend（小修契约一致性）: `packages/modules/curation/src/interfaces/serializers.ts`（`reviewCandidateResponse` 补 `evidence_count: candidate.evidence.length`）、`packages/modules/semantic/src/infrastructure/graph-publication.writer.ts`（`invalid` 结果映射为 contracts `candidateValidationErrorSchema` snake_case：`rule_id`/`rule_kind`/`object_type`；可在 `packages/modules/semantic/src/application/ports.ts` 或 writer 定义本地 wire 类型，不新增迁移/不改 contracts DTO）
- Test: 重写 `frontend/web/tests/v3-graph-review.test.tsx`；更新 `frontend/web/tests/{v3-graph-ontology.test.tsx,v3-graph-knowledge.test.tsx,v3-graph-inspector-aliases.test.tsx,v3-ontology-management.test.tsx}`（必要时 `ontology-api.test.ts` 或新增 `v3-graph-review-api.test.ts`）；后端 `packages/modules/curation/tests/{review-routes.test.ts,curation-service.test.ts,curation.integration.test.ts}` 与 `packages/modules/semantic/tests/candidate-governance.test.ts`（锁定 `evidence_count` 与 rule 错误 snake_case 映射）

**Interfaces:** 前端消费阶段 2 路由与 contracts 生成类型；组织级本体页补家族视图/版本链/类树（详情页类树含父类与继承来源）；图谱本体页继承项只读带来源层标签、本地 Tag/Edge 原地可编辑并重载 EOV，升级提示/影响预览/接受/回滚保留；图谱编辑页暴露 `prevent_self_review`/`require_reviewer_role`；节点/事实编辑弹窗按当前 EOV 展示必填/类型/枚举并展示 `ontology_rule_violation` 规则错误；ReviewPanel 展示文档/运行选择、`run_snapshot` 可复现要素、块进度与失败块重试（调用 run retry）、候选 `status`/`target_type`/`has_validation_errors` 过滤、四类候选编辑弹窗与 422/409 校验错误、证据 quote/页码/Code Point 偏移高亮（复用 `@corekg/contracts` 证据工具）、发布映射/历史与发布记录恢复确认、禁止自审提示与 403 处理；前端 API 对齐 contracts DTO 并新增阶段 2 路由封装。

- [ ] **Step 1: Write failing tests** 页面渲染运行快照/块重试按钮/证据定位/候选编辑校验错误/发布记录恢复确认。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** 页面与交互，遵循 `frontend-interaction-spec.md`。
- [ ] **Step 4: Run tests PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(frontend): add ontology extraction and review workflows"`

---

## 阶段 3：知识消费

### Task 3.1: 路径、子图、改类/可见性、批量预览/事务模式与导出

**Files:**
- Create: `packages/modules/semantic/src/{application/graph-path-service.ts,application/graph-export-service.ts,application/graph-bulk-service.ts,interfaces/graph-explore.routes.ts}`, `packages/modules/semantic/tests/{graph-explore.test.ts,graph-explore.integration.test.ts}`
- Modify: `packages/contracts/src/{api/graph.ts,api/index.ts,index.ts}`, `packages/modules/semantic/src/{application/graph-query-ports.ts,domain/graph-import.ts,application/entity-service.ts,application/relation-service.ts,application/ports.ts,infrastructure/postgres-graph-query.repository.ts,infrastructure/postgres-entity.repository.ts,infrastructure/postgres-relation.repository.ts,infrastructure/postgres-fact.repository.ts,infrastructure/postgres-event.repository.ts,interfaces/schemas.ts,interfaces/graph.routes.ts,interfaces/entity.routes.ts,module.ts,index.ts}`, affected semantic/contracts tests and fakes
- Test: `packages/modules/semantic/tests/graph-explore.test.ts`, `packages/modules/semantic/tests/graph-explore.integration.test.ts`, `packages/contracts/tests/**`

**Interfaces:** `POST /v3/graphs/:id/paths`（max_depth 1..5、limit 1..20、防环、truncated、超时）、`POST /v3/graphs/:id/subgraph`（start_ids 1..50、depth 1..3、limit 1..500）、节点/关系 PATCH（改类按当前 EOV 校验兼容性，不兼容阻塞并列出对象）、导出 JSON（schema_version/public_id/稳定顺序，可 round-trip）与 CSV、`POST /v3/graphs/:id/bulk/preview` 与按操作类型声明事务模式的批量接口；合并/拆分不进批量；删除/撤销默认预检整批拒绝，部分成功按模式返回明细；会话撤销仅前端画布编辑，治理操作走服务端日志。

- [ ] **Step 1: Write failing tests**：多跳路径防环/truncated/超时；子图只含可见节点且计数不泄漏；改类不兼容 409 列对象；批量 remove 遇分页/预检默认整批拒绝；partial 模式返回明细；导出 JSON 导入 round-trip；ACL 全查询面生效。
- [ ] **Step 2: Run test fail。**
- [ ] **Step 3: Implement** services/repo/routes/contracts；所有新查询复用 `AuthorizedGraphReadContext` 与 ReadFilter。
- [ ] **Step 4: Run test PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(graph): add path subgraph bulk export capabilities"`

### Task 3.2: 图探索与编辑前端

**Files:**
- Modify: `frontend/web/src/api/v3/domains/graph.ts`（paths/subgraph/bulk preview+run/export/updateNode class+visibility/updateRelation visibility，复用 `@corekg/contracts` 类型）、`frontend/web/src/v3/pages/graph/{GraphDetailPage.tsx,GraphCanvas.tsx,GraphInspector.tsx,NodeExplorer.tsx}`, `frontend/web/src/locales/{zh-CN,en-US,zh-TW,fr-FR}/pages.json`
- Create: `frontend/web/src/v3/pages/graph/{PathAnalysisModal.tsx,SubgraphModal.tsx,BulkPreviewModal.tsx,useGraphUndo.ts}`
- Test: `frontend/web/tests/v3-graph-*.test.tsx`（含新增 API/画布多选/路径/子图/批量/导出/撤销重做/表格过滤测试）

**Interfaces:** 路径/子图取数、过滤视图、改类/可见性（409 `class_change_blocked` 列出受影响对象）、批量预览弹窗与事务模式、导出下载、画布框选/多选、普通编辑会话 Undo/Redo（≤50 步、不持久化、治理操作不可用前端 Undo 代替）；阶段 3 关键词/语义图谱检索入口与降级/过期提示依赖 `GraphSearchPort` 契约，延后到 Task 3.3 交付。

- [ ] **Step 1: Write failing component tests** for path/subgraph render, truncated/error states, bulk preview refusal, export button, session undo boundary。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** 前端路由/组件与交互规范。
- [ ] **Step 4: Run tests PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(frontend): add graph exploration and editing tools"`

### Task 3.3: GraphSearchPort 完整检索、索引校验任务与统一检索接入

**Files:**
- Create: `database/migrations/v3.6_0012__add_graph_search_trgm_indexes.sql`, `packages/modules/semantic/src/domain/graph-search-content.ts`, `packages/modules/semantic/src/application/graph-search-service.ts`, `packages/modules/semantic/src/application/graph-index-verify.ts`, `packages/modules/semantic/src/application/graph-index-targets.ts`（共享 target 加载/内容快照）, `packages/modules/semantic/src/interfaces/graph-search.routes.ts`, `packages/modules/retrieval/src/application/graph-retriever.ts`, `packages/modules/retrieval/src/application/intent-weights.ts`
- Modify: `packages/modules/semantic/src/application/{graph-search-port.ts,graph-index-service.ts,graph-index-enqueuer.ts,graph-index-consumers.ts,ports.ts,graph-query-ports.ts}`, `packages/modules/semantic/src/infrastructure/{postgres-graph-search.repository.ts,postgres-relation.repository.ts,postgres-fact.repository.ts,postgres-event.repository.ts}`, `packages/modules/semantic/src/{module.ts,index.ts}`, `packages/modules/retrieval/package.json`（通过公开包 `@corekg/semantic` 使用 `GraphSearchPort` 与授权契约，不重复定义 Port）, `packages/modules/retrieval/src/{application/retrieval-service.ts,application/ports.ts,domain/retrieval.ts,domain/retrieval-config.ts,domain/rrf.ts,interfaces/retrieval.routes.ts,module.ts,index.ts}`, `packages/framework/src/observability/telemetry.ts`（新增 `recordGraphIndexVerify`）, `backend/workers/ts/src/{handlers,main}.ts`, `backend/corekg/src/modules.ts`, `backend/insgraph/src/modules.ts`, `packages/contracts/src/api/{graph.ts,retrieval.ts,index.ts}`, `frontend/web/src/api/v3/domains/graph.ts`, `frontend/web/src/v3/pages/graph/NodeExplorer.tsx`, `frontend/web/src/locales/{zh-CN,en-US,zh-TW,fr-FR}/pages.json`
- Test: `packages/modules/semantic/tests/graph-search.test.ts`, `packages/modules/semantic/tests/graph-index-verify.test.ts`, `packages/modules/retrieval/tests/graph-retriever.test.ts`, `frontend/web/tests/v3-graph-search.test.tsx`；更新 `packages/modules/semantic/tests/graph-index-service.test.ts` 与现有检索/契约测试

**Interfaces:**
- 迁移 `v3.6_0012`：仅对权威源表建 pg_trgm GIN 索引（`entities.canonical_name`/`normalized_name`、`entity_aliases.alias`/`normalized_alias`、`ontology_relations.name`、`facts.predicate`/`object_value`、`events.event_type`，同 v3.0_0009 设置 `search_path` 含 public 且 `CREATE EXTENSION IF NOT EXISTS pg_trgm`）；不新增表、不加 `content_hash` 列；`graph_search_vectors` 复用 v3.6_0007（无 CHECK 限制 target_type）；计划 Task 4.1 的迁移重命名为 `v3.6_0013`。
- 领域 `graph-search-content.ts`：为 relation/fact/event 定义确定性 SHA-256 内容哈希与嵌入文本（复用 `canonicalJson`；关系含 subject/object 名称、relationTypeName、properties、validFrom/To、visibility；事实含 subject 名称、predicate、objectValue、validFrom/To、visibility；事件含 subject 名称、eventType、occurredAt、properties、visibility；文本截断 2000 字符）。`entityContentHash`/`entityEmbeddingText` 保持不变。Repository 端口 `RelationRepository`/`FactRepository`/`EventRepository` 暴露 `findById(id)`（PG 实现现为 private，改 public）。
- `GraphSearchPort.search(params, auth)`：`params { query, kinds?, mode?, limit, cursor?, asOf? }`，默认 `kinds=["entity","relation","fact","event"]`、`mode="keyword"`（路由与 Port 一致；检索 GraphRetriever 显式传 `hybrid`）；limit 1..200；cursor 为 base64url `{o: number}`（非法 → 400 `invalid_argument`/`invalid_cursor`）；`asOf` 在 SQL 阶段按权威列过滤（entity `created_at <= asOf`；relation/fact 有效区间含 `valid_from <= asOf AND (valid_to IS NULL OR asOf < valid_to)`；event `occurred_at <= asOf`）。`GraphSearchHit` 为 `{ kind, publicId, title, content, score, evidence: GraphSearchEvidenceRef[] }`，evidence `{ publicId, type, page, blockId, content }`，按分数字段降序、kind 顺序 entity/relation/fact/event、public_id 升序稳定排序；`GraphSearchResult` 仍为 `{ hits, nextCursor, degraded }`。`GraphSearchService`（实现 Port）负责 verify 授权、模式分发、hybrid RRF 融合（semantic 0.7 / keyword 0.3，常量注明）与分页；`GraphIndexService` 负责索引任务与语义检索（`indexTarget({orgId,namespaceId,targetType,targetId})` 泛化 4 类，保留 `indexEntity` 薄包装兼容旧测试；`search` 支持 kinds/asOf/limit+offset）。
- ACL 与一致：所有 keyword/semantic SQL 在 WHERE 中先下推 `ReadFilter`（entity=`readableSql("entity")`；relation=`readableSql("relation")`+两端实体 `readableSql("entity")` exists；fact=`readableSql("fact")`+subject 实体 exists；event 因无 ResourceType 用 `visibility='space'` + subject 实体 exists）与 live 条件（entity `merged_into is null` 且非 merged/deprecated/rejected；relation/fact/event `status='published'`），再排序/limit/offset；分页 cursor 在过滤之后。语义命中经 `GraphIndexService` 重新读取权威快照校验 version/content_hash/live，不一致或 asOf 不满足则剔除并标 `index_stale_fallback`（不返回旧索引结果；`shortcut:` 标注语义模式深分页/asOf 基于当前行不做历史向量重建）；`vector_unavailable`/`embedding_unavailable`/`embedding_failed` 语义降级，hybrid 仍返回 keyword 结果；纯 semantic 返回空 + degraded。证据摘要经独立证据 ACL 查询（evidence/document/passage 三重 `readableAnchorSql`，同 `PostgresGraphQueryRepository.evidenceFor`）按命中 target 取前 5 条；实体可读不代表证据可读；不可读证据/对象不参与任何结果与计数。
- 索引生命周期：`GraphIndexEnqueuer.submit({ orgId, namespaceId, targetType, targetId, version })`，幂等键 `graph-index:<ns>:<kind>:<id>:v<version>`（沿用 generation 规则），任务类型 `GRAPH_INDEX_JOB_TYPE = "graph.index.target"`，payload `{ targetType, targetId, version }`，worker handler 兼容旧 `{ entityId }` payload 并按 entity 处理；`registerGraphIndexConsumers` 覆盖 entity.created/updated/deleted/merged、relation.created/updated/deleted（索引关系本身并保留两端实体刷新）、fact.proposed/published/updated/deprecated、event.created/published/updated/deprecated，均受 `semantic.graph` gate 控制。worker 与 semantic 模块共用 `GraphIndexService`（注入 4 类仓库 + vectors + semantic 模块 authority + embeddings）；`GraphIndexEmbeddingSource` 无配置时 `primaryProfile` 返回 undefined。
- `graph.index.verify`：`GraphIndexVerifyService.verify({ orgId?, namespaceId?, cursor?, batchSize? })` 分批扫描 live 目标（4 kind 按 kind order + id keyset 游标，避免长事务），与当前主 embedding profile 的 active 向量比对：缺少 active 行→入队重建（missing/repaired）；version/content_hash 不一致→invalidate + 入队（stale/repaired）；目标不存在/非 live→remove/invalidate（orphan）；ok 计数；返回 `{ scanned, ok, stale, missing, orphan, repaired, nextCursor }`。任务 `GRAPH_INDEX_VERIFY_JOB_TYPE="graph.index.verify"`，队列 `graph.index`，handler 执行单批并当 `nextCursor !== null` 时提交续跑任务（幂等键含游标）；worker `main.ts` 以 `GRAPH_INDEX_VERIFY_INTERVAL_MS`（默认 6h，0 禁用）周期提交全局 verify 任务（orgId/namespaceId=0，payload scope 可选），关闭时停止定时器。Telemetry 新增 `recordGraphIndexVerify` 指标（runs/duration/scanned/stale/missing/orphan/repaired），handler/service 调用并按成功/失败记录。管理重建路由 `POST /v3/graphs/:id/search-index/rebuild`：认证 + space write 授权 + `semantic.graph` gate + namespace 角色 `manager`/`owner`（复用 `createNamespaceRolePort`/`satisfiesReviewerRole`，不绕过），分批为当前 live 的 4 类目标提交索引任务，返回 `{ enqueued }`（`shortcut:` 标注大批量上限/触发 verify 修复）。
- 搜索路由 `GET /v3/graphs/:id/nodes/search`（semantic 模块 `graph-search.routes.ts`）：认证 + 图读取授权 + `issueGraphReadContext`（复用同一 authority），query `q`（必填非空）、`mode`（默认 keyword）、`kinds`（CSV，默认全部）、`cursor`、`as_of`（ISO）、`limit`（1..200，默认 20）；响应 `{ items: [{ kind, public_id, title, content, score, evidence: [{ public_id, type, page, block_id, content }] }], next_cursor, degraded }`，契约类型与 zod query schema 加入 `packages/contracts/src/api/graph.ts` 并从 api/index 导出。`semantic` 模块新增依赖 `graphEmbeddings?: () => GraphIndexEmbeddingSource`、`namespaceRoles?: (db) => NamespaceRolePort`，导出 `createGraphSearchPort({ db, authority, embeddings })` 供 corekg/路由复用同一 authority 实例。
- 统一检索：`packages/modules/retrieval` 依赖 `@corekg/semantic`（仅公开入口）；`GraphRetriever`（Port 实现）仅接收 `GraphSearchPort` + `GraphReadContextAuthority` + `NamespacePluginGate`，先查 `semantic.graph` gate，再 `authority.issue({ caller: { orgId, userId/uinId/employeeId/apiKeyId 同 graphChatPortFor }, namespaceId, resourceTypes: ["space","entity","relation","fact","document","passage","evidence"] })` 并调用 `port.search({ mode:"hybrid", kinds, limit }, ctx)`；gate 停用、签发失败、Port 异常均捕获返回 `{ skipped|unavailable, hits: [], degraded: ["graph_unavailable"] }`，不抛错、不影响文档检索。`RetrievalService` 新增可选 `graph?: GraphRetrieverPort` 与 `knowledgeTypes` 输入（`"document"|"entity"|"relation"|"fact"|"event"`，默认全含；请求/内部契约新增 `knowledge_types` 可选数组）；document 被排除时跳过 passage/QA/embedding；图谱 kinds 取允许的 entity/relation/fact/event。`classifyIntent(query)` 规则判定 `exact_fact|explanatory|general`；配置项 `rrfGraphWeight`（默认 0.5，env `RRF_GRAPH_WEIGHT`）与 `intentWeights`（默认表：exact_fact fact 1.6/relation 1.3/entity 0.9/event 0.7/documentSemantic 0.7/documentKeyword 0.5；explanatory fact 1.0/relation 1.2/entity 0.9/event 0.9/documentSemantic 1.2/documentKeyword 1.0；general 全 1.0；env `GRAPH_INTENT_WEIGHTS_JSON` 部分覆盖 + 程序化 config 深合并覆盖）；RRF 将 `fuseRankings` 泛化为 `T extends string|number`，文档列表权重乘意图 document 权重，图谱按 kind 分列表（各自按 hit score 排序）权重 `rrfGraphWeight * intent[kind]`；图谱项与 passage/QA 一起进入重排（title+content 截断 2000）、`rerankCandidates`、排序与 topK；ACL 在 Port 内先于结果/融合/重排生效（无 token 预算层，注明在 context/chat 层）；结果项 `kind: entity|relation|fact|event`（`publicId/title/content/evidence/scores`，内部与公开契约均含 `public_id`，namespace_id 公开 string/内部 number）；降级集合新增 `graph_unavailable`、`index_stale_fallback`，图谱降级映射 `vector_unavailable`；503 仅当实际执行了 passage 检索器且全部失败、QA 为空且图谱无命中（graph-only 请求不因 passage 缺失 503；有图谱命中则 200 + timeout_partial 等已有降级）。`RetrievalModuleDeps` 新增可选 `graph?: Resolvable<{ authority: GraphReadContextAuthority; port: GraphSearchPort }>`，corekg `modules.ts` 用同一 authority 工厂装配（懒读 modelGateway）；无 graph 依赖的现有测试行为不变。
- 前端：`searchGraphNodes(graphId, params: GraphNodeSearchQuery)` → `GET /v3/graphs/:id/nodes/search`（`queryOf` 映射 `q/mode/kinds/as_of/cursor/limit`）；`NodeExplorer` 保留节点表与现有过滤/`listNodes` 行为，新增检索模式 Select（keyword/semantic/hybrid，默认 keyword），`Input.Search` 提交同时触发 `searchGraphNodes`（携带当前 mode 与 as_of），结果区表格展示 kind/title/content/score/evidence、支持 next_cursor 加载更多；entity 结果点击复用 `getNode` 打开详情 Drawer（复用 request-id 防护）；`degraded` 显示 Alert（`index_stale_fallback` 过期告警；其余含 `vector_unavailable` 等显示降级告警）；空/失败态与加载态；切图/清空查询清空结果；四语言 locale key 集一致（`i18n-keys.test.ts`）。
- 测试要点：semantic 真实 PG 覆盖 4 kind keyword/semantic/hybrid、别名命中、ACL 先于 limit/计数（restricted 不占名额）、证据三重 ACL 独立（可读实体但不可读证据不返回证据内容）、cursor 稳定分页、asOf 四类过滤、旧版本/哈希不返回且标 `index_stale_fallback`、新索引未完成不返回旧结果、verify 修复 missing/stale/orphan 与续跑游标/metrics、rebuild 路由角色拒绝/成功/gate、索引消费者 4 类事件与旧 payload 兼容；retrieval `graph-retriever.test.ts` 覆盖 Port-only 架构测试（扫描 src 禁止深层 import 与直读图谱表 SQL）、授权上下文签发/伪造拒绝/跨命名空间 fail-closed、gate 停用/异常降级、知识类型过滤、意图分类与可配置权重、RRF 融合顺序、图谱项重排与响应契约、图谱可用而 passage 全失败返回 200、graph-only 请求、文档检索不受图谱故障影响；前端 `v3-graph-search.test.tsx` 覆盖 helper 查询串、三模式请求、结果渲染与 entity 详情、cursor 追加、degraded/stale Alert、空/失败、四语言 i18n；更新旧测试（GraphSearchHit 字段、enqueuer payload、retrieval 结果 union 分支、jobs handler 列表）。

- [ ] **Step 1: Write failing tests**：上述 semantic 搜索/ACL/索引/verify/rebuild/消费者测试、retrieval 意图权重/RRF/Port-only/降级/契约测试、前端搜索测试、迁移迁移测试（全量迁移含 trgm 索引）。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** 迁移、领域哈希/文本、泛化索引任务、GraphSearchService/路由/verify/telemetry/worker 注册与索引消费者、GraphRetriever/意图权重/RRF/检索契约、前端搜索入口与四语言 i18n。
- [ ] **Step 4: Run tests PASS；`make check` 作为阶段 3 门禁并核对阶段交付契约。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(retrieval): integrate graph search with verified indexes"`

### Task 3.4: MCP 图谱工具与契约/SDK 更新

**Files:**
- Modify: `packages/contracts/src/api/graph.ts`, `packages/contracts/src/api/index.ts`, `packages/contracts/src/index.ts`（新增 `GraphRelationListQuery` / `GraphRelationListResponse`；导出已有 `GraphNodeSearch*`、`GraphPathsRequest`、`GraphSubgraphRequest` 等类型）
- Create: `packages/contracts/sdk/src/relation.ts`, `packages/contracts/sdk/src/event.ts`
- Modify: `packages/contracts/sdk/src/{graph.ts,entity.ts,fact.ts,mcp.ts,index.ts}`（新增 `searchGraphNodes`、`getGraphNode`、`getGraphPaths`、`getGraphSubgraph`、`listRelations`、`listEvents`；`createMcpTools` 注册 6 个只读工具）
- Test: `packages/contracts/sdk/tests/mcp-tools.test.ts`、`packages/contracts/sdk/tests/sdk.test.ts`、`backend/corekg/tests/mcp.test.ts`、`packages/contracts/tests/graph-explore.test.ts`（关系列表契约类型/测试，如适用）
- 不新增后端路由、不新增 MCP server/transport、不改 `createKbMcpTools`、不改图谱表/迁移。

**Interfaces:** `createMcpTools()` 在现有工具基础上追加 6 个 `readOnly: true` 工具（工具数 29→35，既有 `query_graph`/`query_facts` 保留）：
- `list_entities`: `GET /v3/entities`（insgraph），入参 `{namespace_id*, q?, cursor?, limit?}`，复用 SDK `listEntities` / `EntityListQuery`。
- `list_relations`: `GET /v3/relations`（insgraph），入参 `{namespace_id*, subject_id?, as_of?, cursor?, limit?}`，新增 `listRelations` 与 `GraphRelationListQuery`/`Response`。
- `list_facts`: `GET /v3/facts`（insgraph），入参同 `FactListQuery`（`namespace_id*`, `subject_id?`, `predicate?`, `as_of?`, `include_deprecated?`, `revisions?`, `recorded_as_of?`, `cursor?`, `limit?`），复用 `listFacts`。
- `list_events`: `GET /v3/events`（insgraph），入参同 `EventListQuery`（`namespace_id*`, `subject_id?`, `from?`, `to?`, `as_of?`, `include_deprecated?`, `revisions?`, `recorded_as_of?`, `cursor?`, `limit?`），新增 `listEvents`。
- `get_entity`: `GET /v3/graphs/:graph/nodes/:nodeId`（insgraph），入参 `{graph*, node_id*, as_of?, recorded_as_of?}`，返回 `GraphNodeDetailResponse`；新增 `getGraphNode`，两个 id 均 `encodeURIComponent`。
- `search_graph`: 默认 `GET /v3/graphs/:graph/nodes/search`（insgraph），入参 `{graph*, q*, mode? keyword|semantic|hybrid, kinds?: (entity|relation|fact|event)[], cursor?, as_of?, limit? 1..200}`；同时支持配置“含路径/子图参数”：互斥可选 `paths`（`GraphPathsRequest`：`from*`, `to*`, `max_depth?`, `limit?`, `direction?`, `edge_type_id?`, `as_of?`, `recorded_as_of?`）→ `POST /v3/graphs/:graph/paths`，或 `subgraph`（`GraphSubgraphRequest`：`start_ids*`, `depth?`, `direction?`, `edge_type_id?`, `tag_ids?`, `as_of?`, `limit?`）→ `POST /v3/graphs/:graph/subgraph`；`q`/`paths`/`subgraph` 必须恰有一个，缺失或多个抛错不发 HTTP。响应 `degraded`/`index_stale_fallback` 原样返回。
- 所有工具只转发到既有 `/v3` 路由并携带调用者 Bearer token，权限/restricted 过滤/错误由服务端执行；输入显式构造允许字段，不暴露 visibility/ACL 覆盖；非 2xx 错误经 `CoreKgClient` 原样传播（MCP `isError`）。仓库无 OpenAPI/客户端生成器，直接维护 contracts 类型与 SDK 源码后重建 `@corekg/contracts`，不手改 `dist`。

- [ ] **Step 1: Write failing tests** SDK MCP 工具名精确 35 个与新增 6 个 `readOnly`、schema required/enum、每个工具的 insgraph 路径/方法/query/body 映射、`search_graph` 文本/路径/子图分派与互斥校验、id 编码、错误（401/403/404/504）原样传播、无 visibility 覆盖字段；corekg MCP 列表 35 工具、图谱工具路由到 insgraph 且转发 token、403 返回 `isError`；必要时补 contracts 关系列表类型测试。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** contracts 类型、SDK helpers、MCP 工具与装配复用。
- [ ] **Step 4: Run tests PASS**（目标测试 + lint/typecheck + 全量 `make check` 门禁）。
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat(mcp): add graph knowledge tools"`（不 amend）。

---

## 阶段 4：高级知识运营

### Task 4.1: `PublishPolicy` 自动发布/自动合并（默认关闭）

**Files:**
- Create: `database/migrations/v3.6_0013__add_publish_policy.sql`, `packages/modules/curation/src/application/publish-policy-service.ts`, `packages/modules/semantic/src/application/auto-merge-service.ts`
- Modify: `packages/modules/curation/src/{application/curation-service.ts,interfaces/curation.routes.ts,module.ts}`, `packages/modules/semantic/src/**`, `backend/workers/ts/src/**`, `packages/contracts/src/{api/*,events/registry.ts}`
- Test: `packages/modules/curation/tests/publish-policy.test.ts`, `packages/modules/semantic/tests/auto-merge.test.ts`

**Interfaces:** `knowledge_graphs.publish_policy` 策略字段；`PublishPolicyService` 评估候选/冲突；高置信无冲突候选自动发布写 `publish_records.auto=true`/`policy_hash`；自动合并走 `EntityOperationService` 记录自动操作者/策略哈希；冲突/低置信仍进人工；默认关闭；`graph.publish_policy.updated` 事件；策略评估 Port 与审计。

- [ ] **Step 1: Write failing tests**：默认关闭无自动动作；开启后满足阈值无冲突候选自动发布且 `auto=true`/`policy_hash`；冲突候选仍进人工；自动合并生成可撤销操作记录并带策略审计；`graph.publish_policy.updated` 事件 schema。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** 迁移、策略评估/执行 service、队列与事件、路由/contracts。
- [ ] **Step 4: Run tests PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(governance): add opt-in publish and merge policies"`

### Task 4.2: 高级批量治理（跨操作/治理建议）

**Files:**
- Modify: `packages/modules/semantic/src/{application/graph-query-service.ts,interfaces/graph-explore.routes.ts}`, `packages/modules/curation/src/application/curation-service.ts`, contracts/frontend
- Test: `packages/modules/semantic/tests/advanced-bulk-governance.test.ts`

**Interfaces:** 跨操作治理建议/预检、批量审核与冲突处理编排；每次操作保留预览/审计/可回滚边界，不把治理操作退化为前端 Undo。

- [ ] **Step 1: Write failing tests** 治理建议聚合、批量审核权限/自审限制、审计记录完整、失败回滚/部分明细符合声明模式。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** service/路由/前端入口。
- [ ] **Step 4: Run tests PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(governance): add advanced batch governance"`

### Task 4.3: GraphRAG 与三项指标门禁

**Files:**
- Modify: `packages/modules/retrieval/src/{application/retrieval-service.ts,domain/retrieval.ts}`, `packages/modules/evaluation/src/**`, contracts/评估报告
- Test: evaluation 测试与 GraphRAG 指标基线测试

**Interfaces:** 检索计划从命中实体扩展 1～2 跳关系/事实/事件并与文档证据进入回答，不新增独立 API；验收报告输出证据支持率、错误关系传播率、引用准确率三项指标并设门禁阈值（阈值在评估配置中固定并与业务评审确认）。

- [ ] **Step 1: Write failing evaluation tests** 指标计算正确（固定样本集），关闭 GraphRAG 时检索结果与阶段 3 一致，开启时扩展受 ACL/预算/限深约束。
- [ ] **Step 2: Run tests fail。**
- [ ] **Step 3: Implement** 多跳检索计划扩展、指标评估任务与报告；不改动阶段 3 默认行为（配置开关）。
- [ ] **Step 4: Run tests PASS。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "feat(retrieval): add evaluated GraphRAG expansion"`

### Task 4.4: 更完整时间回放评估

**Files:**
- Create: `docs/superpowers/specs/` 评估记录/设计补充（若决定实现双时态，需先补设计评审）
- Test: 评估脚本/测试（基于阶段 1 修订历史样本）

**Interfaces:** 不改阶段 1 `as_of`/`recorded_as_of` 语义；评估完整历史回放的成本、正确性与需求缺口，形成是否立项结论；本期不默认实现完整双时态。

- [ ] **Step 1: Write evaluation checklist/tests** 样本覆盖修订、撤销、冲突、合并撤销；记录当前交集查询与完整回放差异。
- [ ] **Step 2: Run evaluation** 输出缺口/风险报告。
- [ ] **Step 3: Decide** 如立项需新设计评审，不在本计划内改 schema；否则保留现状并关闭评估项。
- [ ] **Step 4: Run `make check` 全部通过，更新 `docs/design/V3_3.0`～`V3_3.7` “当前实现状态”与 `V3_0_模块索引`/`AGENTS.md`。**
- [ ] **Step 5: Commit:** `git add -A && git commit -m "docs: record phase 4 evaluation and implemented status"`

---

## 阶段门禁与交付协议

- 每个阶段完成后运行 `make check`（四项全过）、迁移校验、负向测试与阶段交付契约检查，并回写对应设计文档“当前实现状态”。
- 阶段 0 交付契约：`OntologyResolverPort`、`EffectiveOntologyBindingPort`、`EntityOperationService`、`EntityRevisionStorePort`、Outbox 发布接口、对象状态机约束均有公开导出与接口测试；阶段 1/2 只能注入复用，不得各自实现。
- 阶段 1 交付契约：`AliasService`、`ResolutionMatcher`/候选生成 Port、`EntityOperationService` 完整操作 API（含幂等重试）、`EntityRevisionStorePort` 完整查询 API、`GraphSearchPort` 初版（必须使用授权上下文）。
- 阶段 2 交付契约：完整本体管理与升级 API/Port、规则校验 Port、`ExtractionRunService`、候选证据核验/`CandidatePublicationPort`、`PublishRecordService`。
- 阶段 3 交付契约：完整 `GraphSearchPort`、`GraphRetriever`、路径/子图查询 Port、导出 Port、MCP 工具注册。
- 阶段 4 交付契约：策略评估 Port、自动操作审计接口、GraphRAG 检索计划扩展与三项指标报告。
