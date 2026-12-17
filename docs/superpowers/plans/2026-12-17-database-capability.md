# 数据库能力复刻实施计划（duolo 核心 → corekg）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 corekg 复刻 duolo 数据库系统的统一执行内核、连接生命周期、连接级 `read/ask/write` 授权、持久化审批闭环、Agent MCP 工具与活动记录，并接入现有面板。

**Architecture:** 继续留在 `packages/modules/source` 与 `packages/integrations`，不新建模块；执行内核由面板和 Agent 共用，审批/授权/历史全部落 PostgreSQL；Agent 工具通过新增 `/v3/database/*` HTTP 路由，在现有 Namespace `space read` ACL 外层内再按 API Key 连接级授权；MCP 只调用这组路由。

**Tech Stack:** TypeScript（strict）、Fastify、Kysely `sql` 模板、Zod contracts、PostgreSQL、`pg`、`mysql2`（MySQL/MariaDB）、Node 22 内置 `node:sqlite`、Vitest、React + Ant Design、i18next。

**Spec:** `docs/superpowers/specs/2026-12-17-database-capability-design.md`

## Global Constraints

- 不新建依赖或模块包；SQLite 用 Node >=22 内置 `node:sqlite`（已知 ExperimentalWarning，需在计划实现中确认可用），PG/MySQL/MariaDB 复用 `pg`/`mysql2`。
- 所有表带 `org_id`、`namespace_id`、`public_id`、`status`，建 `(namespace_id, status)` 索引；迁移 forward-only，新增脚本命名 `v3.3_0003__expand_database_capability.sql`，不改旧脚本。
- 所有 SQL/查询/记录都按 `org_id`、`namespace_id` 过滤；不得用 `public_id` 代替内部外键。
- 连接串只存 `SOURCE_*` 引用，真实 DSN 只在集成层 `readSecret` 读取；日志、错误消息、事件 payload 不含 SQL 原文、参数值、结果、DSN、驱动原始错误文本。
- 现有 Namespace ACL 不放松：Agent/API Key 调用数据库工具前必须通过现有 `space read` 权限（含 `api_key_scopes`）；连接授权不创建/修改 `api_key_scopes`。
- 只读路径不受 `source.database` 停用影响；用户写/测试/授权/收藏变更/审批处理与全部 Agent 路由在插件停用时返回 409 `plugin_disabled`。
- 只读查询不写库；写入/审批/授权/记录修改与对应的 outbox 事件同一事务；外部 SQL 执行完成后单独开事务写记录与事件。失败也记录，事件字段只含 id、计数、哈希、耗时、布尔、枚举。
- 测试连真实 PG/MySQL/MariaDB 时用环境变量守卫，缺环境 `describe.skipIf`，不提交依赖本机数据的测试。
- 四项完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

1. **连接目标被环境变量悄悄换掉**：同一 `dsn_ref` 的值改成另一台服务器时，旧审批处理必须失败/不可用、旧历史按目标指纹不可见，不能执行到新目标。
2. **SQLite 本地文件信任边界**：不存在的路径不得被创建、相对路径/非绝对路径拒绝、`ATTACH/PRAGMA/load_extension` 与多语句拒绝，写入事务失败整体回滚。
3. **数值精度与空值**：>2^53 整数、DECIMAL/NUMERIC、二进制、日期时间在查询/审批回放中不丢精度；NULL 输出必须是 `null` 而非 `""`。
4. **池化连接会话污染**：超时/只读事务/写入失败归还连接池后，不能把只读或超时设置留给下一次请求。
5. **审批并发与一次性**：两个管理员同时点击、Agent 重复领取、授权变更或连接轮换时，同一请求最多执行一次且旧答复失效。

---

## File Structure

**Contracts / SDK**
- Modify: `packages/contracts/src/api/database-connections.ts`（驱动、DTO、请求 schema）
- Modify: `packages/contracts/src/events/registry.ts`（新事件与样例）
- Modify: `packages/contracts/sdk/src/mcp.ts`（6 个数据库工具）
- Test: `packages/contracts/tests/database-connections.test.ts`、`packages/contracts/tests/events.test.ts`、`packages/contracts/sdk/tests/mcp-tools.test.ts`

**Integrations / 执行内核**
- Create: `packages/integrations/src/source-connectors/database-types.ts`
- Create: `packages/integrations/src/source-connectors/database-values.ts`
- Create: `packages/integrations/src/source-connectors/database-engine.ts`
- Create: `packages/integrations/src/source-connectors/database-pg.ts`
- Create: `packages/integrations/src/source-connectors/database-mysql.ts`
- Create: `packages/integrations/src/source-connectors/database-sqlite.ts`
- Modify: `packages/integrations/src/source-connectors/database.ts`、`database-query.ts`
- Test: `packages/integrations/tests/database-engine-values.test.ts`、`database-engine-sqlite.test.ts`、`database-engine-drivers.test.ts`、`database-query-validator.test.ts`、`source-connectors-database.test.ts`

**Source 模块**
- Modify: `packages/modules/source/src/domain/connection.ts`
- Create: `packages/modules/source/src/domain/database-grant.ts`、`database-request.ts`
- Modify: `packages/modules/source/src/application/connection-ports.ts`、`connection-service.ts`
- Create: `packages/modules/source/src/application/database-grant-ports.ts`、`database-grant-service.ts`
- Create: `packages/modules/source/src/application/database-history-ports.ts`、`database-history-service.ts`
- Create: `packages/modules/source/src/application/database-execution-service.ts`
- Create: `packages/modules/source/src/application/database-request-ports.ts`、`database-request-service.ts`
- Create: `packages/modules/source/src/application/database-agent-service.ts`
- Create: `packages/modules/source/src/application/namespace-access.ts`
- Create: `packages/modules/source/src/infrastructure/postgres-database-grant.repository.ts`、`postgres-database-history.repository.ts`、`postgres-database-request.repository.ts`、`postgres-database-cleanup.repository.ts`
- Modify: `packages/modules/source/src/infrastructure/postgres-connection.repository.ts`
- Modify: `packages/modules/source/src/interfaces/database.routes.ts`、`source.routes.ts`、`module.ts`、`index.ts`
- Create: `packages/modules/source/src/interfaces/database-agent.routes.ts`
- Test: `connection-service.test.ts`、`database-routes.test.ts`、`database-grants.test.ts`、`database-history.test.ts`、`database-requests.test.ts`、`database-agent.test.ts`、`database-request-concurrency.test.ts`（真实 PG 守卫）

**Permission / Tenancy / Backend**
- Modify: `packages/modules/permission/src/application/permission-service.ts`、`infrastructure/postgres-permission.repository.ts`、`application/ports.ts`
- Create: `packages/modules/tenancy/src/infrastructure/postgres-api-key-directory.ts`、`packages/modules/tenancy/src/application/api-key-directory.ts`
- Modify: `backend/corekg/src/modules.ts`（注入 NamespaceAccess、ApiKeyDirectory）

