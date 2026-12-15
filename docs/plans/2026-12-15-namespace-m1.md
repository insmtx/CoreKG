# Namespace M1 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 `Organization → Namespace` 两层与 `namespace_id` 作用域替换旧 Workspace/Space 概念，让标签与词表归命名空间所有，并移除全局「基础配置」入口。

**Architecture:** 按 `docs/design/V3_0_命名空间与插件架构.md` 分 Expand → Migrate → Contract：先新增 `namespaces` 与各表 `namespace_id` 并回填，再切换 `tenancy`/`permission`/业务模块与契约/前端，最后在 Contract 发布窗口清理旧结构。本文只覆盖 M1（容器与配置归属）；插件管理与处理工作流界面另出 M2 计划。

**Tech Stack:** TypeScript、Fastify、Kysely、PostgreSQL、Zod、React、Vite、Vitest、pnpm/turbo。

**Spec:** `docs/design/V3_0_命名空间与插件架构.md`、`docs/design/V3_0_产品与交互方案.md`

## Global Constraints

- 严格 TypeScript，禁止用 `any` 或忽略类型错误；只从模块 `src/index.ts` 导入其他模块。
- 迁移 forward-only，不改 `database/migrations/` 历史文件；Expand 阶段不 DROP/RENAME 旧表列；每个脚本单事务、按 `docs/contributing/migration-spec.md` 命名。
- 所有业务表带 `org_id` 与 `namespace_id`（或可推导父外键），建 `(namespace_id, status)` 索引；对外只暴露 `public_id`，域服务不接受 `public_id`。
- 任何返回知识/计数/聚合/检索结果的接口必须下推权限过滤，禁止先取后滤。
- 标签、同义词、行业名词均为 Namespace 级；不保留组织级隐式运行时回退；有旧数据时在一个发布前明确回填归属。
- 阶段完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- 旧 `knowledge_spaces` 行回填 `namespaces` 与各表 `namespace_id` 时，内部 id 必须保持一致，否则既有外键与 `id_mappings` 会错位。
- 原组织级 `tag_groups`/`tags`/`lexicon_entries` 归属必须明确到一个目标 namespace；无命名空间的组织不能被静默丢弃或抛启动错误。
- 跨命名空间权限：列表、计数、检索联想、标签树、词表详情都必须拒绝其他命名空间的 id，不能靠前端隐藏。
- 过渡期旧 `/v3/spaces` 适配路由不能要求 `workspace` 参数，也不能写出旧 `workspace_id`。
- 事件 envelope、任务 payload、pipeline profile 升级后，旧字段兼容读取不能导致重复处理或漏处理。

---

### Task 1: Expand 迁移（namespaces 与新隔离列）

**Files:**
- Create: `database/migrations/v3.2_0003__expand_namespace.sql`
- Modify: `packages/framework/src/db/client.ts`（若生成类型需登记；不手改生成文件则运行现有生成流程）
- Test: `packages/modules/tenancy/tests/migrations.test.ts`（新增断言）、`packages/modules/pipeline/tests/migrations.test.ts`

**Interfaces:**
- Produces 表 `namespaces(id, public_id, org_id, name, description, status, created_by, created_at, updated_at)`，唯一索引 `uk_namespaces_public_id`、`uk_namespaces_org_name(org_id, lower(name))`、`idx_namespaces_org_status`。
- Produces 所有带 `space_id` 的表的可空 `namespace_id bigint` 列（首批包括 `space_grants`、`audit_logs`、`role_bindings`、`resource_acl`、`policy_rules`、`api_key_scopes`、`jobs`、`outbox_events`、`documents`、`document_versions`、`document_nodes`、`evidences`、`sources`、`source_versions`、`sync_records`、`excel_sheets`、`passages`、`chunks`、`chat_sessions`、`qa_pairs`、`uploads`、`entities`、`entity_aliases`、`relations`、`facts`、`events`、`resolution_candidates`、`entity_merges`、`entity_splits`、`knowledge_graphs`、`extraction_runs`、`candidates`、`review_tasks`、`publish_records`、`api_call_logs`、`api_quotas`、`processing_profiles`、`pipeline_runs`、`pipeline_steps`）。
- Produces `tag_groups`、`tags`、`lexicon_entries` 的 `namespace_id bigint` 列及 `(namespace_id, status)` 索引。

