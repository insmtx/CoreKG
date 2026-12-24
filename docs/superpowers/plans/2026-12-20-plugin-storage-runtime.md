# 第三方插件存储与运行时 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让第三方插件以独立服务运行，仅通过作用域令牌使用平台托管的文件、带索引 JSON 集合与查询源能力，并具备配额、隔离、审计和可撤销令牌。

**Architecture:** `plugin` 模块新增插件服务登记、令牌签发/撤销、运行时令牌鉴权与 `/v3/plugin-runtime/v1` 路由；`@corekg/storage` 扩展插件配额、JSON 集合与记录服务，文件复用阶段 1 的 `FileService` 与 `StreamingObjectStoragePort`。插件不能接触核心库连接、桶凭据或自建 Schema；令牌只存哈希并绑定 `(org_id, namespace_id, plugin_key)`。插件查询源声明存 `plugin_services.capabilities`，对阶段 4 暴露 `PluginServiceDirectory` 与带 HMAC 签名的 `PluginServiceInvoker`。

**Tech Stack:** TypeScript strict、Fastify、Kysely/PostgreSQL（JSONB + GIN）、Zod contracts、Node `fetch`/`node:crypto`、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-20-storage-layer-design.md`

## Global Constraints

- 迁移为 `v3.4_0003__create_plugin_storage.sql`，建 `plugin_collections`、`plugin_records`、`plugin_storage_quotas`、`plugin_services`（含 `capabilities jsonb`）、`plugin_service_tokens`；只增不改。
- 令牌只保存 SHA-256 哈希，明文仅签发响应返回一次；默认 90 天、最长 365 天，可撤销、可轮换；每次运行时请求校验令牌未过期/未撤销、插件在目标 Namespace 启用、`owner_key = plugin_key`。
- 同一 Namespace 内插件只能读写自己 `plugin_key` 的集合/文件；所有列表/下载/记录查询强制带 `plugin_key` 作用域，不先取后滤。
- 插件 endpoint 仅允许 `http/https`，复用 `assertPublicHttpUrl`/`isPrivateHost`；私网 host 必须在部署配置 `PLUGIN_ALLOWED_HOSTS` 白名单中。
- JSON 集合不提供任意 SQL/自定义 DDL；等值过滤走 GIN 包含查询，范围过滤在集合作用域内完成；单记录/集合记录数/总字节受配额限制。
- 审计/事件不写数据正文、令牌明文、endpoint 凭据；失败授权也写审计。
- 模块公开边界只从 `src/index.ts` 导出；不新增 worker 队列。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- **跨插件/跨 Namespace 访问**：插件 A 的令牌读取插件 B 的文件/集合、或用 Namespace X 令牌访问 Namespace Y 必须 401/403/404，且列表不泄露存在性；对应测试放 Task 3/Task 5。
- **令牌撤销/过期/权限范围**：撤销或过期后旧令牌立即失效；`storage:read` 令牌不能上传/删除；`query:register` 与 `storage:*` 不可互相越权；对应测试放 Task 2/Task 3。
- **配额与上传失败补偿**：超记录数/字节/单条大小返回 413/409 且不部分写入；流式上传失败不留半成品对象和配额泄漏；对应测试放 Task 4。
- **SSRF 与 endpoint 校验**：非 http(s)、私网未在白名单、重定向到私网必须拒绝；查询调用有超时/字节上限；对应测试放 Task 2/Task 6。
- **集合过滤与分页**：未声明字段过滤、范围条件、超限分页、更新并发不能绕过插件作用域或配额；对应测试放 Task 4/Task 5。

## File Structure

- 迁移/契约：`database/migrations/v3.4_0003__create_plugin_storage.sql`、`packages/contracts/src/api/plugin-runtime.ts`、`packages/contracts/src/index.ts`、`packages/contracts/tests/plugin-runtime.test.ts`。
- 插件模块：`packages/modules/plugin/src/{domain/plugin-service.ts,application/{plugin-service,plugin-service-registry,plugin-token-service,plugin-runtime-auth,plugin-service-invoker,ports}.ts,infrastructure/{postgres-plugin-service.repository,postgres-plugin-token.repository}.ts,interfaces/{plugin-service.routes,plugin-runtime.routes}.ts,module.ts,index.ts}`。
- 存储扩展：`packages/modules/storage/src/{domain/plugin-storage.ts,application/{plugin-quota-service,plugin-collection-service}.ts,infrastructure/{postgres-plugin-collection.repository,postgres-plugin-quota.repository}.ts,index.ts}`。
- 装配/文档：`backend/corekg/src/modules.ts`、`docs/design/V3_0_模块索引.md`、根 `AGENTS.md`、`deployment/env/` 示例（`PLUGIN_ALLOWED_HOSTS`、`PLUGIN_CALLBACK_SECRET`）。

---

### Task 1: 插件存储迁移、契约与域模型

**Files:**
- Create: `database/migrations/v3.4_0003__create_plugin_storage.sql`
- Create: `packages/contracts/src/api/plugin-runtime.ts`、`packages/contracts/tests/plugin-runtime.test.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `packages/modules/plugin/src/domain/plugin-service.ts`、`packages/modules/storage/src/domain/plugin-storage.ts`
- Test: 随 Task 2/4 的 DB 测试覆盖迁移；本任务新增 contracts/域单测