**Migration**
- Create: `database/migrations/v3.3_0003__expand_database_capability.sql`
- Test: `packages/modules/source/tests/database-schema.test.ts`（真实 PG 守卫）

**Frontend / Docs**
- Modify: `frontend/web/src/api/v3/domains/database.ts`
- Modify: `frontend/web/src/v3/pages/namespace/DatabaseConnectionsPage.tsx`
- Create: `frontend/web/src/v3/pages/namespace/database/ConnectionFormModal.tsx`、`SchemaBrowser.tsx`、`SqlWorkspace.tsx`、`RequestsPanel.tsx`、`GrantsPanel.tsx`
- Test: `frontend/web/tests/database-ui.test.tsx`
- Modify: `docs/design/V3_0_命名空间与插件架构.md`、`docs/decisions/2026-12-04-v3-baseline.md`、`docs/design/V3_4.2_MCP与SDK.md`、`docs/design/V3_0_模块索引.md`、`docs/design/V3_1.6_事件.md`

---

### Task 1: Contracts 与事件基础

**Files:**
- Modify: `packages/contracts/src/api/database-connections.ts`
- Modify: `packages/contracts/src/events/registry.ts`
- Test: `packages/contracts/tests/database-connections.test.ts`, `packages/contracts/tests/events.test.ts`

**Interfaces:**
- Produces:
  - `DATABASE_DRIVERS = ["postgres","mysql","mariadb","sqlite"] as const`
  - `DATABASE_GRANT_LEVELS = ["read","ask","write","none"] as const`
  - `databaseConnectionCreateSchema`: `name?`（trim min1 max128）、`driver`、`dsn_ref`（`SOURCE_*`）、`schema_name?`（空或标识符，max128）、`allowed_tables`（数组，可为空 `[]`）
  - `databaseConnectionResponseSchema`: 上述字段 + `last_test_ok: boolean|null`、`last_tested_at: string|null`、`allowed_tables` 可为空
  - `databaseQueryResponseSchema.rows`: `(string | null)[][]`；新增可选 `affected: number`、`record_id?: string`
  - `databaseConnectionTestResponseSchema`: `connection_status`、`failure_reason`、`version`、`table_count`、`tables_truncated`、`elapsed_ms`
  - `databaseTableInfoSchema = { name: string }`；`databaseColumnInfoSchema = { name, data_type, nullable, primary_key }`
  - 请求/响应 schema：`databaseAccessRequestCreateSchema`、`databaseRequestResolveSchema`、`databaseRequestResponseSchema`、`databaseGrantListResponseSchema`、`databaseGrantSetSchema`、`databaseRecordResponseSchema`、`databaseSavedQuerySchema`
  - 新事件 `db.statement.executed`、`db.request.queued`、`db.request.resolved`、`database.grant.changed`，并给 `db.query.executed` 补可选 `principal_kind`、`action`、`success`、`error_code`

- [ ] **Step 1: 写失败测试**：在 `database-connections.test.ts` 断言四种驱动、空白名单、可空 row 单元格、测试响应扩展字段均通过；在 `events.test.ts` 断言新增事件能用 `parseEvent` 解析样例且 payload 不含 `sql`/`params`/`result` 字段。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/contracts test`，期望因导出/schema 尚不存在失败。
- [ ] **Step 3: 实现 schema 与事件注册**：按 Interfaces 导出所有 schema，事件注册与 `eventSamples` 同步；不要手改 `dist` 或生成文件。
- [ ] **Step 4: 运行通过检查**：`pnpm --filter @corekg/contracts test`，期望全部 PASS。
- [ ] **Step 5: Commit**：`git add packages/contracts/src packages/contracts/tests && git commit -m "feat(contracts): add database capability schemas and events"`

---

### Task 2: 数据库能力迁移与持久化模型

**Files:**
- Create: `database/migrations/v3.3_0003__expand_database_capability.sql`
- Test: `packages/modules/source/tests/database-schema.test.ts`

**Interfaces:**
- Produces tables/columns：
  - `database_connections`: `ck_database_connections_driver` 放宽为四驱动；新增 `last_test_ok boolean`、`last_tested_at timestamptz`
  - `database_connection_grants`: `id, public_id, org_id, namespace_id, connection_id FK, api_key_id FK nullable, level(read|ask|write|none), status(active|archived), created_by, created_at, updated_at`；默认唯一 `(connection_id) WHERE api_key_id IS NULL AND status='active'`，覆盖唯一 `(connection_id, api_key_id) WHERE api_key_id IS NOT NULL AND status='active'`，`(namespace_id,status)` 索引
  - `database_query_requests`: `id, public_id, org_id, namespace_id, connection_id nullable FK, api_key_id FK, request_kind(access|execute), action(query|execute) nullable, reason, sql, params jsonb, params_text, target_hash, status(pending|executing|granted|completed|denied|failed|unknown|unavailable), answer jsonb nullable, response_expires_at, resolved_by nullable, resolved_at, consumed_at nullable, expires_at, created_at, updated_at`；部分唯一 `(api_key_id) WHERE status IN ('pending','executing')`，`(namespace_id,status)` 索引
  - `database_query_records`: `id, public_id, org_id, namespace_id, connection_id, principal_kind, principal_id, action(schema|query|execute), sql, sql_complete boolean, parameterized boolean, sql_sha256, success boolean, error_code, row_count, affected_rows nullable, elapsed_ms, truncated boolean, target_hash, result jsonb nullable, request_public_id nullable, status default 'active', created_at`；`(namespace_id,status)` 索引
  - `database_saved_queries`: `id, public_id, org_id, namespace_id, connection_id, created_by, sql, sql_sha256, status(active|archived), created_at, updated_at`；唯一 `(connection_id, sql_sha256) WHERE status='active'`，`(namespace_id,status)` 索引

- [ ] **Step 1: 写失败测试**：`database-schema.test.ts` 用 `describe.skipIf(!process.env.DATABASE_URL)`，执行迁移断言四张新表、字段、关键唯一/部分索引与 `database_connections` 新列存在；`driver` 允许 `sqlite` 并拒绝 `oracle`。
- [ ] **Step 2: 运行失败检查**：在无 `DATABASE_URL` 时确认 skip；有测试库时 `pnpm --filter @corekg/source test -- database-schema.test.ts` 期望因表不存在失败。
- [ ] **Step 3: 写 forward-only 迁移**：`ALTER TABLE ... DROP CONSTRAINT`/`ADD CONSTRAINT` 放宽 driver；创建四张新表及上述索引；所有 `public_id` 用 `varchar(16)`，全部带 `org_id`/`namespace_id` 和必要约束。
- [ ] **Step 4: 运行通过检查**：有测试 PG 时运行 `pnpm --filter @corekg/source test -- database-schema.test.ts` 期望 PASS；无环境时确认 skip。
- [ ] **Step 5: Commit**：`git add database/migrations/v3.3_0003__expand_database_capability.sql packages/modules/source/tests/database-schema.test.ts && git commit -m "feat(database): expand database capability schema"`

---

### Task 3: 执行内核基础与 SQLite 驱动

**Files:**
- Create: `packages/integrations/src/source-connectors/database-types.ts`、`database-values.ts`、`database-sqlite.ts`、`database-engine.ts`
- Modify: `packages/integrations/src/source-connectors/database-query.ts`
- Test: `packages/integrations/tests/database-engine-values.test.ts`、`database-engine-sqlite.test.ts`

**Interfaces:**
- Produces:
  - `DatabaseDriver = "postgres" | "mysql" | "mariadb" | "sqlite"`
  - `DatabaseEngineTarget = { driver: DatabaseDriver; dsn: string; schema: string; allowedTables: readonly string[] }`
  - `DatabaseQueryResult = { columns: string[]; rows: (string | null)[][]; truncated: boolean; rowCount: number; elapsedMs: number; affected?: number }`
  - `DatabaseTableInfo = { name: string }`
  - `DatabaseColumnInfo = { name: string; dataType: string; nullable: boolean; primaryKey: boolean }`
  - `DatabaseTestResult = { version: string; tableCount: number; tablesTruncated: boolean; elapsedMs: number }`
  - `validateDatabaseParams(params: unknown): unknown[]`（数组 ≤256，元素 null/boolean/number/string，超 ±(2^53−1) 整数必须是字符串，拒绝 object/array）
  - `formatDatabaseCell(value: unknown, driver: DatabaseDriver): string | null`（null/undefined→null，bytea/blob→`0x`+hex，numeric/decimal 文本保真，Date→ISO，object→JSON）
  - `runDatabaseQuery(target, input:{sql, params?}): Promise<DatabaseQueryResult>`、`runDatabaseExecute(...)`、`describeDatabaseTables(target,{search?,offset?})`、`describeDatabaseColumns(target,table)`、`testDatabaseEngine(target)`、`databaseTargetFingerprint(target)`、`readDatabaseTableRows(target, table, offset, limit)`
  - SQLite 限制：只接受绝对路径且已存在文件（`sqlite:/abs` 或 `/abs`），`query` 只读打开，拒绝 `ATTACH/DETACH/PRAGMA/Transaction/Savepoint/load_extension`，设置 `PRAGMA trusted_schema=OFF; foreign_keys=ON`，单值长度与行/字节/15s 限额。
- [ ] **Step 1: 写失败测试**：
  - `database-engine-values.test.ts` 断言 `null` 保持 `null`、`Buffer` 为 `0x...`、大整数/`DECIMAL` 文本不转 number、`Date` ISO、`{a:1}` JSON；参数 >256、object 参数、超范围整数都抛 `invalid_argument`。
  - `database-engine-sqlite.test.ts` 用 `/tmp/opencode` 临时文件创建表，断言 `SELECT` 保留 NULL/数字/文本/blob、`execute INSERT/UPDATE` 返回 `affected`、失败事务回滚、`SELECT 1; SELECT 2` 拒绝、`PRAGMA`/`ATTACH`/`load_extension` 拒绝、相对/不存在路径拒绝、`search` 子串与 offset 分页、列主键/可空描述、行/字节截断与 `truncated`。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/integrations test -- database-engine-values.test.ts database-engine-sqlite.test.ts` 期望因模块不存在失败。