- [ ] **Step 1: 写迁移回填失败测试**
  - 在 tenancy 迁移测试构造 `knowledge_spaces` 两行（同一 org），运行全部迁移后断言 `namespaces` 同行数、同 `id/public_id/org_id/name`。
  - 构造 `tag_groups`/`lexicon_entries` 组织级数据，断言迁移后 `namespace_id` 指向该 org 最早活跃命名空间；无活跃命名空间时断言创建了一个 `name='默认命名空间'` 的命名空间并完成回填。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `pnpm --filter @corekg/tenancy test -- migrations`
  - Expected: FAIL（`namespaces` 不存在）。
- [ ] **Step 3: 编写 Expand 迁移**
  - 创建 `namespaces` 并从 `knowledge_spaces` 拷贝 id/public_id/org_id/name/description/status/created_at/updated_at（description 为空时用 `''`，created_by 默认 0），显式写 id 后 `setval`。
  - 按上面的表清单 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS namespace_id bigint` 并 `UPDATE ... SET namespace_id = space_id`；为每张表建 `(namespace_id, status)` 索引（无 status 列的表按现有时间列不建该索引，需在脚本注释说明）。
  - 给 `tag_groups`/`tags`/`lexicon_entries` 加 `namespace_id`；按 org 选 `knowledge_spaces` 最早 `status='active'` 的 space id，没有则插入一个默认 namespace 再回填；建 `(namespace_id, status)` 索引。
  - 不删除 `knowledge_workspaces`、`knowledge_spaces`、旧 `space_id` 与旧约束。
- [ ] **Step 4: 运行迁移测试确认通过**
  - Run: `pnpm --filter @corekg/tenancy test -- migrations && pnpm --filter @corekg/pipeline test -- migrations`
  - Expected: PASS，连续执行两次迁移无错误。
- [ ] **Step 5: Commit**
  - `git add database/migrations/v3.2_0003__expand_namespace.sql packages/modules/tenancy/tests/migrations.test.ts && git commit -m "feat: expand namespace schema"`

### Task 2: 契约新增 Namespace 与插件/标签/词表作用域

**Files:**
- Create: `packages/contracts/src/api/namespaces.ts`
- Modify: `packages/contracts/src/api/index.ts`、`tags.ts`、`lexicon.ts`、`documents.ts`、`sources.ts`、`excel.ts`、`entity.ts`、`fact.ts`、`retrieval.ts`、`packages/contracts/src/events/envelope.ts`
- Test: `packages/contracts/tests/namespaces.test.ts`

**Interfaces:**
- Produces `namespaceCreateSchema = z.object({ name: z.string().min(1).max(200), description: z.string().max(2000).optional() })`、`NamespaceResponse { id, name, description, status, created_at, is_admin }`。
- Produces 目标字段 `namespace_id` / `namespace_ids` 的 schema；旧字段 `space_id` / `space_ids` 在过渡期保留为 optional deprecated，由适配层映射。

- [ ] **Step 1: 写契约测试**：校验 namespace create/list 响应 schema；校验 `retrievalQuerySchema` 接受 `namespace_ids` 且拒绝空数组；校验事件 envelope 同时含 `namespace_id`（旧 `space_id` 可选）。
- [ ] **Step 2: 运行测试确认失败**：`pnpm --filter @corekg/contracts test -- namespaces` → FAIL。
- [ ] **Step 3: 在 contracts 实现 schema 与类型**，并在 `src/api/index.ts` 导出。
- [ ] **Step 4: 运行测试通过**：`pnpm --filter @corekg/contracts test && pnpm --filter @corekg/contracts typecheck`。
- [ ] **Step 5: Commit**：`git commit -m "feat: add namespace contracts"`

### Task 3: Tenancy 去掉 Workspace 与旧 Space，新增 Namespace

**Files:**
- Modify: `packages/modules/tenancy/src/domain/tenancy.ts`、`application/ports.ts`、`application/tenancy-service.ts`、`application/auth-service.ts`、`application/bootstrap-service.ts`、`infrastructure/postgres-tenancy.repository.ts`、`interfaces/tenancy.routes.ts`、`space-writer.ts`、`tests/*`
- Test: `packages/modules/tenancy/tests/namespace-crud.test.ts`（新增），删除/改写 `space-crud.test.ts`、`space-directory.test.ts` 中的 workspace 断言

**Interfaces:**
- Produces `interface Namespace { id; publicId; orgId; name; description; status; createdAt }`；删除 `Workspace` 与旧 `SpaceType` 概念。
- Produces `TenancyService.listNamespaces(principal)`、`createNamespace(principal, { name, description? })`、`getNamespace(principal, publicId)`、`updateNamespace(...)`、`archiveNamespace(...)`；`resolveNamespaces(orgId, publicIds)`、`publicIdsOf(orgId, ids)`。
- Produces 路由 `GET/POST /v3/namespaces`、`GET/PATCH/DELETE /v3/namespaces/:id`、`GET/PUT /v3/namespaces/:id/acl`；过渡期 `/v3/spaces` 作为内部别名映射到同一实现，忽略 `workspace` 参数；`/v3/workspaces` 返回 404/移除。

- [ ] **Step 1: 写失败测试**
  - `POST /v3/namespaces` 只传 `{name}` 成功；同 org 重名 409；不传 workspace。
  - `GET /v3/namespaces` 只返回当前用户可见的命名空间；非管理员不可更新/归档其他命名空间（403/404）。
  - 创建者自动绑定为命名空间 manager；注册/初始化不再创建 workspace。
- [ ] **Step 2: 运行测试确认失败**：`pnpm --filter @corekg/tenancy test -- namespace` → FAIL。
- [ ] **Step 3: 实现 domain/ports/repository/service/routes 与 bootstrap/auth 调整**：查询/写入 `namespaces`（写路径使用 `namespace_id` 回填对应 `knowledge_spaces` 到 Contract 阶段为止由适配写入），不再读写 `knowledge_workspaces`；旧 `/v3/spaces` 兼容路由调用同一 namespace service。
- [ ] **Step 4: 运行测试通过**：`pnpm --filter @corekg/tenancy test && pnpm --filter @corekg/tenancy typecheck`。
- [ ] **Step 5: Commit**：`git commit -m "feat: replace workspace/space with namespaces in tenancy"`

### Task 4: Permission 与 Document/Source/Pipeline 切到 namespace_id

**Files:**
- Modify: `packages/modules/permission/src/**`（`role_bindings`/`resource_acl`/`policy_rules` 仓储与 ACL 入参改 `namespaceId`）、`packages/modules/document/src/**`（文档、标签、excel、uploads 全部 `namespace_id` 读写与权限调用）、`packages/modules/source/src/**`、`packages/modules/pipeline/src/**`、`packages/modules/processing/src/**`、`packages/modules/passage/src/**`、`packages/modules/evidence/src/**`
- Test: 各包现有测试更新 + 新增 `packages/modules/document/tests/tag-namespace.test.ts`、`packages/modules/source/tests/namespace-isolation.test.ts`

**Interfaces:**
- Consumes Task 1 的 `namespace_id` 列、Task 3 的 Namespace 服务/公开类型。
- Produces 这些模块的域/仓储/路由使用内部 `namespaceId` 参数；对外 DTO 使用 `namespace_id`（旧 `space_id` 适配由接口层映射）。

- [ ] **Step 1: 写失败测试**：同一 org 两个 namespace 分别建标签/来源/文档/处理 profile，断言互相不可见、列表总数正确、跨 namespace ACL 写入被拒；标签字典与文档打标只能在同一 namespace 内关联。
- [ ] **Step 2: 运行测试确认失败**：`pnpm --filter @corekg/document test -- namespace` 等。
- [ ] **Step 3: 模块内逐包改字段与 SQL**：`space_id` → `namespace_id`、`spaceId` → `namespaceId`；权限过滤改用 `namespace_id` 并保留接口层旧字段兼容映射；`tag_groups/tags/document_tags` 唯一约束与查询按 namespace 限定；pipeline profile 默认解析按 namespace+content_kind。
- [ ] **Step 4: 运行测试通过**：`pnpm --filter @corekg/permission test && pnpm --filter @corekg/document test && pnpm --filter @corekg/source test && pnpm --filter @corekg/pipeline test && pnpm --filter @corekg/processing test && pnpm --filter @corekg/passage test && pnpm --filter @corekg/evidence test`。
- [ ] **Step 5: Commit**：`git commit -m "refactor: switch core modules to namespace_id"`

### Task 5: 标签与词表归 Namespace + 权限校验

**Files:**
- Modify: `packages/modules/document/src/application/tag-service.ts`、`infrastructure/postgres-tag.repository.ts`、`interfaces/tag.routes.ts`、`src/domain/tag.ts`
- Modify: `packages/modules/retrieval/src/application/lexicon-service.ts`、`infrastructure/postgres-lexicon.repository.ts`、`interfaces/lexicon.routes.ts`、`application/retrieval-service.ts`
- Test: `packages/modules/retrieval/tests/lexicon-namespace.test.ts`、`packages/modules/document/tests/tag-namespace.test.ts`

**Interfaces:**
- Consumes `Namespace` 与权限 authorizer。
- Produces `/v3/namespaces/:namespaceId/tags...`（或现有路径统一带 namespace 上下文）的标签/词表 CRUD；`LexiconService.expand({ orgId, namespaceId, query })`；`TagService` 所有入参增加 `namespaceId`。
- Produces 标签分类/标签/词表管理权限要求 namespace 可写（manager/owner）；文档打标仍要求文档写权限。

- [ ] **Step 1: 写失败测试**：两个 namespace 的同名标签/同义词均允许创建且互不串；同 namespace 重名 409；无 namespace 写权限的用户创建标签/词表返回 403；跨 namespace 引用标签 id 打标返回 400/404；检索改写只使用当前 namespace 词表。
- [ ] **Step 2: 运行测试确认失败**。
- [ ] **Step 3: 实现服务/仓储/路由改造**：查询全部带 `namespace_id`，唯一索引冲突继续映射 409；词表 expansion 按 namespace 取 active 条目；组织级数据回填规则已在 Task 1，不再做组织级 fallback。
- [ ] **Step 4: 运行测试通过**：`pnpm --filter @corekg/document test && pnpm --filter @corekg/retrieval test`。
- [ ] **Step 5: Commit**：`git commit -m "feat: scope tags and lexicon to namespaces"`

### Task 6: Retrieval/Chat/Semantic/InsGraph 与旧适配层统一命名空间

**Files:**
- Modify: `packages/modules/retrieval/src/**`、`context/src/**`、`chat/src/**`、`semantic/src/**`、`extraction/src/**`、`curation/src/**`、`gateway/src/**`、`backend/corekg/src/legacy/**`、`backend/insgraph/src/**`、`backend/workers/ts/**`
- Test: 各包测试与 `backend/corekg/tests`（若存在），`tests/integration/` 夹具更新

**Interfaces:**
- Consumes Task 2/3/4/5 的类型与 `namespace_id`。
- Produces `RetrievalInput.spaceIds` 改为 `namespaceIds`（内部 Port 字段同步），检索/上下文/会话模式使用 `namespace_ids`；V2 `forest_id` 经 legacy 适配层映射为 `namespace_id`；图谱容器直接使用命名空间，不再依赖 `type='graph'` 特例。

- [ ] **Step 1: 写失败测试**：检索/聊天只返回已授权 namespace 文档；多 namespace 检索冲突词表只使用共享规则且结果带 namespace 标识；旧 `forestSearch` 适配仍能解析并映射到 namespace；`space_id` 旧事件 payload 兼容读取不重复处理。
- [ ] **Step 2: 实现模块与适配层切换**：事件 envelope 增加 `namespace_id` 并兼容读取旧字段；gateway/legacy 只保留 `forest → namespace` 映射；图谱/抽取/审核查询按 namespace 隔离。
- [ ] **Step 3: 运行测试通过**：`pnpm --filter @corekg/retrieval test && pnpm --filter @corekg/chat test && pnpm --filter @corekg/semantic test && pnpm --filter @corekg/extraction test && pnpm --filter @corekg/curation test && pnpm --filter @corekg/gateway test`。
- [ ] **Step 4: Commit**：`git commit -m "refactor: unify retrieval and semantics on namespace"`

### Task 7: 前端 Namespace 入口、移除全局基础配置与旧 space 界面

**Files:**
- Modify: `frontend/web/src/router/index.tsx`、`components/Layout/SidebarWrapper/index.tsx`、`pages/settings/SettingsSidebar/index.tsx`、`pages/settings/layout.tsx`、`pages/settings/{TagGroup,Tag,Synonym,IndustryTerm}/**`、`api/v3/domains/{docs,search,workspace,graph}.ts`、`pages/app/**`（文档树/知识选择/会话的 `space_id` 字段）
- Test: `frontend/web/tests/features.test.ts`、`frontend/web/tests/legacy-search.test.ts`、新增 `frontend/web/tests/namespace-ui.test.tsx`

**Interfaces:**
- Consumes contracts 中的 `NamespaceResponse`、`namespace_id`/`namespace_ids`。
- Produces 路由 `/namespaces`、`/namespaces/:id/*`（概览/来源/文档/工作流/能力/设置）；`/v3/workspaces` 调用移除；设置页中的标签/词表入口只在当前 namespace 上下文中展示。

- [ ] **Step 1: 写失败测试**：用户下拉菜单不再渲染「基础配置」；普通用户看不到组织设置入口；创建命名空间请求体只有 `name`；切换命名空间后列表请求携带对应 `namespace_id`；无权限成员看不到/打不开标签词表管理页。
- [ ] **Step 2: 实现路由/菜单/页面与 legacy 命令映射**，删除 `SettingsSidebar` 中基础配置合并逻辑与 `api/v3/domains/workspace.ts` 调用；旧 `forest.*` 命令映射到 namespace API。
- [ ] **Step 3: 运行前端测试与类型检查**：`pnpm --filter @corekg/web test && pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint`。
- [ ] **Step 4: Commit**：`git commit -m "feat: namespace UI and scoped tag/lexicon settings"`

### Task 8: Contract 清理与全量验证

**Files:**
- Create: `database/migrations/v3.2_0004__contract_namespace.sql`
- Modify: `packages/contracts/src/**`（移除 deprecated `space_id`/`space_ids` 与旧路由）、`packages/modules/*/src/**`、`backend/**`、`frontend/web/src/**`、`docs/design/V3_1.2` 等对应设计文档
- Test: 全量测试 + 集成/迁移测试

**Interfaces:**
- Consumes 前序所有任务完成后的稳定 `namespace_id` 路径。
- Produces 最终契约：无 `space_id`/`workspace`/旧 `knowledge_spaces` 运行时引用。

- [ ] **Step 1: 确认旧字段无读写**：`rg "space_id|spaceId|/v3/spaces|/v3/workspaces|knowledge_spaces|knowledge_workspaces" packages backend frontend database tests`，仅允许保留在历史迁移、兼容适配映射与迁移兼容读窗口测试中。
- [ ] **Step 2: 新增 Contract 迁移**：停写窗口后删除旧 `workspace_id`、旧 `space_id`、`knowledge_workspaces`、`knowledge_spaces` 及旧索引；按迁移规范标注审批/说明。
- [ ] **Step 3: 清理兼容层**：删除 `/v3/spaces` 过渡别名与旧事件字段读取；保留 `forest → namespace` 旧接口适配。
- [ ] **Step 4: 全量验证**：
  - `pnpm lint`
  - `pnpm typecheck`
  - `pnpm test`
  - `pnpm build`
  - `cd tests/integration && pnpm test`（如环境提供真实依赖；缺环境按规范 skip）
- [ ] **Step 5: Commit**：`git commit -m "chore: remove legacy workspace and space contract"`

## 后续计划（不在本计划内）

- M2：`namespace_plugins` 启停、插件 manifest/配置 UI、处理工作流 profile 编辑器与运行记录界面、统一来源插件入口。
- M3：表格/QA/图谱能力插件全部迁入命名空间菜单，清理旧前端页面与兼容页。