**Interfaces:**
- 表按设计 §6.1/§9：`plugin_services` 唯一活跃 `(namespace_id, plugin_key)`，含 `endpoint`、`plugin_version`、`capabilities jsonb NOT NULL DEFAULT '{}'`、`status active|disabled`；`plugin_service_tokens` 含 `token_hash varchar(64) UNIQUE`、`scopes jsonb NOT NULL`、`expires_at`、`revoked_at`、`status`；`plugin_collections` 唯一活跃 `(namespace_id, plugin_key, name)` + `indexed_fields jsonb` + `quota_records`/`quota_bytes`；`plugin_records` 索引 `(namespace_id, collection_id, status)` 与 GIN `data jsonb_path_ops`；`plugin_storage_quotas` 唯一 `(namespace_id, plugin_key)`。
- `plugin/domain/plugin-service.ts`：`PluginRuntimeScope = "storage:read" | "storage:write" | "query:register" | "query:execute"`、`PluginServiceRecord`、`PluginTokenRecord`、`PLUGIN_TOKEN_DEFAULT_DAYS = 90`、`PLUGIN_TOKEN_MAX_DAYS = 365`、`PLUGIN_QUERY_CAPABILITY_KEY = "query_source"`。
- `storage/domain/plugin-storage.ts`：`PLUGIN_DEFAULT_MAX_BYTES = 100 * 1024 * 1024`、`PLUGIN_DEFAULT_MAX_RECORDS = 10_000`、`MAX_RECORD_BYTES = 64 * 1024`、`COLLECTION_INDEXED_FIELDS_MAX = 16`、`PluginCollection`、`PluginRecord`、`PluginQuota`、`QuerySourceCapability { name; description?; input_schema; limits? }`。
- 契约（snake_case Zod）：插件服务登记 `{ endpoint, plugin_version, capabilities? }`、令牌签发 `{ scopes: PluginRuntimeScope[], expires_in_days?: 1..365, rotate?: boolean }`、令牌签发响应 `{ token, token_id, expires_at, scopes }`；JSON 集合创建/列表、记录写入/更新/查询、插件文件响应、查询源能力声明 schema。

- [ ] **Step 1: Write failing tests**：contracts 拒绝非法 scope、空 scopes、`expires_in_days` 0/366、非法 endpoint 形状、非法集合字段名；domain 常量与配额默认值断言；索引字段上限校验 helper `validateIndexedFields(fields: unknown): string[]`（只允许 `[A-Za-z_][A-Za-z0-9_]{0,63}` 且不重复）。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/contracts exec vitest run tests/plugin-runtime.test.ts`。
- [ ] **Step 3: Implement** 迁移、contracts、两个域文件与校验 helper；migration 通过后续 DB 测试执行。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add database/migrations/v3.4_0003__create_plugin_storage.sql packages/contracts/src/api/plugin-runtime.ts packages/contracts/tests/plugin-runtime.test.ts packages/contracts/src/index.ts packages/modules/plugin/src/domain/plugin-service.ts packages/modules/storage/src/domain/plugin-storage.ts && git commit -m "feat(plugin): add plugin storage schema and contracts"`