- [ ] **Step 3: 实现内核基础与 SQLite**：`database-values.ts` 做类型格式化/参数校验；`database-sqlite.ts` 封装 `node:sqlite` 的 `DatabaseSync` 与 `prepare`/iterate/step 截断/authorizer/进度 handler，close 每次连接；`database-engine.ts` 按 driver 分发；保留 `validateDatabaseQuery` 用于白名单只读校验，并让只读查询强制结果列存在。
- [ ] **Step 4: 运行通过检查**：`pnpm --filter @corekg/integrations test -- database-engine-values.test.ts database-engine-sqlite.test.ts` 期望 PASS。
- [ ] **Step 5: Commit**：`git add packages/integrations/src/source-connectors packages/integrations/tests/database-engine-values.test.ts packages/integrations/tests/database-engine-sqlite.test.ts && git commit -m "feat(database): add execution value core and sqlite driver"`

---

### Task 4: PG/MySQL/MariaDB 驱动与统一 connector

**Files:**
- Create: `packages/integrations/src/source-connectors/database-pg.ts`、`database-mysql.ts`
- Modify: `packages/integrations/src/source-connectors/database-engine.ts`、`database.ts`
- Test: `packages/integrations/tests/database-engine-drivers.test.ts`、`source-connectors-database.test.ts`

**Interfaces:**
- 扩展现有 `createDatabaseConnector()` / `databaseSourceConnector` 的 `DatabaseConnector` 能力（source 模块的对应端口在 Task 5 同步扩展）：
  - `testConnection(config): Promise<DatabaseTestResult>`
  - `targetFingerprint(config): Promise<string>`
  - `suggestName(config): Promise<string>`
  - `listSchemaTables(config, opts): Promise<{ items: DatabaseTableInfo[]; truncated: boolean; offset: number }>`
  - `describeTable(config, table): Promise<DatabaseColumnInfo[]>`
  - `readRows(config, table, offset, limit): Promise<{ columns: string[]; rows: (string|null)[][] }>`
  - `queryReadonly(config, sql, params): Promise<DatabaseQueryResult>`
  - `execute(config, sql, params): Promise<DatabaseQueryResult>`
- 旧测试对 `testConnection` 返回 `void` 的 fake 同步改为返回 `DatabaseTestResult`。
- 限额常量：SQL≤128KiB、参数≤256、结果≤200 行/512KiB、15s；PG 设 `statement_timeout=15000`、`lock_timeout=10000`、`idle_in_transaction_session_timeout=30000`；MySQL/MariaDB 用预编译语句、只读事务、命名锁与超时 `KILL CONNECTION`；连接归还前 `ROLLBACK`/恢复会话只读与超时设置。
- 错误映射稳定码：`query_timeout`(408)、`query_failed`、`read_only_statement`、`table_not_allowed`、`invalid_query`、`connection_failed`；不返回驱动 raw message。

