# 统一存储地基 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付流式对象存储、作用域文件/媒体存储、统一目录/血缘、保留策略与幂等清理任务，作为后续记忆、插件存储和联邦查询的地基。

**Architecture:** 新增 `StreamingObjectStoragePort` 与 local/S3 流式实现；新增 `@corekg/storage`（`storage_files`、`media_derivatives`）和 `@corekg/catalog`（`catalog_assets`、`catalog_lineage_edges`、`retention_policies`）两个模块包。`@corekg/permission` 增加 `SensitivityGate`，所有文件列表/下载在 SQL 与下载入口下推权限。元数据库用迁移 `v3.4_0001__create_storage_foundation.sql`，清理任务走现有 `PostgresJobQueue`。

**Tech Stack:** TypeScript strict、Fastify、Kysely/PostgreSQL、Zod contracts、`@aws-sdk/client-s3`、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-20-storage-layer-design.md`

## Global Constraints

- 只新增 `packages/modules/storage`、`packages/modules/catalog`，不迁移或改写 `document.uploads`。
- 所有新表带 `org_id`、`namespace_id`（组织级/个人级为 `0`）、`public_id varchar(16)`、`status`、`created_at`、`updated_at` 与 `(namespace_id, status)` 索引；迁移只增不改。
- 公开 API 永不返回 `storage_uri`；对象 key 由服务端生成，拒绝客户端传入任意 key。
- 新代码只从模块 `src/index.ts` 公开导出；`backend/*` 只做组合注入。
- 敏感级别固定 `public | internal | confidential | restricted`；`confidential` 读取需 Namespace `write`，`restricted` 需 `sys_admin` 或显式资源 allow，过滤必须下推到 SQL。
- 测试连真实 PG 时用 `TEST_DATABASE_URL` 守卫，缺环境 skip；不依赖本机数据。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- **Range 越界与半成品流**：`open` 的 Range 超总长或 `start > end` 返回明确错误且不读全文件；`putStream` 中途失败不得留下可读对象；对应测试放 Task 1。
- **restricted/confidential 越权**：无 `write` 用户读 `confidential`、非管理员且无显式 allow 读 `restricted` 必须被拒绝，列表 SQL 不返回这些行；对应测试放 Task 2 与 Task 5/Task 6。
- **对象写入失败/元数据回滚**：对象存储成功但 DB 事务失败、或 DB 成功但对象删除失败时，不得暴露幽灵文件；清理任务可重入且不重复删或破坏新对象；对应测试放 Task 5 与 Task 7。
- **插件文件隔离**：`owner_kind='plugin'` 只能读写 `owner_key = plugin_key` 的文件；对应测试放 Task 5。
- **保留策略优先级与组织级权限**：Namespace 覆盖 > 组织覆盖 > 平台默认；组织级策略读写仅 `sys_admin`；对应测试放 Task 3 与 Task 4。

## File Structure

- 框架/适配器：`packages/framework/src/storage/streaming-object-storage.ts`、`packages/integrations/src/object-storage/{local-storage,s3-storage,factory}.ts`。
- 权限：`packages/shared/src/index.ts`、`packages/modules/permission/src/application/{permission-service,authorizer,sensitivity-gate}.ts`、`src/index.ts`。
- 目录模块：`packages/modules/catalog/src/{domain/catalog,application/catalog-service,application/ports,infrastructure/postgres-catalog.repository,interfaces/catalog.routes,module,index}.ts`、`packages/contracts/src/api/catalog.ts`。
- 存储模块：`packages/modules/storage/src/{domain/storage,application/file-service,application/cleanup-service,application/ports,infrastructure/postgres-storage.repository,interfaces/storage.routes,module,index}.ts`、`packages/contracts/src/api/storage.ts`。
- 迁移与装配：`database/migrations/v3.4_0001__create_storage_foundation.sql`、`backend/corekg/src/modules.ts`、`backend/workers/ts/src/{handlers,main}.ts`。
- 文档：`docs/design/V3_0_模块索引.md`、根 `AGENTS.md`。

---

### Task 1: 流式对象存储 Port 与适配器

**Files:**
- Create: `packages/framework/src/storage/streaming-object-storage.ts`
- Modify: `packages/framework/src/index.ts`, `packages/integrations/src/object-storage/{local-storage,s3-storage,factory}.ts`
- Test: `packages/integrations/tests/object-storage-stream.test.ts`

**Interfaces:**
- Produces（按设计 §7.1 原文）：
  - `PutStreamInput { key; body: AsyncIterable<Uint8Array>; contentType; contentLength? }`
  - `ByteRange { start: number; end?: number }`
  - `ObjectStream { body: AsyncIterable<Uint8Array>; contentType: string; size: number; range?: { start: number; end: number; total: number } }`
  - `StreamingObjectStoragePort extends ObjectStoragePort { putStream(input): Promise<PutObjectResult>; open(key, range?): Promise<ObjectStream>; stat(key): Promise<{ size: number; contentType: string }> }`
- local 与 S3 实现都声明 `implements StreamingObjectStoragePort`；`createObjectStorage()` 返回 `StreamingObjectStoragePort`。

- [ ] **Step 1: Write failing tests** in `packages/integrations/tests/object-storage-stream.test.ts`（临时目录 local，至少覆盖）：`putStream` 多块写入后 `stat` 的 size/contentType 正确；`open` 无 Range 读回原字节；`open(key, {start:2,end:4})` 返回 `range={start:2,end:4,total}` 且只含 `[2..4]` 字节；`start > end` 或 `start >= size` 抛 `Error("invalid_range")`；异步迭代器中途抛错后对象不存在（list/stat 失败）且无临时文件。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/integrations exec vitest run tests/object-storage-stream.test.ts`；预期类型/方法缺失。
- [ ] **Step 3: Implement** Port 类型并从 framework 导出；local 用 `createReadStream`/临时文件 `pipeline` 后 rename，Range 用 `open`/`createReadStream` 截取并在 finally 关闭；S3 用 `PutObjectCommand` 流式 Body、`GetObjectCommand` `Range` 和 `ContentLength`，返回 Node 流为 `AsyncIterable<Uint8Array>`；`stat` 用 `HeadObjectCommand`。写入失败时 local 删除临时文件，S3 上传失败尝试删除目标 key。
- [ ] **Step 4: Run test to verify it passes:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/framework/src/storage packages/framework/src/index.ts packages/integrations/src/object-storage packages/integrations/tests/object-storage-stream.test.ts && git commit -m "feat(storage): add streaming object storage port"`

### Task 2: 权限敏感级别判定

**Files:**
- Modify: `packages/shared/src/index.ts`（`ResourceType` 增加 `"file"`)
- Modify: `packages/modules/permission/src/application/{permission-service,authorizer}.ts`, `src/index.ts`
- Create: `packages/modules/permission/src/application/sensitivity-gate.ts`
- Test: `packages/modules/permission/tests/sensitivity-gate.test.ts`

**Interfaces:**
- Produces:
  - `AuthorizerPrincipal` 增加可选 `sysRole?: string`。
  - `PermissionService.explicitAllowResourceIds(input: VisibleIdsInput): Promise<Id[]>`：返回 `listAclResourceIds` 的 `allow` 扣除 `deny` 后的 ids。
  - `SENSITIVITY_LEVELS = ["public","internal","confidential","restricted"] as const`、`type SensitivityLevel`。
  - `SensitivityReadScope { levels: SensitivityLevel[]; restrictedAllowIds: Id[] }`。
  - `SensitivityGate.requireRead(input: { principal: AuthorizerPrincipal; namespaceId: number; sensitivity: SensitivityLevel; resourceType: ResourceType; resourceId?: Id }): Promise<void>`。
  - `SensitivityGate.readScope(input: { principal: AuthorizerPrincipal; namespaceId: number; action: "read" | "write" }): Promise<SensitivityReadScope>`：`read` 不可达直接 403；基础 `read` 允许 `public/internal`；`write` 权限允许 `confidential`；`sys_admin` 允许 `restricted` 全部，否则返回显式 allow 且未被 deny 的 file resource ids 并允许 `restricted`。
- `requireRead` 对 `public/internal` 调 `authorizer.require(action='read', resourceType='space', resourceId=namespaceId)`；`confidential` 改 `write`；`restricted` 非 `sys_admin` 时要求 `resourceId` 非空且在 `explicitAllowResourceIds` 且 `authorizer.require(action='read', resourceType='file', resourceId, namespaceId)` 通过。

- [ ] **Step 1: Write failing tests**：用真实 PG（`TEST_DATABASE_URL` skipIf）建 org/namespace/用户/角色/ACL：普通 reader 仅获得 `public/internal`；manager（有 write）获得 `confidential`；`sys_admin` 获得 `restricted`；非管理员用户对 file 显式 allow 获得对应 `restrictedAllowIds`，显式 deny 覆盖 allow；跨 org/不可达 namespace 抛 403。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/permission exec vitest run tests/sensitivity-gate.test.ts`；预期导出缺失。
- [ ] **Step 3: Implement** `explicitAllowResourceIds` 与 `createSensitivityGate(permissionService)`；导出新类型与工厂。保留 `AuthorizerPrincipal` 结构兼容。
- [ ] **Step 4: Run test to verify it passes:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/shared/src/index.ts packages/modules/permission && git commit -m "feat(permission): add sensitivity read gate"`

### Task 3: 迁移、包骨架与 Catalog 服务

**Files:**
- Create: `database/migrations/v3.4_0001__create_storage_foundation.sql`
- Create: `packages/modules/catalog/{package.json,tsconfig.json,tsconfig.build.json}`、`packages/modules/catalog/src/{domain/catalog.ts,application/catalog-service.ts,application/ports.ts,infrastructure/postgres-catalog.repository.ts,index.ts}`
- Test: `packages/modules/catalog/tests/catalog-service.test.ts`
- Modify: `docs/design/V3_0_模块索引.md`、根 `AGENTS.md`（包清单/模块表加入 `storage`、`catalog`）

**Interfaces:**
- 迁移建表严格按设计 §6.1 的 `storage_files`/`media_derivatives` 与 §6.2 的 `catalog_assets`/`catalog_lineage_edges`/`retention_policies`，含 CHECK、唯一/普通索引；不建 §6.3/§6.4 表。
- 导出域类型：`CatalogAssetType`、`LineageRelation`、`DataClass`、`RetentionPolicyValue { dataClass; retainDays; deleteMode; source: "namespace" | "organization" | "platform" }`、`CatalogAsset`、`LineageGraph`。
- `catalog/domain/catalog.ts` 导出 `PLATFORM_RETENTION_DEFAULTS: Record<DataClass, { retainDays: number; deleteMode: "soft_then_purge" | "tombstone_only" }>`，值与设计 §6.2 默认表逐项一致（含 `query_record=90`、`saved_query_result=365`、`audit=1095`）。
- `CatalogServicePort` 按设计 §8.1，并增加：
  - `setRetentionOverride(input: { orgId; namespaceId; dataClass; retainDays; deleteMode; actorId }): Promise<RetentionPolicyValue>`
  - `listAssets(input: { orgId; namespaceIds: number[]; assetTypes?: CatalogAssetType[]; sensitivityLevels: SensitivityLevel[]; restrictedAllowIds: number[]; limit: number; offset: number }): Promise<CatalogAsset[]>`
  - `getAsset(input: { orgId; assetPublicId: string; namespaceIds: number[] }): Promise<CatalogAsset>`
- 所有写操作单事务：`registerAsset` 重复活跃键返回既有记录，`archiveAsset` 软删 + 审计，`recordLineage` 写边 + 审计（不写正文），`setRetentionOverride` 按 `(org_id, namespace_id, data_class)` 新建 `version+1` 记录并归档旧行 + 审计。

- [ ] **Step 1: Write failing tests**（`TEST_DATABASE_URL` skipIf）：迁移可完整执行；`resolveRetention` 平台默认/组织覆盖/Namespace 覆盖优先级正确；`registerAsset` 幂等；`archiveAsset` 后活跃唯一键释放；`recordLineage`/`traceLineage` 返回边；`listAssets` 按 `namespaceIds`/`sensitivityLevels`/`restrictedAllowIds` 过滤且组织级资产仅 `sys_admin` 范围由调用方传入；策略覆盖写新版本与审计行。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/catalog exec vitest run tests/catalog-service.test.ts`；预期包/文件不存在。
- [ ] **Step 3: Implement** 迁移、包配置、domain 默认表与 scope 校验、Kysely 仓储、事务内 `writeAuditLog` 与 `PostgresOutboxWriter` 事件（`catalog.asset.registered`、`catalog.asset.archived`、`catalog.retention.changed`，只带 ids/哈希元数据）、`CatalogService`、`index.ts` 导出；更新文档包清单。
- [ ] **Step 4: Run test to verify it passes:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add database/migrations/v3.4_0001__create_storage_foundation.sql packages/modules/catalog docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "feat(catalog): add catalog lineage and retention foundation"`

### Task 4: Catalog 契约、路由与装配

**Files:**
- Create: `packages/contracts/src/api/catalog.ts`、`packages/modules/catalog/src/interfaces/catalog.routes.ts`、`src/module.ts`
- Modify: `packages/contracts/src/index.ts`, `packages/modules/catalog/src/index.ts`, `backend/corekg/src/modules.ts`
- Test: `packages/contracts/tests/catalog.test.ts`, `packages/modules/catalog/tests/catalog-routes.test.ts`

**Interfaces:**
- 契约：`catalogAssetListQuerySchema`（`namespace_id?`、`type?`、`limit?`、`offset?`）、`catalogAssetResponseSchema`（snake_case，无 `storage_uri`）、`catalogLineageResponseSchema`、`retentionPolicyUpdateSchema { data_class, retain_days: z.number().int().positive(), delete_mode: z.enum(["soft_then_purge","tombstone_only"]) }`。
- 路由：`GET /v3/catalog/assets`、`GET /v3/catalog/assets/:id`、`GET /v3/catalog/assets/:id/lineage`、`GET/PUT /v3/namespaces/:ns/retention-policies`（Namespace `write`）、`GET/PUT /v3/org/retention-policies`（仅 `sys_admin`）。
- `createCatalogModule(deps: { authenticator; spaces; authorizer; sensitivity?; permission? })`：`sensitivity` 可选；未注入时仅允许按 Namespace 读、列表过滤为调用者可读 namespaces 且 `public/internal/confidential` 按 `readScope` 计算。`CatalogModuleDeps` 用 `Resolvable<T>` 风格与现有模块一致。

- [ ] **Step 1: Write failing tests**：contracts 校验非法 retain_days/delete_mode/未知 asset type；路由测试（PG skipIf + fake authenticator/spaces/authorizer）读列表只返回可读 Namespace 资产；普通用户 PUT 组织策略 403、`sys_admin` 200；Namespace 策略需 `write`；响应不含 storage_uri。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/contracts exec vitest run tests/catalog.test.ts && pnpm --filter @corekg/catalog exec vitest run tests/catalog-routes.test.ts`。
- [ ] **Step 3: Implement** contracts schema/类型、路由解析 `:ns` public_id 与 principal、服务调用和 DTO 映射、module 装配；在 `backend/corekg/src/modules.ts` 注册 `createCatalogModule`（authenticator=tenancy，spaces=space directory，authorizer=permission，sensitivity=`createSensitivityGate`）。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/contracts/src/api/catalog.ts packages/contracts/tests/catalog.test.ts packages/contracts/src/index.ts packages/modules/catalog backend/corekg/src/modules.ts && git commit -m "feat(catalog): add catalog routes and backend wiring"`

### Task 5: Storage 文件服务与目录联动

**Files:**
- Create: `packages/modules/storage/{package.json,tsconfig.json,tsconfig.build.json}`、`packages/modules/storage/src/{domain/storage.ts,application/file-service.ts,application/ports.ts,infrastructure/postgres-storage.repository.ts,index.ts}`
- Test: `packages/modules/storage/tests/file-service.test.ts`

**Interfaces:**
- 域类型：`MediaKind = "text"|"table"|"image"|"audio"|"video"|"archive"|"other"`、`SensitivityLevel` 复用 permission 导出或本地同值联合、`StorageFile`（含 `publicId/orgId/namespaceId/ownerKind/ownerKey/purpose/filename/mimeType/mediaKind/sizeBytes/sha256/storageUri/sensitivity/metadata/retentionClass/expiresAt/status`）、`MediaDerivative`、`FileScope`、`PutFileInput` 按设计 §7.2。
- `FileService` 方法：
  - `putFile(input: PutFileInput, body: AsyncIterable<Uint8Array> | Buffer): Promise<StorageFile>`：白名单校验 `ownerKey`（`/^[A-Za-z0-9._:-]{1,128}$/` 且不含 `..`），生成 key `org/{orgId}/ns/{namespaceId}/files/{ownerKind}/{ownerKey}/{purpose}/{publicId}{ext}`，流式上传并计算 sha256/size；DB 写失败时调用对象 `delete` 补偿，出错向上抛。
  - `listFiles(input: { orgId; namespaceId; ownerKind?; ownerKey?; sensitivityLevels: SensitivityLevel[]; restrictedAllowIds: number[]; limit; offset }): Promise<StorageFile[]>`：SQL 内按 owner 与敏感级别过滤。
  - `getFile(input: { orgId; namespaceId; publicId }): Promise<StorageFile>`；`open(input, range?): Promise<ObjectStream>`（`deleted/expired` 抛 404，不返回 uri）；`signedUrl(publicId, expiresSeconds)`；`softDelete(input)` 写审计。
  - `registerDerivative(input: { orgId; namespaceId; filePublicId; derivativeKind; body; mimeType; metadata?; createdBy? }): Promise<MediaDerivative>`：继承原文件 `sensitivity`，写 `media_derivatives` 与对象。
  - `registerBundle(input: { orgId; namespaceId; displayName: string; filePublicIds: string[]; createdBy; sensitivity? }): Promise<CatalogAsset>`：调用注入 `CatalogServicePort.registerAsset({assetType:"file_bundle", ownerModule:"storage", ownerKey: publicId, retentionClass:"generic_file", ...})`。
- 所有写操作写审计和 Outbox（`storage.file.created`、`storage.file.deleted`、`storage.derivative.created`），敏感级别继承；`owner_kind='plugin'` 时 `retention_class` 默认 `plugin_file`。

- [ ] **Step 1: Write failing tests**（PG skipIf + local storage adapter）：put/open 字节一致且返回无 `storage_uri`；非法 ownerKey/`../` 拒绝；sha256/size 正确；软删后 open 404；对象写入失败不落库、DB 写入失败对象被删（fake storage 注入失败）；列表过滤 confidential/restricted 与 owner；插件 ownerKey 隔离；派生文件继承 sensitivity；bundle 创建目录资产。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/storage exec vitest run tests/file-service.test.ts`；预期包不存在。
- [ ] **Step 3: Implement** domain/repo/service/ports/index；`FileServiceDeps` 注入 `Db`、`StreamingObjectStoragePort`、可选 `CatalogServicePort`、`now`；事务边界在 application，对象写入在事务外、失败补偿；导出公开类型。
- [ ] **Step 4: Run test to verify it passes:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/storage && git commit -m "feat(storage): add scoped file and media service"`

### Task 6: Storage 契约、路由与装配

**Files:**
- Create: `packages/contracts/src/api/storage.ts`、`packages/modules/storage/src/interfaces/storage.routes.ts`、`src/module.ts`
- Modify: `packages/contracts/src/index.ts`, `packages/modules/storage/src/index.ts`, `backend/corekg/src/modules.ts`
- Test: `packages/contracts/tests/storage.test.ts`, `packages/modules/storage/tests/storage-routes.test.ts`

**Interfaces:**
- 契约：`storageFileResponseSchema`（`id` 为 public_id，含 `filename/mime_type/media_kind/size_bytes/sensitivity/status/created_at`，禁 `storage_uri`）、`storageFileListResponseSchema`、`storageUploadQuerySchema`（`purpose`、`media_kind`、`sensitivity?`、`retention_class?`）、`mediaDerivativeResponseSchema`。
- 路由（均先认证、解析 `:ns`、按 `SensitivityGate` 校验，再调用 service）：
  - `POST /v3/namespaces/:ns/files`：`multipart/form-data` 单文件流式上传（使用 `@fastify/multipart` 注册，边读边传给 `putFile`，超限返回 413，不整文件缓冲）。
  - `GET /v3/namespaces/:ns/files`：按 `readScope` 下推过滤，query 分页。
  - `GET /v3/namespaces/:ns/files/:id/download`：支持 `Range` 头，返回流式响应与 `Content-Range/Accept-Ranges`，`sensitivity` 按 `requireRead` 判定，`deleted` 404。
  - `DELETE /v3/namespaces/:ns/files/:id`：需 `write`。
  - `POST/GET /v3/namespaces/:ns/files/:id/derivatives`：写需 `write`，读按原文件权限。
  - `POST /v3/namespaces/:ns/file-bundles`：需 `write`，返回目录资产 public_id。
- `createStorageModule(deps: { storage: StreamingObjectStoragePort; authenticator; spaces; authorizer; sensitivity; catalog? })`。

- [ ] **Step 1: Write failing tests**：contracts 校验响应/上传字段；路由测试（PG skipIf + fake storage/authenticator/authorizer）覆盖流式上传多块内容、下载 Range 206 与非法 Range 400/416、无 read 403、confidential 需 write、restricted 仅 admin/allow、软删后 404、响应 JSON 不含 `storage://` 或 `file://` 或 `storage_uri`。
- [ ] **Step 2: Run tests to verify fail:** `pnpm --filter @corekg/contracts exec vitest run tests/storage.test.ts && pnpm --filter @corekg/storage exec vitest run tests/storage-routes.test.ts`。
- [ ] **Step 3: Implement** contracts、路由（`app.register(multipart)` 仅本模块或使用现有多部分依赖，限制单文件与大小）、module 装配与 backend 注入（`storage: createObjectStorage()`、`catalog: (db) => ...` 用 CatalogService 实例或占位 port，需与 Task 4 接口一致）。
- [ ] **Step 4: Run tests:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/contracts/src/api/storage.ts packages/contracts/tests/storage.test.ts packages/contracts/src/index.ts packages/modules/storage backend/corekg/src/modules.ts && git commit -m "feat(storage): add storage routes and backend wiring"`

### Task 7: 保留清理任务与 Worker 装配

**Files:**
- Create: `packages/modules/storage/src/application/cleanup-service.ts`
- Modify: `packages/modules/storage/src/index.ts`, `packages/modules/storage/src/application/ports.ts`, `backend/workers/ts/src/{handlers,main}.ts`
- Test: `packages/modules/storage/tests/cleanup-service.test.ts`

**Interfaces:**
- 常量：`STORAGE_CLEANUP_QUEUE = "maintenance"`、`STORAGE_CLEANUP_JOB_TYPE = "storage_cleanup"`。
- `CleanupService.run(input: { orgId?: number; now?: Date }): Promise<{ expiredFiles: number; purgedObjects: number; failed: number }>`：
  - 用 `CatalogServicePort.resolveRetention` 按文件 `retention_class` 和文件归属判断 `expires_at` 或策略超过 `retain_days`；`delete_mode='soft_then_purge'` 先置 `status='expired'`（派生文件同步 `archived/expired`），再幂等删除对象存储 key，成功后置 `objects_purged_at`（若表无此列，新增在迁移中？本表用 `metadata` 记录不推荐；在迁移新增 `purged_at timestamptz` 可接受但需同时更新计划 Task 3 迁移；为避免改迁移，使用 `status='deleted'` 与审计幂等：只删除处于 `expired` 且 `storage_uri` 非空的行，成功后置 `storage_uri=''`、`status='deleted'`）。
  - `tombstone_only` 只标记过期不改对象；任务失败不抛整批，返回失败计数并依赖 Job 重试。
- `createStorageCleanupHandler(deps)` 返回 `JobHandler`，解析 job payload `{ orgId?; now? }`。

- [ ] **Step 1: Write failing tests**（PG skipIf + local storage）：过保留期文件先 `expired` 后对象删除并最终 `deleted`；重复执行不重复删对象且不伤及其他文件；`delete_mode='tombstone_only'` 保留对象；对象删除失败保留行供重试并返回 failed；派生记录同步处理；handler 调用 service 一次。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/storage exec vitest run tests/cleanup-service.test.ts`。
- [ ] **Step 3: Implement** CleanupService、handler 导出；在 `backend/workers/ts/src/handlers.ts` 注册 `[STORAGE_CLEANUP_JOB_TYPE]` 并注入 storage/catalog 仓储；`main.ts` 默认 `JOB_QUEUES` 增加 `maintenance`。
- [ ] **Step 4: Run test:** 同 Step 2 命令 + `pnpm --filter @corekg/workers exec vitest run`（若无测试至少 typecheck）；全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/modules/storage backend/workers/ts && git commit -m "feat(storage): add idempotent retention cleanup job"`

### Task 8: 文档收口与全量检查

**Files:**
- Modify: `docs/design/V3_0_模块索引.md`、根 `AGENTS.md`（补充 storage/catalog 包与 `v3.4_0001` 迁移说明）
- Test: 复用前序测试；无新业务测试。

- [ ] **Step 1: Update docs**：包清单加入 `storage`/`catalog` 职责与迁移 `v3.4_0001`；`AGENTS.md` 业务模块列表同步（不改其他用户未提交改动）。
- [ ] **Step 2: Run full checks:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build`；预期全部 PASS（无 `TEST_DATABASE_URL` 时 DB 用例 skip，仍须无失败）。
- [ ] **Step 3: Commit:** `git add docs/design/V3_0_模块索引.md AGENTS.md && git commit -m "docs(storage): document storage foundation modules"`

## Self-Review

- 覆盖设计 §7 流式 Port、§7.2 文件服务、§8 目录/血缘/保留、§6.1/6.2 表与 §15 清理任务；§9/§10/§11 分别由后三份计划覆盖。
- 类型/命名保持一致：敏感级别统一使用 `SensitivityLevel`；保留策略统一 `RetentionPolicyValue`；文件服务与路由统一 `public_id` 对外。