### Task 2: 插件服务登记与令牌签发/撤销

**Files:**
- Create: `packages/modules/plugin/src/application/{ports.ts,plugin-service-registry.ts,plugin-token-service.ts}`、`src/infrastructure/{postgres-plugin-service.repository,postgres-plugin-token.repository}.ts`、`src/interfaces/plugin-service.routes.ts`
- Modify: `packages/modules/plugin/src/{module.ts,index.ts}`
- Test: `packages/modules/plugin/tests/plugin-service-registration.test.ts`

**Interfaces:**
- `PluginServiceRegistry.register({ orgId; namespaceId; pluginKey; actorId; endpoint; pluginVersion; capabilities? }): Promise<PluginServiceRecord>`：校验 plugin 在 `NamespacePluginGate` 已启用（未启用抛 `409 plugin_disabled`）、endpoint `assertPublicHttpUrl` + 私网才查 `allowedHosts`（注入 `allowedHosts: string[]`）；同 `(namespace, plugin_key)` 更新 endpoint/version/capabilities 并保留审计；能力声明 `query_source` 用 `QuerySourceCapability` 校验；写审计 `plugin.service.registered`。
- `PluginServiceRegistry.list(orgId, namespaceId)`、`getActive(orgId, namespaceId, pluginKey)`。
- `PluginTokenService.issue({ orgId; namespaceId; pluginKey; actorId; scopes; expiresInDays?; rotate? }): Promise<{ token: string; tokenId: string; expiresAt: Date; scopes }>`：生成 `createId()` 明文令牌前缀 `ckp_` + 32 字节 base64url，存储 `sha256(token)`；`rotate=true` 撤销该服务旧 active 令牌后签发新令牌；默认 90 天、超 365 抛 400；`revoke({ orgId; namespaceId; pluginKey; tokenId; actorId })` 置 `revoked_at/status='revoked'`；写审计但永不记录明文令牌。
- `PluginTokenService.authenticate(token: string): Promise<PluginRuntimePrincipal | undefined>` 供 Task 3 使用；`PluginRuntimePrincipal { tokenId; orgId; namespaceId; pluginKey; scopes: PluginRuntimeScope[]; expiresAt }`，查询 token hash 同时校验 `revoked_at IS NULL`、`expires_at > now()`、关联 service `status='active'`。
- 路由（需用户认证）：`POST/PUT /v3/namespaces/:ns/plugins/:key/service`（Namespace `write` + gate）、`POST /v3/namespaces/:ns/plugins/:key/tokens`（Namespace `write` + gate）、`DELETE /v3/namespaces/:ns/plugins/:key/tokens/:tokenId`（Namespace `write` + gate）。返回令牌仅签发响应含一次明文；所有响应/审计无 token hash。

- [ ] **Step 1: Write failing tests**（PG skipIf + fake gate）：未启用插件登记/签发返回 409；非法 endpoint/私网未白名单拒绝；登记后 list 返回；签发默认 90 天、365 合法、366 拒绝；响应只含一次明文且 DB 存哈希不等于明文；rotate 后旧令牌 authenticate 返回 undefined；revoke 后失效；无 `write` 权限 403；审计不含明文。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/plugin exec vitest run tests/plugin-service-registration.test.ts`。
- [ ] **Step 3: Implement** 两个仓储、registry/token service、路由、module 依赖增加 `gate`/`allowedHosts` 与装配；导出 service/ports。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/plugin && git commit -m "feat(plugin): add service registration and scoped tokens"`

### Task 3: 运行时令牌鉴权

**Files:**
- Create: `packages/modules/plugin/src/application/plugin-runtime-auth.ts`
- Modify: `packages/modules/plugin/src/index.ts`
- Test: `packages/modules/plugin/tests/plugin-runtime-auth.test.ts`

**Interfaces:**
- `PluginRuntimeAuthenticator.authenticate(request: FastifyRequest): Promise<PluginRuntimePrincipal>`：读取 `Authorization: Bearer <token>`；无/格式错 401 `unauthenticated`；`PluginTokenService.authenticate` 返回 undefined 401 `invalid_plugin_token`；每次校验 `gate.isEnabled(principal.namespaceId, principal.pluginKey)`，禁用 403 `plugin_disabled`；解析 `:ns` 时必须与 principal 绑定 Namespace 的 public_id 一致（否则 403 `namespace_mismatch`，不泄露存在性）；校验 scope 提供的 `requireScope(scope)`（不含 403 `plugin_scope_denied`）。
- 写失败鉴权审计（`plugin.runtime.denied`，仅 tokenId/pluginKey/org/namespace/原因）。