- [ ] **Step 1: 写失败测试**：
  - 纯单测不依赖真实库：DSN driver 解析（postgres/mysql/mariadb/sqlite）、参数/单语句校验、`formatDatabaseCell` 对 PG/MySQL 类型路径的调用；旧 connector 回归（`databaseSourceConnector` 的 config 校验、列表与只读查询）。
  - 真实驱动测试 `describe.skipIf` 缺 `COREKG_TEST_PG_DSN` / `COREKG_TEST_MYSQL_DSN` / `COREKG_TEST_MARIADB_DSN`：用临时表断言只读查询必须返回列（`SET`/`COPY TO` 拒绝）、事务回滚、写入 `affected`、类型保真（numeric/bigint/date/bytea）、超时/取消、错误码不含 DSN/SQL。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/integrations test -- database-engine-drivers.test.ts source-connectors-database.test.ts` 期望因新 connector 方法失败。
- [ ] **Step 3: 实现 PG 与 MySQL/MariaDB**：抽公共行流式截断与类型映射；PG 使用预编译协议/只读事务/`rowMode: array`；MySQL/MariaDB 使用 `mysql2` execute/connection、命名锁 timeout 取消、prepared params；每次取用连接后设置本次事务设置并在 finally 恢复/回滚；SQLite 复用 Task 3。`database.ts` 保留旧 SourceConnector 能力并委托统一内核；`validateDatabaseConfigShape` 允许 `tables: []` 仅用于交互连接（同步仍要求非空，保持 `tables_required`）。
- [ ] **Step 4: 运行通过检查**：同 Step 2 命令得到 PASS（真实驱动用例在有环境时执行，否则 skip；贴出实际输出）。
- [ ] **Step 5: Commit**：`git add packages/integrations/src packages/integrations/tests && git commit -m "feat(database): add postgres mysql mariadb drivers and unified connector"`

---

### Task 5: 连接生命周期、Schema 浏览与测试路由

**Files:**
- Modify: `packages/modules/source/src/domain/connection.ts`、`application/connection-ports.ts`、`application/connection-service.ts`、`infrastructure/postgres-connection.repository.ts`、`interfaces/database.routes.ts`、`index.ts`
- Modify: `packages/modules/source/src/application/source-service.ts`（仅必要的 `tables_required` 保持校验）
- Test: `packages/modules/source/tests/connection-service.test.ts`、`database-routes.test.ts`、`source-connection.test.ts`

**Interfaces:**
- `DATABASE_DRIVERS` 扩展到四驱动；`DatabaseConnection` 新增 `lastTestOk: boolean | null`、`lastTestedAt: Date | null`。
- `DatabaseConnector` 端口扩展与 Task 4 一致：`testConnection(config): Promise<DatabaseTestResult>`、`targetFingerprint(config): Promise<string>`、`suggestName(config): Promise<string>`、`listSchemaTables(config, opts): Promise<{items: DatabaseTableInfo[]; truncated: boolean; offset: number}>`、`describeTable(config, table): Promise<DatabaseColumnInfo[]>`、`readRows(config, table, offset, limit): Promise<{columns: string[]; rows: (string|null)[][]}>`、`queryReadonly(config, sql, params): Promise<DatabaseQueryResult>`、`execute(config, sql, params): Promise<DatabaseQueryResult>`；旧的 `listTables?` 保留兼容或移除由实现选择但不得破坏旧路由测试。
- `DatabaseConnectionRepository.update` patch 支持 `driver?`、`lastTestOk?`、`lastTestedAt?`；新增 `replaceIdentity(trx, oldId, input: {publicId,name,driver,dsnRef,schemaName,allowedTables,createdBy}): Promise<DatabaseConnection>`（事务内旧行 `status='deleted'`，插入新行）。
- `DatabaseConnectionService` 新增/调整：
  - `create(input)`：校验→先 `connector.testConnection`（失败抛出且不插入）→插入并保存 `lastTestOk=true/lastTestedAt`；名称空时调 `connector.suggestName`；`schemaName` 空时按驱动默认 `public`/`""`/`main`。
  - `update(input)`：若 driver/dsnRef/schemaName 变更，先测试新目标；再比较旧/新 `targetFingerprint`（旧目标读取失败视为不同）；指纹不同走 `replaceIdentity` 新 `public_id`，仅改名/白名单/重测则普通更新；失败不覆盖旧连接。`allowedTables` 允许 `[]`。
  - `test(...)`：返回 `{connectionStatus,failureReason,version,tableCount,tablesTruncated,elapsedMs}` 并持久化 `lastTestOk/lastTestedAt`（失败返回 invalid 且持久化 false）。
  - `testDraft(input)`：不落库测试未保存配置，供 `POST /v3/namespaces/:ns/database/connections/test`；校验名称/驱动/DSN 引用/模式与 `allowedTables`。
  - `listSchemaTables(orgId, namespaceId, publicId, opts:{search?,offset?})`：真实 schema 表；`allowedTables` 非空时只保留其中表名，空时返回整个 schema。
  - `describeTable(orgId,namespaceId,publicId,table)`：白名单非空时校验表在名单内；返回列信息。
  - `readRows` 对空 `allowedTables` 允许 schema 中真实表，非空则要求表名在名单内。
- 路由：保留 `GET/POST /connections`、`GET/PATCH/DELETE /connections/:id`、`POST /connections/:id/test`、旧 `tables`/`columns`/`rows` 路径；新增未保存测试 `POST /v3/namespaces/:ns/database/connections/test`（write + gate）；`GET .../connections/:id/tables?search=&offset=`、`GET .../connections/:id/tables/:table/columns` 返回真实 schema 结果；连接响应 DTO 增加 `last_test_ok`/`last_tested_at`，`allowed_tables` 可为空。
- `sources.config.connection_id`: 解析仍只接受 active，空 `allowed_tables` 使配置校验报 `tables_required`；不自动改写来源配置。

- [ ] **Step 1: 写失败测试**：更新 `connection-service.test.ts` / `database-routes.test.ts`：
  - 创建失败不落库、成功保存 last_test；更新失败不覆盖旧值；修改目标生成新 `public_id` 且旧行 status=`deleted`、新连接无授权；改名不换 ID。
  - 未保存测试路由需 write+gate；停用时 409。
  - schema 表/列查询返回真实 metadata，空白名单列全表、非空白名单拒绝白名单外表；`rows` 对空白名单表可读、对不存在表拒绝；source 用空表连接创建时报 `tables_required`。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/source test -- connection-service.test.ts database-routes.test.ts source-connection.test.ts` 期望失败。
- [ ] **Step 3: 实现连接服务/仓储/路由**：按 Interfaces 更新 domain、fake 兼容测试所需 repository、Postgres repository；测试路由只门控写/测试；读路由不受停用影响；错误消息只用稳定码。
- [ ] **Step 4: 运行通过检查**：同 Step 2 命令期望 PASS；同时跑 `pnpm --filter @corekg/source test -- db-browser.test.ts` 回归旧来源路由。
- [ ] **Step 5: Commit**：`git add packages/modules/source && git commit -m "feat(database): add connection lifecycle schema browsing and test routes"`

---

### Task 6: 连接级授权（NamespaceAccess + 默认/API Key 覆盖）

**Files:**
- Create: `packages/modules/source/src/domain/database-grant.ts`、`application/database-grant-ports.ts`、`application/database-grant-service.ts`、`infrastructure/postgres-database-grant.repository.ts`
- Create: `packages/modules/source/src/application/namespace-access.ts`
- Create: `packages/modules/tenancy/src/application/api-key-directory.ts`、`infrastructure/postgres-api-key-directory.ts`
- Modify: `packages/modules/permission/src/application/permission-service.ts`、`application/ports.ts`、`infrastructure/postgres-permission.repository.ts`
- Modify: `packages/modules/source/src/interfaces/database.routes.ts`、`module.ts`、`index.ts`
- Test: `packages/modules/source/tests/database-grants.test.ts`、`packages/modules/permission/tests/permission.test.ts`

**Interfaces:**
- `DatabaseGrantLevel = "read" | "ask" | "write" | "none"`；`effectiveGrantLevel(connectionStatus, override, defaultLevel): DatabaseGrantLevel`（非 active 为 `none`；override 优先；无 override 用 default；默认设置不允许 `none`；override 可 `none`）。
- `NamespaceAccess`（应用层端口，source 不查权限表）：
  - `requireRead(principal: SourcePrincipal, namespaceId: number): Promise<void>`
  - `listReadableNamespaceIds(principal: SourcePrincipal): Promise<number[]>`
- `PermissionService.readableNamespaceIds(input:{orgId, subjectType, subjectId, action:"read"}): Promise<Id[]>`：取候选可见 space，过滤 `check` 实际 allowed（对 API Key 仍检查 `api_key_scopes`）。
- `ApiKeyDirectory`：`resolve(orgId, publicIds: string[]): Promise<Map<string,{id:number;publicId:string;name:string}>>`。
- `DatabaseGrantEffects`（端口，供请求/清理后续实现）：
  - `applyLevelChange(trx, input:{connectionId:number; apiKeyId:number|null; before: DatabaseGrantLevel; after: DatabaseGrantLevel}): Promise<void>`
  - `completeAccessRequest(trx, input:{requestPublicId:string; apiKeyId:number; connectionId:number}): Promise<void>`
- `DatabaseGrantService`:
  - `list(orgId, namespaceId, connectionPublicId)` → `{default_level, overrides:[{api_key_id, api_key_name, level}]}`
  - `setDefault(input:{orgId,namespaceId,connection,actorId,level})`
  - `setApiKeyLevel(input:{orgId,namespaceId,connection,apiKeyPublicId,level|null,requestPublicId?,actorId})`
  - 授权变更仅当该 API Key 有效级别实际变化时调用 `effects.applyLevelChange`（事务内）；`requestPublicId` 匹配无绑定访问申请时调用 `completeAccessRequest`；同事务 outbox `database.grant.changed`（仅 id/level）。
- 用户路由：
  - `GET /v3/namespaces/:ns/database/connections/:id/grants`（space read）
  - `PUT /v3/namespaces/:ns/database/connections/:id/grants/default`（space write + gate）
  - `PUT /v3/namespaces/:ns/database/connections/:id/grants/api-keys/:apiKeyId`（space write + gate；body `{level, request?}`）
  - 所有查询按 `orgId/namespaceId` 隔离；API Key 必须属于当前 org。

- [ ] **Step 1: 写失败测试**：
  - `database-grants.test.ts`：有效级别默认/覆盖/`none`/非 active 矩阵；改默认仅对实际有效级别变化的 API Key 调 effects；API Key 不属于 org/跨 Namespace 拒绝；`request` 触发 completeAccessRequest；事件 payload 仅 id/level；停用插件时授权写返回 409、grants 列表读仍可用。
  - `permission.test.ts` 增加 `readableNamespaceIds` 对 API Key 无 scope 拒绝、有 scope+角色允许、company scope 允许；不改变现有权限优先级。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/source test -- database-grants.test.ts && pnpm --filter @corekg/permission test -- permission.test.ts` 期望失败。
- [ ] **Step 3: 实现授权与权限读取**：实现 domain/port/service/repository、Tenancy ApiKeyDirectory、PermissionService 只读列表能力（仓库仅新增只读查询）；在 `database.routes.ts` 注册授权路由并注入 effect/fake；`ApiKeyDirectory` 从 backend 后续 Task 11 接入。
- [ ] **Step 4: 运行通过检查**：同 Step 2 命令期望 PASS。
- [ ] **Step 5: Commit**：`git add packages/modules/source packages/modules/permission packages/modules/tenancy && git commit -m "feat(database): add connection-level grant authorization"`

---

### Task 7: 执行服务、历史快照与收藏

**Files:**
- Create: `packages/modules/source/src/application/database-history-ports.ts`、`database-history-service.ts`、`database-execution-service.ts`
- Create: `packages/modules/source/src/infrastructure/postgres-database-history.repository.ts`
- Modify: `packages/modules/source/src/interfaces/database.routes.ts`、`index.ts`
- Test: `packages/modules/source/tests/database-history.test.ts`、`database-routes.test.ts`

**Interfaces:**
- `DatabaseHistoryService`：
  - `record(trx?, input:{orgId,namespaceId,connectionId,principalKind,principalId,action,sql,parameterized,success,errorCode,rowCount,affectedRows?,elapsedMs,truncated,targetHash,result?,requestPublicId?})`: 写 `database_query_records`（SQL 截断 2048、`sqlComplete=false`、`sql_sha256`），同事务裁剪该连接最近 100 条 active 记录，结果快照仅保留最近 12 个非空 `result`（按连接，超出置 NULL），返回 `public_id`。
  - `list(orgId,namespaceId,connectionId,limit)`：过滤 `status='active'` 且 `target_hash` 等于当前连接目标指纹，返回不含完整 result 的记录 DTO（含 `has_result`）。
  - `readSnapshot(orgId,namespaceId,recordPublicId)`：校验当前连接 active、目标指纹匹配、记录 active；不匹配返回 404。
  - `saveQuery(orgId,namespaceId,connectionId,actorId,sql)`、`listSaved(...)`、`removeSaved(...)`（归档）。
- `DatabaseExecutionService`：
  - `query(actor:{orgId,namespaceId,principalKind,principalId,actorId}, connectionPublicId, sql, params?, requestPublicId?)` → `DatabaseQueryResult + recordId`；校验 SQL 与参数、跑只读引擎、写记录与 `db.query.executed` 事件（成功/失败均写；失败记录 error_code 后抛出稳定 AppError）。
  - `execute(...)` → 同上，但跑写入引擎、记录 `db.statement.executed`、返回 `affected`。
  - `describeTables/describeColumns/readRows` 通过连接服务查 schema，按需记录 `action=schema`（只记录有结果/失败的查询，不写全量 schema 到事件）。
  - `audit` 不落 SQL 原文/params/result/DSN；记录事务在执行外部 SQL 之后单独开启。
- 用户路由（`database.routes.ts`）：
  - `POST .../connections/:id/query` 改为走 `DatabaseExecutionService.query`（读权限、不门控、支持 `params`，返回 `record_id`）。
  - 新增 `POST .../connections/:id/execute`（space write + gate，支持 `params`，二次确认由前端负责）。
  - 新增 `GET .../connections/:id/history?limit=`、`GET /v3/namespaces/:ns/database/records/:recordId/result`、`GET/POST/DELETE .../connections/:id/saved-queries`（读取需 read；写/收藏变更需 write+gate）。

- [ ] **Step 1: 写失败测试**：
  - `database-history.test.ts` 用 fake repo：记录截断 SQL、100 条裁剪、12 个快照保留、不同 target_hash 历史隐藏、快照读取拒绝旧目标/跨 Namespace、收藏唯一与归档。
  - `database-routes.test.ts`：query 返回 null 单元格/record_id；execute 需 write+gate；停用后 query 仍可用、execute 409；事件 payload 严格不含 `sql`/`params`/`rows`/`dsn`；失败也记录并映射错误码。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/source test -- database-history.test.ts database-routes.test.ts` 期望失败。