- [ ] **Step 1: Write failing tests**：缺 header/错前缀 401；未知/过期/撤销令牌 401；插件在 Namespace 禁用 403；令牌绑定 Namespace 与路径 `:ns` 不一致 403；scope 不足 403；成功返回 principal；所有失败写审计且不含令牌明文。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/plugin exec vitest run tests/plugin-runtime-auth.test.ts`。
- [ ] **Step 3: Implement** authenticator 与 scope 检查 helper；导出类型供后续路由/阶段 4 使用。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/plugin && git commit -m "feat(plugin): authenticate plugin runtime tokens"`

### Task 4: 插件文件配额、JSON 集合与记录服务

**Files:**
- Create: `packages/modules/storage/src/application/{plugin-quota-service.ts,plugin-collection-service.ts}`、`src/infrastructure/{postgres-plugin-quota.repository,postgres-plugin-collection.repository}.ts`
- Modify: `packages/modules/storage/src/{application/file-service.ts,application/ports.ts,index.ts}`
- Test: `packages/modules/storage/tests/plugin-storage-service.test.ts`

**Interfaces:**
- `PluginQuotaService`：
  - `get(orgId, namespaceId, pluginKey): Promise<PluginQuota>`：无行时返回平台默认；`set({ orgId; namespaceId; pluginKey; actorId; maxBytes; maxRecords }): Promise<PluginQuota>`（写审计）。
  - `assertFileUpload(input: { orgId; namespaceId; pluginKey; sizeBytes }): Promise<void>` 统计 `storage_files` 活跃插件文件字节（`owner_kind='plugin' and owner_key=pluginKey`）与 quota；超限抛 `413 plugin_quota_exceeded`。
  - `assertCollectionRecord(input: { orgId; namespaceId; pluginKey; collectionId; newRecordBytes }): Promise<void>` 检查集合 `quota_records`/`quota_bytes` 与记录数/字节；超限抛 `409 plugin_quota_exceeded`。
- `FileService` 扩展 `putPluginFile(principal, input)`：调用 `assertFileUpload` 后按 `ownerKind='plugin', ownerKey=principal.pluginKey` 走 `putFile`；`listPluginFiles(principal, filter)`、`openPluginFile(principal, publicId, range?)`、`deletePluginFile(principal, publicId)` 均强制 `namespace_id=principal.namespaceId and owner_kind='plugin' and owner_key=principal.pluginKey`（跨插件返回 404）。`FileService` 依赖 `PluginQuotaService?`。
- `PluginCollectionService`：
  - `createCollection(principal, input: { name; indexed_fields: string[]; quota_records?; quota_bytes? }): Promise<PluginCollection>`：校验 name `/^[A-Za-z][A-Za-z0-9_-]{0,63}$/`、字段 helper；超集合配额/字段数拒绝；写 `plugin_collections` + `plugin_collection.registered` outbox/audit（`plugin_key=principal.pluginKey`）。
  - `listCollections(principal)`、`deleteCollection(principal, collectionPublicId)` 强制 plugin_key + namespace；删除软删集合并软删其记录。
  - `putRecord(principal, collectionPublicId, recordPublicId | undefined, data)`：校验 data 为对象且序列化 ≤ `MAX_RECORD_BYTES`、顶层键必须在 `indexed_fields`（未声明字段拒绝 400）；超额检查后事务写 `plugin_records`；更新只允许同集合同插件。
  - `queryRecords(principal, collectionPublicId, query: { where?: Array<{ field; op: "eq" | "gte" | "lte"; value }>, limit: 1..100, offset })`：等值条件用 SQL `data @> jsonb` GIN，范围条件用 `data->>'field'` 数值/文本比较；强制 `namespace_id/collection_id/status='active'`；返回 items + next_offset。
  - `deleteRecord(principal, collectionPublicId, recordPublicId)` 软删；所有失败授权写审计（含 `plugin.runtime.denied`）。