- [ ] **Step 3: 实现历史与执行服务**：按 Interfaces 写服务/fake 兼容 repository/Postgres repository；扩展 `DatabaseConnector` 调用 Task 4 引擎；路由注册与 DTO 映射；`db.query.executed` 兼容旧字段，`db.statement.executed` 写入事件；旧 `/v3/sources/:id/db/*` 继续复用同一 connector 能力。
- [ ] **Step 4: 运行通过检查**：同 Step 2 命令期望 PASS；跑 `db-browser.test.ts` 回归。
- [ ] **Step 5: Commit**：`git add packages/modules/source && git commit -m "feat(database): add execution service history snapshots and saved queries"`

---

### Task 8: 审批请求服务、REST 路由与失效/轮换清理

**Files:**
- Create: `packages/modules/source/src/domain/database-request.ts`、`application/database-request-ports.ts`、`application/database-request-service.ts`、`infrastructure/postgres-database-request.repository.ts`、`infrastructure/postgres-database-cleanup.repository.ts`
- Modify: `packages/modules/source/src/application/connection-service.ts`、`database-grant-service.ts`、`interfaces/database.routes.ts`、`module.ts`
- Test: `packages/modules/source/tests/database-requests.test.ts`、`database-request-concurrency.test.ts`（真实 PG 守卫）

**Interfaces:**
- `DatabaseRequestStatus = "pending" | "executing" | "granted" | "completed" | "denied" | "failed" | "unknown" | "unavailable"`
- `DatabaseRequestService`：
  - `enqueueExecute(actor, connectionPublicId, sql, params?)`：调用方有效级别 `ask` 才入库；`write` 不允许走 enqueue；每 API Key 已有 `pending/executing` 或 org 未领取数≥64 返回 `{status:"busy",executed:false}`；否则创建 `request_kind=execute`，绑定 connection、精确 sql/params、`params_text`、`target_hash`、`expires_at=now()+300s`，返回 `{status:"pending",request,executed:false}`；事件 `db.request.queued` 只含 id/connection/apiKey/kind。
  - `enqueueAccess(actor,{namespaceId,reason,sql?,params?})`：先调 `NamespaceAccess.requireRead`；reason 1..1024；SQL 若存在必须是合法只读语句；Namespace 无 active 连接返回 `no_connections`；否则 `request_kind=access` 无连接绑定，校验 busy 规则。
  - `list(orgId,namespaceId,status?)`：仅 list 本 Namespace；返回 DTO 含 api_key public/name、connection public/name 可空、reason/sql/params_text/expires_at/status；不返回 params 原始对象。
  - `resolve(actor,requestPublicId,{decision,connectionPublicId?})`：请求必须属于该 Namespace/Org、`pending` 且未过期；`deny` 标 denied 并写答复；`once` execute 校验连接 active、target_hash 匹配、API Key 有效级别仍为 ask，原子 `claimPending` 后执行保存的精确实例，成功 completed+answer，失败 failed；`once` access 要求指定 active connection 且请求带只读 SQL，执行一次不授权；`read` access 要求指定 connection 且调用 API Key 当前有效级别为 `none`/无授权，写覆盖授权 `read` 并置 granted+答复；重复处理/过期/不匹配返回 404/409 稳定码且不执行 SQL；`db.request.resolved` 事件不含 SQL/params/结果。
  - `status(apiKeyActor, requestPublicId)`：仅所属 API Key 可查；`pending`/`executing` 返回 pending（executing 超 TTL→unknown）；`granted/completed/denied/failed/unknown` 有未领取答复且未过期时原子 `consumeAnswer` 返回一次，之后 `unavailable`；不存在/他人/过期/失效返回 unavailable；不自动重试。
  - 懒清理：查询/处理时把超过 TTL 的 pending/答复视作过期；可选把过期答复置 unavailable；不要求后台定时任务。
- `DatabaseGrantEffects` 真实实现：授权级别实际变化时把受影响 API Key 的 pending 置 unavailable、未领取答复置 unavailable（不触碰 executing）；`completeAccessRequest` 标记匹配的无连接 access 请求 granted 并写答复。
- `DatabaseConnectionCleanup`（连接服务注入可选 deps）：轮换/删除连接时同事务归档 grants、失效 requests/pending/答复、归档 saved queries、归档 records 并清 result；连接服务调用 cleanup 后事件/审计。
- 路由：
  - `GET /v3/namespaces/:ns/database/requests?status=`（read）
  - `POST /v3/namespaces/:ns/database/requests/:id/resolve`（write+gate）
  - 并发：真实 PG 测试两并发 resolve 同一请求只能一个成功，另一个 409；重复 `status` 第二次返回 unavailable。