- 事件只带 ids/计数/字段名，不带 record data。

- [ ] **Step 1: Write failing tests**（PG skipIf + fake/local storage）：上传插件文件落在 `owner_kind='plugin', owner_key=pluginKey` 且其他插件 open/list/delete 404；超 byte 配额 413 且无半成品对象；集合创建重复名 409、字段非法/超 16 拒绝；记录未声明字段 400、超 `MAX_RECORD_BYTES` 413、集合记录数/字节配额拒绝且事务回滚；等值/范围过滤与分页正确、跨插件集合返回 404；软删记录不可查；审计无正文。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/storage exec vitest run tests/plugin-storage-service.test.ts`。
- [ ] **Step 3: Implement** quota/collection repositories & services、FileService 插件方法与 owner 隔离、index 导出；注入 Db/StreamingObjectStoragePort/CatalogServicePort? 不需要 catalog。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/storage && git commit -m "feat(storage): add plugin quota collections and records"`

### Task 5: 插件运行时文件与集合路由

**Files:**
- Create: `packages/modules/plugin/src/interfaces/plugin-runtime.routes.ts`
- Modify: `packages/modules/plugin/src/{module.ts,index.ts}`、`backend/corekg/src/modules.ts`
- Test: `packages/modules/plugin/tests/plugin-runtime-routes.test.ts`

**Interfaces:**
- 路由统一前缀 `/v3/plugin-runtime/v1/namespaces/:ns`，所有路由 `preHandler: pluginRuntimeAuth.authenticate`，并 `requireScope`：
  - 文件：`POST /files`（`storage:write`，流式 multipart 单文件，调用 `putPluginFile`，返回文件元数据且无 `storage_uri`）；`GET /files`（`storage:read`，分页，强制 owner 隔离）；`GET /files/:id/download`（`storage:read`，支持 Range 206）；`DELETE /files/:id`（`storage:write`）。
  - JSON 集合：`POST /collections`、`GET /collections`、`DELETE /collections/:id`（写/读 scope 对应）；`POST /collections/:id/records`、`PUT /collections/:id/records/:recordId`、`POST /collections/:id/records/query`、`DELETE /collections/:id/records/:recordId`；全部写 `storage:write` 或读 `storage:read`。
  - 错误响应遵循框架 `AppError`：401/403/404/409/413/400，不返回 SQL/内部 id/uri。
- `PluginModuleDeps` 增加 `storagePlugin: PluginRuntimeStoragePort`（结构性接口包含 `putPluginFile/listPluginFiles/openPluginFile/deletePluginFile` 与集合方法）以及 `allowedHosts`/`callbackSecret`；`backend/corekg` 注入 storage 模块构造的服务实例（通过 `onServices`/holder 复用，避免循环依赖）。
- 在 `backend/corekg/src/modules.ts` 注册扩展后的 `createPluginModule`。

- [ ] **Step 1: Write failing tests**（PG skipIf，使用 fake storage port 或真实 storage 服务，注册 `@fastify/multipart`）：token 缺/错 scope 401/403；跨插件/跨 Namespace 读取 404/403 且列表为空；上传后下载 Range 206；删除后 404；集合 CRUD/记录查询分页与过滤；响应不泄露 `storage_uri`/内部 id；禁用插件后运行时请求 403。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/plugin exec vitest run tests/plugin-runtime-routes.test.ts`。
- [ ] **Step 3: Implement** 运行时路由、module 依赖与装配、backend 注入 storage 服务与配置 `PLUGIN_ALLOWED_HOSTS`（逗号分隔）读取；导出 runtime route 注册与 port。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/plugin backend/corekg/src/modules.ts && git commit -m "feat(plugin): add runtime storage HTTP API"`

### Task 6: 插件查询源声明与调用 Port

**Files:**
- Create: `packages/modules/plugin/src/application/{plugin-service-invoker,plugin-service-directory}.ts`
- Modify: `packages/modules/plugin/src/{interfaces/plugin-runtime.routes.ts,module.ts,index.ts}`
- Test: `packages/modules/plugin/tests/plugin-service-invoker.test.ts`

**Interfaces:**
- 运行时路由 `PUT /v3/plugin-runtime/v1/namespaces/:ns/query-sources/:name`（需 `query:register`）：校验 `QuerySourceCapability`（`name` 与 path 一致、input_schema 为对象、limits 上限），写入 `plugin_services.capabilities.query_source`（按名称映射为对象），写审计与 outbox；`GET` 用 `storage:read` 返回当前声明；`DELETE` 移除声明。
- `PluginServiceDirectory`（公开 Port，供阶段 4）：
  - `listQuerySources({ orgId; namespaceId }): Promise<Array<{ pluginKey; pluginVersion; endpoint; capability: QuerySourceCapability }>>`
  - `findActive({ orgId; namespaceId; pluginKey })`
- `PluginServiceInvoker`（公开 Port）：
  - `invoke(input: { orgId; namespaceId; pluginKey; path: string; body: unknown; timeoutMs?: number; maxBytes?: number }): Promise<{ status: number; body: unknown; elapsedMs: number }>`
  - 只调用已登记 active service 的 endpoint；拼接 `path` 必须为以 `/` 开头的相对路径且不得改变 origin（解析后用 URL 前缀校验）；请求头 `X-CoreKG-Org-Id`、`X-CoreKG-Namespace-Id`、`X-CoreKG-Plugin-Key`、`X-CoreKG-Request-Id`、`X-CoreKG-Timestamp`、`X-CoreKG-Signature`（`HMAC-SHA256(callbackSecret, timestamp + "\n" + method + "\n" + path + "\n" + rawBody)` 的 hex）；`redirect: "manual"` 拒绝 3xx；超时默认 15000ms、响应字节默认 5MB 超限抛 `plugin_response_too_large` / `plugin_timeout`；`callbackSecret` 为空时拒绝调用（500 `plugin_callback_secret_missing`）。
  - 每次调用写审计 `plugin.service.invoked`（pluginKey/path/status/elapsed/字节数，不写 body）。
- `backend/corekg` 构造 `createPluginServiceDirectory(db)` 与 `createPluginServiceInvoker({ db, callbackSecret: process.env.PLUGIN_CALLBACK_SECRET ?? "" })` 并暴露给阶段 4 holder；部署示例补 `PLUGIN_ALLOWED_HOSTS` 与 `PLUGIN_CALLBACK_SECRET`。

- [ ] **Step 1: Write failing tests**：声明 schema 合法/非法、无 `query:register` 403、`DELETE` 移除；`listQuerySources` 只返回当前 Namespace 插件；invoker 用本地 `http.createServer` 验证签名头可复算、headers 正确、收到 body；超时/超字节/3xx/跨 origin path 拒绝；未登记/禁用插件拒绝；审计无 body。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/plugin exec vitest run tests/plugin-service-invoker.test.ts`。
- [ ] **Step 3: Implement** 声明路由、directory、invoker、module 装配与配置示例；导出 ports 供阶段 4 使用。
- [ ] **Step 4: Run test:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/plugin backend/corekg/src/modules.ts deployment/env docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "feat(plugin): expose plugin query source directory and invoker"`

### Task 7: 文档收口与全量检查

**Files:**
- Modify: `docs/design/V3_0_模块索引.md`、根 `AGENTS.md`（补充插件存储表、配额、令牌与 `PLUGIN_ALLOWED_HOSTS`/`PLUGIN_CALLBACK_SECRET`）
- Test: 复用前序测试。

- [ ] **Step 1: Update docs**（不覆盖用户未提交改动）。
- [ ] **Step 2: Run full checks:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build`；预期全部 PASS。
- [ ] **Step 3: Commit:** `git add docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "docs(plugin): document plugin runtime storage"`

## Self-Review

- 覆盖设计 §6.1 插件集合/配额表、§9 插件服务登记/令牌/运行时文件与 JSON 集合/配额/审计/查询源声明与调用；验收标准中“独立服务、作用域令牌、无法获取 DB/桶凭据、配额与审计生效”均由 Task 2–6 覆盖。
- 类型一致性：`PluginRuntimePrincipal`、`PluginRuntimeScope`、`PluginRuntimeStoragePort`、`PluginServiceDirectory`、`PluginServiceInvoker` 在任务间签名一致；阶段 4 直接消费最后两个 Port。