- [ ] **Step 1: 写失败测试**：
  - `database-requests.test.ts`（fake repo）覆盖：execute ask 入队不执行、busy 上限、access reason 校验与 no_connections、deny/once/read 状态机、target_hash 变化中止、授权 from none→read、重复点击/过期/他人请求、一次性领取、事件字段白名单、授权变更加次失效、连接轮换/删除清理。
  - `database-request-concurrency.test.ts`（`describe.skipIf(!process.env.DATABASE_URL)`）真实 PG 并发 claim 与一次性 consume 断言。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/source test -- database-requests.test.ts`（有 DB 同时跑 concurrency）期望失败。
- [ ] **Step 3: 实现审批、清理、真实 GrantEffects**：按 Interfaces 实现 repo（部分唯一索引冲突→busy；`UPDATE ... WHERE status='pending' AND expires_at>now() RETURNING` 原子认领；`UPDATE ... consumed_at=now()` 一次领取）；`resolve` 执行使用 `DatabaseExecutionService`，带 `request_public_id` 写记录；把 cleanup 注入 `DatabaseConnectionService` 的轮换/删除事务（P1 语义补齐）；路由加身份/Namespace/Org 校验与门控。
- [ ] **Step 4: 运行通过检查**：同 Step 2 命令期望 PASS（贴出真实/跳过输出）。
- [ ] **Step 5: Commit**：`git add packages/modules/source && git commit -m "feat(database): add persistent approval workflow and invalidation"`

---

### Task 9: Agent 服务、专用 HTTP 路由与 MCP 工具

**Files:**
- Create: `packages/modules/source/src/application/database-agent-service.ts`、`interfaces/database-agent.routes.ts`
- Modify: `packages/modules/source/src/interfaces/source.routes.ts`、`module.ts`、`index.ts`
- Modify: `packages/contracts/sdk/src/mcp.ts`
- Modify: `backend/corekg/src/modules.ts`
- Test: `packages/modules/source/tests/database-agent.test.ts`, `packages/contracts/sdk/tests/mcp-tools.test.ts`

**Interfaces:**
- `DatabaseAgentService`：
  - `resolveConnection(actor, {namespaceId?, connection})`: 只在 `NamespaceAccess.listReadableNamespaceIds(actor)` 对应 Namespace 内、有效级别非 `none` 的连接中按 public_id 或唯一名称解析；带 `namespaceId` 时先 `requireRead` 并只查该 Namespace；不存在/无权限/歧义统一 `database_access_denied` 403。
  - `listConnections(actor, namespaceId?)`：按 Namespace 可读 + 有效等级非 none 过滤，返回 `[{id,name,namespace_id,kind,parameter,access}]`；参数占位符 postgres `$n`、mysql/mariadb `?`、sqlite `?`；不可读 namespace 过滤返回权限拒绝。
  - `describe(actor,input)`、`query(actor,input)`、`execute(actor,input)`、`requestAccess(actor,input)`、`requestStatus(actor,requestId)`：
    - describe/query 需 `read|ask|write`，execute 需 `write`（直接走 ExecutionService）或 `ask`（enqueueExecute 返回 pending），`read` 调 execute 返回拒绝；requestAccess 调 enqueueAccess；requestStatus 调 requestService.status。
- 路由（仅 `principal.kind === "api_key"`；JWT 用户 403；全部先 gate，再 Namespace ACL `space read`）：
  - `GET /v3/database/connections?namespace_id=`
  - `POST /v3/database/describe`
  - `POST /v3/database/query`
  - `POST /v3/database/execute`
  - `POST /v3/database/access-requests`
  - `GET /v3/database/access-requests/:id`
- SDK MCP 工具名/输入按 spec §12 表；全部调用上述 Agent 路由，`readOnly` 标记除 `db_execute` 外为 `true`；`db_execute` 输入与响应原样透传；`db_request_status` 返回 `{status,...}`；MCP server 无需改工具注册逻辑。
- `backend/corekg/src/modules.ts`：`createSourceModule` 注入 `namespaceAccess`（由 `createAuthorizer` + `createPermissionService` 实现）与 `apiKeys`（`createApiKeyDirectory`）；同时注入 Task 6 所需 `apiKeyDirectory`。

- [ ] **Step 1: 写失败测试**：
  - `database-agent.test.ts`：API Key 无 Namespace read 时 list/describe/query/execute/request_access 全部拒绝（即使有连接 write 授权）；Namespace read × 连接 none/read/ask/write 权限矩阵；按名称 ambigu/不存在不泄漏；`db_execute` read 拒绝、ask 入队、write 执行并记录 principal_kind=api_key；requestStatus 一次性/他人 unavailable；JWT 调 Agent 路由 403；插件停用返回 plugin_disabled。
  - `mcp-tools.test.ts`：`createMcpTools()` 包含 6 个工具，输入 schema 正确，handler 对 fake client 断言请求方法/路径/body（`GET /database/connections`、`POST /database/describe|query|execute|access-requests`、`GET /database/access-requests/:id`）。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/source test -- database-agent.test.ts && pnpm --filter @corekg/contracts test -- mcp-tools.test.ts` 期望失败。
- [ ] **Step 3: 实现 Agent 服务/路由/SDK 工具与装配**：`DatabaseAgentService` 复用 Task 6-8 服务；路由封装统一错误信封；`SourceModuleDeps` 增加 `namespaceAccess`、`apiKeys`；`modules.ts` 注入真实适配器；SDK `mcp.ts` 增加 6 个 handler（使用现有 `objectOf/requiredString/queryOf` 等 helper）。
- [ ] **Step 4: 运行通过检查**：同 Step 2 命令期望 PASS；跑 `pnpm --filter @corekg/source test -- database-requests.test.ts database-grants.test.ts` 回归。
- [ ] **Step 5: Commit**：`git add packages/modules/source packages/contracts/sdk backend/corekg/src/modules.ts && git commit -m "feat(database): add agent routes and MCP database tools"`

---

### Task 10: 前端 API 与连接/Schema/SQL 工作区

**Files:**
- Modify: `frontend/web/src/api/v3/domains/database.ts`
- Create: `frontend/web/src/v3/pages/namespace/database/ConnectionFormModal.tsx`、`SchemaBrowser.tsx`、`SqlWorkspace.tsx`
- Modify: `frontend/web/src/v3/pages/namespace/DatabaseConnectionsPage.tsx`
- Test: `frontend/web/tests/database-ui.test.tsx`

**Interfaces:**
- `database.ts` API 类型与函数对齐 contracts：
  - `testDatabaseDraft`, `listDatabaseConnections`, `create/update/delete`, `testDatabaseConnection`
  - `listDatabaseSchemaTables(connectionId,{search,offset})`, `describeDatabaseTable(connectionId,table)`, `listDatabaseRows`
  - `queryDatabase(connectionId,{sql,params})`, `executeDatabase(connectionId,{sql,params})`
  - `listDatabaseHistory`, `getDatabaseRecordResult`, `list/save/removeDatabaseSavedQuery`
  - `listDatabaseGrants`, `setDefaultDatabaseGrant`, `setApiKeyDatabaseGrant`
  - `listDatabaseRequests(status?)`, `resolveDatabaseRequest(id,{decision,connection_id?})`
- UI：
  - 连接表单支持 4 驱动、dsn_ref 提示 `SOURCE_*`、schema/空白名单、未保存“测试连接”、列表显示最近测试状态。
  - 工作区含 Schema 表搜索/分页、查看列（类型/可空/主键）、行预览；SQL 编辑器支持参数（JSON 数组/键值提示）、只读查询与写入执行（确认弹窗、风险提示）、结果表（`null` 与空串视觉区分）、截断/耗时提示、CSV 导出（当前结果）、历史（截断/参数化标记/失败码/调用方/打开快照）、按连接收藏 SQL。
  - 不新增图表、`.env` 扫描、终端引用。

- [ ] **Step 1: 写失败测试**：`database-ui.test.tsx` mock API 断言：驱动 4 项、测试连接按钮调用 draft API、空白名单展示、Schema 搜索分页、SQL 参数提交/只读与写操作按钮门控、结果 null 显示与 CSV 导出按钮、历史/快照、收藏增删、错误码 `plugin_disabled` 提示。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/web test -- database-ui.test.tsx` 期望失败。
- [ ] **Step 3: 实现 API 与工作区组件**：利用现有 antd 组件、设计 token/i18n（文案遵循 `docs/contributing/frontend-interaction-spec.md`）；将过大页面拆为新建组件，保持 v3 页面路由 `database` 与插件门控不变；CSV 导出仅用当前结果（浏览器下载，不写本地任意路径）。
- [ ] **Step 4: 运行通过检查**：`pnpm --filter @corekg/web test -- database-ui.test.tsx && pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web build` 期望 PASS。
- [ ] **Step 5: Commit**：`git add frontend/web/src frontend/web/tests/database-ui.test.tsx && git commit -m "feat(web): add database workspace schema browser and SQL execution UI"`

---

### Task 11: 前端审批收件箱与授权管理

**Files:**
- Create: `frontend/web/src/v3/pages/namespace/database/RequestsPanel.tsx`、`GrantsPanel.tsx`
- Modify: `frontend/web/src/v3/pages/namespace/DatabaseConnectionsPage.tsx`、`frontend/web/src/api/v3/domains/database.ts`
- Test: `frontend/web/tests/database-ui.test.tsx`

**Interfaces:**
- `RequestsPanel`：待处理列表（API Key 名称/id、连接可空、reason、SQL、`params_text`、过期时间），动作 `拒绝` / `仅此次执行` / `授予只读`（选择连接），处理中禁用防重复点击，结果/错误展示；`resolve` 成功后刷新列表。
- `GrantsPanel`：按连接展示默认级别（无/read/ask/write）、API Key 覆盖表（继承/read/ask/write/none/清除继承），调用 grants API；提示“API Key 仍需 Namespace 读权限才生效”；授权变更后刷新。
- 只展示当前 Namespace 权限允许的写操作（复用现有页面权限状态/插件门控），读请求仅在插件启用时展示写按钮。

- [ ] **Step 1: 写失败测试**：在 `database-ui.test.tsx` mock API 断言：待处理请求展示 `params_text`（不传 params 原对象）；三种 decision 按钮调用正确 body；连接选择/禁用状态；授权默认/按 API Key 覆盖设置与清除；API Key Namespace 提示文本。
- [ ] **Step 2: 运行失败检查**：`pnpm --filter @corekg/web test -- database-ui.test.tsx` 期望新增用例失败。
- [ ] **Step 3: 实现面板并接入页面页签/区域**：在 `DatabaseConnectionsPage` 增加审批与授权入口；使用现有 i18n/token/组件；不新增全局状态或路由权限规则。
- [ ] **Step 4: 运行通过检查**：`pnpm --filter @corekg/web test -- database-ui.test.tsx && pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web build` 期望 PASS。
- [ ] **Step 5: Commit**：`git add frontend/web/src frontend/web/tests/database-ui.test.tsx && git commit -m "feat(web): add database approval inbox and grants panel"`

---

### Task 12: 文档同步、端到端验证与全量检查

**Files:**
- Modify: `docs/design/V3_0_命名空间与插件架构.md`（§4.3.2 数据库完整能力、门控语义）
- Modify: `docs/decisions/2026-12-04-v3-baseline.md`（§13 用户 Namespace ACL + Agent 连接级授权修订）
- Modify: `docs/design/V3_4.2_MCP与SDK.md`（6 个数据库工具与 Agent 路由）
- Modify: `docs/design/V3_0_模块索引.md`、`docs/design/V3_1.6_事件.md`（仅核对/补事件与连接能力事实，无新包）
- Modify: `docs/superpowers/specs/2026-12-17-database-capability-design.md`（状态改“已批准/实施完成”，如有实施差异同步）

- [ ] **Step 1: 更新文档**：把 spec §15 要求逐项同步到基线/插件/MCP/模块索引/事件文档；明确只读 SQL 不是权限边界、生产连接最小权限账号、SQLite 受控本地绝对路径、API Key 需要现有 Namespace `space read`。
- [ ] **Step 2: 端到端验证脚本/测试**：在 `packages/modules/source/tests/` 保留 fake 流程测试（建连→浏览→查询→写→收藏→授权→Agent ask→审批→领取），并确认真实驱动/真实 PG 守卫用例在提供环境时通过（无环境 skip）。
- [ ] **Step 3: 运行全量四项检查**：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`，贴出实际输出；若本机有真实 DB 环境变量，额外跑对应守卫测试。
- [ ] **Step 4: 检查敏感数据/边界**：`git diff` 确认事件/日志/错误无 SQL 原文/参数/结果/DSN；确认无 `any`/无绕过模块边界/无生成文件手改。
- [ ] **Step 5: Commit**：`git add docs && git commit -m "docs: document database capability and update baseline"`（实施代码如已在前序任务提交，保持工作区干净）。

---

## Self-Review

- **Spec coverage**：§1–§17 分别落在 Task 1（契约/事件）、2（迁移）、3–4（执行内核/四驱动/类型/限额/取消/Schema/测试）、5（连接生命周期/轮换/来源兼容/Schema 路由）、6（NamespaceAccess/连接级授权/授权端点）、7（执行/历史/快照/收藏/用户查询写入路由）、8（审批状态机/一次性/失效/清理/并发）、9（Agent 路由/MCP/装配）、10–11（前端工作区/审批/授权）、12（文档/全量验证）。无新包。
- **Type consistency**：`DatabaseDriver`、`DatabaseGrantLevel`、`DatabaseQueryResult.rows`（含 null）、`targetHash`、`NamespaceAccess`、`DatabaseGrantEffects`、`DatabaseHistoryService`、`DatabaseRequestService`、`DatabaseAgentService` 在跨任务 Interfaces 中保持同名同形；Task 5 的 `DatabaseConnectionService` 与 Task 8 的 cleanup 注入点一致。
- **Review Focus tests**：目标指纹变化在 Task 5/7/8；SQLite 信任边界在 Task 3；数值/空值在 Task 1/3/4/7/8；池化会话恢复在 Task 4；并发/一次性/授权失效在 Task 6/8/9。
- **Proportion**：本计划给出文件、签名、测试断言与步骤，不复写实现函数体；实现细节（仓库拆分、SQL 写法、组件样式）由执行者按现有模式决定。
