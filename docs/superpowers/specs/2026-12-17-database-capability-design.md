# 数据库能力复刻设计（duolo 核心 → corekg）

> 历史设计（2026-12-17）。2026-12-25 已收口为只读知识源：移除写入执行、连接级授权、访问审批、SQLite 驱动与 `db_execute`/`db_request_*` MCP 工具，新增 `v3.5_0005__restrict_database_driver.sql`；现行行为以 `docs/design/V3_0_命名空间与插件架构.md` §4.3.2 与 `docs/design/V3_4.2_MCP与SDK.md` 为准。

- 日期：2026-12-17
- 状态：已批准 / 实施完成（2026-12-17，Task 1–12）
- 依据：duolo `plugins/duolo.database`、`docs/plugin-database.md`、`docs/plugin-design.md`、`docs/design/database-panel/`；corekg `docs/decisions/2026-12-04-v3-baseline.md`、`docs/design/V3_0_命名空间与插件架构.md`、`docs/plans/2026-12-15-plugin-database-implementation.md` 与现有 `source` 模块代码。
- 已确认（2026-12-17，用户确认）：
  1. 驱动都需要：PostgreSQL、MySQL、MariaDB、SQLite。
  2. 面板开放写入执行。
  3. Agent 授权主体为“连接默认级别 + 按 API Key 覆盖”，审批绑定 API Key + 连接。
  4. `allowed_tables` 保留给知识同步与可选限制；交互查询/Schema 浏览默认受连接级授权约束，配置了非空白名单时继续限定范围。

## 1. 意图与为什么

把 duolo 数据库系统的核心机制复刻进 corekg，补齐 corekg 当前只覆盖“连接 CRUD + 白名单表浏览 + 受控只读查询”的缺口。核心机制是：

1. **统一、受限的单语句执行内核**：面板与 Agent 共用，支持 Schema/只读查询/写入、限额、超时、回滚、类型保真。
2. **连接与目标生命周期**：先测后存、换目标即换身份并清理关联授权/历史/审批。
3. **连接级分级授权**：`read / ask / write / none`，连接默认 + API Key 覆盖。
4. **人工审批闭环**：`ask` 写入入队，用户拒绝/单次执行/授予只读；精确绑定、一次性、可失效。
5. **Agent 工具与活动记录**：6 个 MCP 数据库工具、执行历史、结果快照、审计。

不是复刻 duolo 桌面端交互细节（`.env` 扫描、系统钥匙串、旧 state 迁移、进程/线程模型、终端 `@` 引用、图表）。

## 2. 目标、非目标、反目标

### 目标

- PG / MySQL / MariaDB / SQLite 四种驱动统一执行语义，面板与 Agent 走同一条执行路径。
- 面板可浏览真实 Schema、执行只读与写入 SQL（参数绑定、限额、CSV 导出、历史、收藏）。
- API Key（Agent）使用连接级 `read/ask/write` 授权；MCP 提供 6 个数据库工具。
- `ask` 审批持久化到 PostgreSQL，支持多实例、一次性领取、超时与失效。
- 所有数据库变更/执行/审批/授权可审计，且不把 DSN、SQL 原文、参数值、结果写入 outbox 事件与日志。
- 现有 `source.database` 知识同步与旧接口回归通过。

### 非目标

- 不做桌面端 `.env` 自动识别、系统钥匙串存储；继续使用 `SOURCE_*` 环境变量引用（不落明文连接串）。
- 不做旧 `state.json` 迁移、第三方插件市场/沙箱、进程隔离。
- 不做 SQL 全文法解析器；单语句与只读边界依赖驱动预编译协议 + 只读事务 + 轻量校验（详见 §4）。
- 不做连接内的行级/列级 ACL；用户权限仍是 Namespace ACL，Agent 权限到连接级。
- 不做图表绘制、聊天/终端 `@` 引用、把查询结果自动写入知识库（仍通过 `source` 同步）。
- 不把 SQL 原文、参数值、结果放进 outbox 事件；`db.query.executed` 等重要事件只留哈希、计数、耗时与错误码。

### 反目标

- 面板与 Agent 各自一套 SQL 执行逻辑、限额或类型转换。
- 审批状态只放内存导致多实例/重启丢失。
- 为了“方便”把用户或 Agent 的任意 SQL 越过授权直接执行。
- 更换连接目标后仍保留旧授权或旧审批。
- 把驱动原始错误文本、DSN 或结果写进日志/事件。

## 3. 约束

- 继续留在 `packages/modules/source` 与 `packages/integrations/src/source-connectors/`，不新建 `database` 包（沿用既有架构决策）。
- 迁移 forward-only，遵守 `docs/contributing/migration-spec.md`；业务表带 `org_id`、`namespace_id`、`public_id`、`status` 与 `(namespace_id, status)` 索引。
- 模块分层与依赖方向遵守 Singer 规范：路由不写 SQL；Repository 不自开事务；事务边界在 application。
- 连接串只存 `SOURCE_*` 引用；真实值从环境变量 `readSecret` 读取，永不回显/落库/入日志。
- 读路径不受插件启停影响（沿用 `source.database` 现有规则）；写/测试/授权变更受插件门控；Agent 工具在插件停用时全部拒绝。
- 命名空间权限沿用 `Authorizer`（`resourceType: "space"` + `namespaceId`）。
- 现有测试与接口能兼容的保留字段；破坏性响应字段（如 `rows` 允许 `null` 单元格）同步改契约、前端与测试。

## 4. 方案与取舍

考虑过三种落点：

- **A. 留在 `source` 模块 + `integrations` 驱动层（选定）**：符合既有决策与依赖矩阵；连接、授权、审批、记录都属于来源/数据库能力的同一生命周期。缺点是文件会变多，需要按 application/domain/infrastructure/interfaces 拆清。
- B. 新建 `database` 模块：边界更独立，但违反现行“不新建 database 包、复用 source 连接池与 connector”的决策，需要先改多处架构文档与装配，收益不抵成本。
- C. 只把 duolo 的 SQL 执行语义搬进现有 `queryReadonly`：改动最小，但无法复刻授权、审批、Agent 工具、连接生命周期，只能算半套。

执行边界方案：**驱动预编译单语句 + 数据库只读事务 + 轻量首关键词/危险词校验**，而不是自写完整 SQL parser（现有词法校验继续作为只读查询的第一道 fail-closed 检查，并在驱动层加“必须返回结果列”校验）。

状态存储方案：**duolo 的内存历史/审批/快照改为 PostgreSQL 表 + 懒清理/裁剪**。原因：corekg 是多实例服务，内存状态会在换实例或重启时丢失，审批结果不能靠进程内队列。

授权主体方案：**duolo 的 project/task → corekg 的 Namespace / API Key**。用户在面板操作使用 Namespace ACL + 连接能力；MCP/Agent 以 API Key 为调用方，按“连接默认 + API Key 覆盖”计算 `read/ask/write`。

## 5. 当前 corekg 事实（设计起点）

- `database_connections`：`id/public_id/org_id/namespace_id/name/driver/dsn_ref/schema_name/allowed_tables/status/created_by/timestamps`；`driver` 仅 `postgres|mysql`；`allowed_tables` 迁移中 NOT NULL 默认 `[]`，但服务与契约要求非空。
- `DatabaseConnectionService`：list/get/create/update/softDelete/test/listTables/readRows/queryReadonly；`queryReadonly` 校验单条 SELECT/WITH、表白名单、只读事务、15s、200 行/512 KiB，但整批取回后截断，无“必须返回列”、无 lock/idle 超时与 MySQL 取消、无写入执行、无真实 Schema 描述、无授权/审批/历史/收藏。
- 路由：`POST /v3/namespaces/:ns/database/connections/:id/query` 仅只读；写/测试受 `source.database` 门控；读只需 Namespace `read`。
- 前端 `DatabaseConnectionsPage`：连接 CRUD 弹窗、白名单表浏览、只读 SQL 与结果表；无真实 Schema、无写入、参数、历史、收藏、CSV、审批、授权。
- MCP：`/v3/mcp` + SDK `createMcpTools`，26 个知识工具，无数据库工具；API Key 鉴权，`Principal.kind = "api_key" | "user"`，`apiKeyId` 可用。
- 事件：`db.query.executed`（connection_id, actor_id, row_count, elapsed_ms, sql_sha256, truncated），只在只读查询成功后写 outbox。

## 6. 架构与职责

```text
packages/integrations/src/source-connectors/
  database-engine.ts        # 统一执行内核：connect/driver/schema/query/execute/test、限额、超时、类型转换
  database-pg.ts            # PG 适配（TLS、statement/lock/idle 超时、预编译）
  database-mysql.ts         # MySQL/MariaDB 适配（预编译、命名锁+取消、只读事务）
  database-sqlite.ts        # SQLite 适配（只读打开、现有文件校验、授权器/危险词拒绝、进度超时）
  database-query.ts         # 现有只读词法校验（保留并适配）
  database.ts               # SourceConnector 适配 + 导出 DatabaseConnector 新能力

packages/modules/source/src/
  domain/connection.ts      # 连接、驱动、目标指纹、授权级别、审批状态机
  application/connection-service.ts        # 连接 CRUD/test/目标轮换/清理
  application/database-execution-service.ts # schema/query/execute 统一入口、限额、记录、审计
  application/database-grant-service.ts    # 默认/API Key 覆盖、有效级别、失效传播
  application/database-request-service.ts  # 审批入队/列表/处理/状态/过期
  application/database-history-service.ts  # 历史、快照、收藏
  infrastructure/postgres-*.repository.ts  # 各表 repository
  interfaces/database.routes.ts            # 用户 API
  interfaces/database-mcp.routes.ts 或 MCP 工具经既有 API 调用
  module.ts                  # 装配 service 与路由
```

MCP 工具不另起一套直连数据库实现：SDK 工具通过既有 HTTP API（带 API Key）调用 corekg，服务端按 API Key 主体计算授权。这样权限、限额、审计与面板完全一致。

## 7. 执行内核语义

所有入口（面板查询/写入、Agent `db_query`/`db_execute`/`db_describe`、审批执行、测试）都调用同一引擎，参数一致：

- 动作：`schema` / `query` / `execute`。
- 输入限制：SQL ≤128 KiB；参数数量 ≤256；`search` ≤1024；`offset` ≥0；`Execute` 必须 `write` 级别。
- 时限：整体 15 秒；PG `statement_timeout=15000`、`lock_timeout=10000`、`idle_in_transaction_session_timeout=30000`；MySQL/MariaDB 15 秒整体截止 + 命名锁标记 + 取消 `KILL CONNECTION`；SQLite busy timeout 15 秒 + 进度超时。
- 单语句：必须走驱动预编译路径（PG Parse/Bind/Execute、MySQL prepare、SQLite prepare），驱动拒绝多语句；同时保留词法检查作为 fail-closed。测试必须覆盖 `SELECT 1; SELECT 2` 等被拒。
- 只读：`query`/`schema` 在只读事务执行；**只读查询必须返回结果列**，不返回列的语句（`COPY … TO`、`SET`、`DO`、`CALL` 等）在 PG/MySQL 上由预编译结果列检查拒绝，并保留现有危险词/首关键词检查。`execute` 独立事务，异常/超时整体回滚。
- 结果限额：≤200 行且 ≤512 KiB；逐行累计，超限立即停止读取并 `truncated=true`，不把完整结果先拉进内存。执行 `RETURNING` 也受同样行数/字节限额，`affected` 单独返回。
- 类型转换（单元格 `string | null`，空值不转成空串）：
  - PG：int/numeric 精确保留（numeric 直接取文本，不转 JS number）、bool、float、uuid、json/jsonb 文本、date/time/timestamp 文本、bytea 转 `0x…` 十六进制；未知类型十六进制。
  - MySQL/MariaDB：无符号大整数、DECIMAL 精确保留为文本；布尔/整数、日期时间、TIME、二进制 `0x…`；JSON/其他文本。
  - SQLite：integer/real 文本、text 原文、blob `0x…`、null；仅打开已存在的绝对路径文件，`query/schema` 只读打开，不创建数据库；拒绝 `ATTACH/DETACH/PRAGMA/Transaction/Savepoint/load_extension`；`PRAGMA trusted_schema=OFF; foreign_keys=ON`；限制单值长度。
- 参数：JSON 数组；`null/bool/number/string`；**超过 ±(2^53−1) 的整数必须以 JSON 字符串传入**（Node 的 JSON 解析会丢精度），驱动按参数绑定；`paramsText` 由服务端规范化字符串生成（批准/展示用）。MySQL 校验占位符数量与参数数量一致。
- Schema：
  - 表清单：按当前 Schema 查真实表（PG `information_schema.tables` 排除系统 schema；MySQL 当前数据库；SQLite `sqlite_schema` 排除 `sqlite_*` 内部表），支持 `search`（绑定参数子串、大小写不敏感）、`offset` 分页，多取一行判断 `truncated`。
  - 表描述：列名、类型、是否可空、是否主键，按列顺序；PG 主键查询必须支持只读账号（不依赖可写权限）。
  - 若连接配置了非空 `allowed_tables`：表清单只返回白名单内表，只读查询校验仍限定白名单；配置为空数组 `[]` 时允许整个 Schema（由连接级授权与只读数据库账号约束）。`allowed_tables` 非空时写入不解析表白名单，写入边界由权限/数据库账号与事务保证。
- 连接测试：返回 `{connection_status, failure_reason, version, table_count, tables_truncated, elapsed_ms}`；失败原因只返回稳定错误码，绝不返回驱动原始文本、DSN 或主机信息。
- 错误映射：保留 `query_timeout`、`query_failed`、`invalid_argument`、`read_only_statement`、`table_not_allowed`、`invalid_query`、`connection_failed` 等稳定码；新增错误码只用于领域语义（如 `database_access_denied`、`database_target_changed`、`database_request_conflict`、`database_request_not_found`、`database_connection_not_found`）。错误信息不含 SQL 原文/参数/结果/DSN。
- 连接池：复用现有 `pg`/`mysql2` 连接池；每次取连接后设置本次事务级超时/只读并在归还前恢复会话状态，避免只读/超时设置泄漏到池中其他请求；进程关闭时通过现有 `closeDatabaseConnectionPools` 关闭。SQLite 每次操作按需打开文件连接并关闭。

## 8. 数据模型（迁移 `v3.3_0003__expand_database_capability.sql` 起，forward-only）

1. **扩展 `database_connections`**：
   - 放宽 `ck_database_connections_driver` 为 `('postgres','mysql','mariadb','sqlite')`（只追加枚举值）。
   - 增加 `last_test_ok boolean`（NULL 表示未测）、`last_tested_at timestamptz`。
   - 旧行默认 `last_test_ok = NULL`；不新增连接串字段。
   - SQLite 目标：`dsn_ref` 解析出的值为绝对文件路径或 `sqlite:/绝对路径`；`schema_name` 默认 `main`。PG/MySQL/MariaDB 解析 DSN URL（MariaDB 接受 `mariadb://`/`mysql://`）。
2. **`database_connection_grants`**：
   - 字段：`id`、`public_id`(16)、`org_id`、`namespace_id`、`connection_id` FK `database_connections(id)`、`api_key_id` nullable FK `api_keys(id)`、`level` (`read|ask|write|none`)、`status`(`active|archived`)、`created_by`、`created_at`、`updated_at`。
   - `api_key_id IS NULL` 表示连接默认级别；`api_key_id` 非空表示该 API Key 覆盖（`none` 表示显式禁止，缺行表示继承默认）；默认行不允许 `none`（撤销默认即归档/删除行）。
   - 唯一索引：默认行 `(connection_id) WHERE api_key_id IS NULL AND status='active'`；覆盖行 `(connection_id, api_key_id) WHERE api_key_id IS NOT NULL AND status='active'`；`uk_*_public_id`；`idx_database_connection_grants_namespace_status(namespace_id, status)`。
3. **`database_query_requests`**（审批）：
   - 字段：`id`、`public_id`(16)、`org_id`、`namespace_id`、`connection_id` nullable FK、`api_key_id` FK `api_keys(id)`、`request_kind` (`access|execute`)、`action` (`query|execute` nullable)、`reason`（≤1024，供展示，不进入事件/日志）、`sql`（≤16384，精确待执行语句）、`params` jsonb、`params_text` text、`target_hash` varchar(64)（execute 固定连接的目标指纹）、`status` (`pending|executing|granted|completed|denied|failed|unknown|unavailable`)、`answer` jsonb nullable（一次性领取的结果/答复，含限额内结果与 elapsed）、`response_expires_at` timestamptz nullable、`resolved_by` bigint nullable、`resolved_at` timestamptz、`consumed_at` timestamptz nullable、`expires_at`（pending 过期默认 now()+300s）、`created_at`、`updated_at`。
   - 约束：每个 API Key 最多一个 `pending`/`executing` 请求（部分唯一索引 `(api_key_id) WHERE status IN ('pending','executing')`）；同一组织同时 `pending/executing/未领取答复` 总数 ≤64（事务内计数，满返回 `busy`）；一处 `status='pending'` 原子认领 `UPDATE … WHERE status='pending' RETURNING`，防止重复点击执行两次。
   - TTL：pending 5 分钟未处理 → 过期不可用；答复/结果 5 分钟未领取 → 过期不可用；执行中进程异常遗留 `executing` 超过 TTL → 状态查询返回 `unknown`。
4. **`database_query_records`**（执行历史与快照）：
   - 字段：`id`、`public_id`(16)、`org_id`、`namespace_id`、`connection_id`、`principal_kind` (`user|api_key`)、`principal_id`、`action` (`schema|query|execute`)、`sql`（截断至 2048 字符）、`sql_complete` boolean、`parameterized` boolean、`sql_sha256`、`success` boolean、`error_code`、`row_count`、`affected_rows` nullable、`elapsed_ms`、`truncated` boolean、`target_hash`、`result` jsonb nullable（仅 Agent 非 schema 结果快照保留最近 12 个；未选中的置 NULL）、`request_public_id` nullable、`created_at`。
   - 每个连接只保留最近 100 条历史（插入时同事务裁剪），快照每个连接（或按 API Key，二选一由实现定，需在实现中保持一致）保留最近 12 个非空 `result`；历史查询只返回当前 `target_hash` 匹配的记录（环境变量连接串被改到别的目标后旧记录自动隐藏）。
5. **`database_saved_queries`**：
   - 字段：`id`、`public_id`、`org_id`、`namespace_id`、`connection_id`、`created_by`（用户 id）、`sql`（≤128 KiB）、`sql_sha256`、`status`(`active|archived`)、`created_at`、`updated_at`。
   - 唯一索引 `(connection_id, sql_sha256) WHERE status='active'`；`(namespace_id, status)` 索引；连接删除/换身份时归档清理。
6. 所有新表遵守 `public_id`、`org_id`、`namespace_id`、`status`/`(namespace_id, ...)` 索引规范；连接软删时同步归档/清理授权、请求、收藏、历史（记录可清理或 hidden，审批必须失效）。

### 目标指纹 `target_hash`

- 计算方式：对解析后的目标非敏感部分做 SHA-256：驱动 + 协议 + 主机 + 端口 + 数据库/文件绝对路径 + 用户名 + schema（排除密码及密码类 query 参数）。密码轮换不改变指纹；换服务器/账号/库/文件/驱动会改变指纹。
- 用途：审批请求绑定 `target_hash`，处理时重算并比对；历史记录按当前指纹过滤；`dsn_ref` 指向的环境变量值变化导致目标变化时，不自动改连接 ID，但旧审批处理失败/不可用、旧历史隐藏。显式把连接的 driver/`dsn_ref`/`schema_name` 改成不同目标时走 §9 的轮换身份。

## 9. 连接生命周期

- 创建/更新目标字段（`driver`、`dsn_ref`、`schema_name`）前先测试连接；测试失败不保存（更新失败不覆盖旧值）。
- 提供一个未保存配置的测试入口（`POST /v3/namespaces/:ns/database/connections/test`，body 为 driver/dsn_ref/schema_name/allowed_tables?），供新建/编辑弹窗“测试连接”。
- 更新时若目标变化（driver/dsn_ref/schema_name 任一改变导致目标指纹不同）：**轮换连接身份**——事务内先把旧行标记 `status='deleted'`（不新增 `archived` 状态；现有名称部分唯一索引 `WHERE status <> 'deleted'` 和其他读取过滤已把 deleted 排除，旧行保留供外键与审计追溯），再插入新行、分配新 `public_id`（可沿用名称）；清理旧连接授权、未领取审批/答复与失效待处理审批，清理收藏、历史与测试状态；新连接默认无 Agent 授权。仅改名/改 `allowed_tables`/重测不轮换。
- 更新先测试后写库；写库失败不留新密钥/状态（密钥是环境引用，无写入）。
- 删除：软删连接（`status='deleted'`）并归档其授权、失效其待处理审批、隐藏/清理历史收藏；保留名称唯一约束按 `status <> 'deleted'` 继续生效。
- `sources.config.connection_id` 不自动改写也不阻止轮换/删除：引用旧连接 id 的 database 来源保持原配置，在同步/浏览/测试时按现有语义返回 `db_connection_unavailable`，由用户手动改为新连接；不做级联更新或静默重指向。
- 默认名称：未填时按数据库/文件名生成（SQLite 文件名，PG/MySQL/MariaDB 库名或主机），上限 128。
- `last_test_ok`/`last_tested_at`：测试成功/失败更新；列表返回状态；成功测试同时返回版本与表数（表数受截断影响时给 `tables_truncated`）。

## 10. 授权模型

- 级别：`read | ask | write | none`。
- 用户（JWT）：沿用 Namespace ACL。列表/浏览/只读查询/历史/收藏读取需 `read`；连接管理、测试、写入执行、授权管理、处理审批需 `write` + `source.database` 插件启用门槛（读路径不受停用影响，但执行审批中的“单次写入”属于写，停用时拒绝）。
- API Key（`Principal.kind === "api_key"`）**外层边界**：所有数据库 Agent 路由/工具先走现有 Namespace 权限判定（`Authorizer.require({ principal, action: "read", resourceType: "space", resourceId: namespaceId, namespaceId })`，包含既有 `api_key_scopes` 的 read 范围与角色/ACL 规则）。Namespace 可读是前提；Agent 操作不再要求 Namespace `write`，写能力只由连接级 `ask|write` 决定。`db_request_access` 及审批授予的 `read` 只写连接授权，不补写 `api_key_scopes` 或角色绑定；对 API Key 不可读的 Namespace 返回权限拒绝（不泄漏连接/Namespace 存在性）。
- API Key 有效连接级别解析顺序：
  1. 连接非 active 或不存在 → 无权限；
  2. 该 `(connection, api_key)` 有效覆盖行 → 其 level（`none` 即禁止）；
  3. 连接默认行 → 其 level；
  4. 否则无权限（默认不能用）。
- 权限校验：
  - `db_list_connections`：只列调用 API Key 有效级别非 none 且其 Namespace 可读的连接；可带 `namespace_id` 过滤（不可读 Namespace 的过滤返回权限拒绝或空，不暴露存在性；定为权限拒绝）。
  - `db_describe` / `db_query`：需要连接级 `read|ask|write`；`db_execute`：需要 `write` 或 `ask`；`read` 调 `db_execute` 返回拒绝。
  - 连接定位：输入可以是连接 public_id；否则按名称在“调用 API Key 可读 Namespace 内有效级别非 none 的连接集合”中匹配（带 `namespace_id` 时只在该 Namespace 内），唯一才命中；歧义/不存在/不可读统一返回无权限类拒绝，不暴露连接是否存在。
  - 后端向 `source` 模块注入 `NamespaceAccess` 端口（由 permission 模块现有 `PermissionService` 实现，source 不直接查权限表）：`requireRead(principal, namespaceId)` 与 `listReadableNamespaceIds(principal)`；后者只读列举可读 Namespace，用于免 `namespace_id` 的列表/名称定位，不改变现有权限优先级。
- 用户 API：
  - `GET /v3/namespaces/:ns/database/connections/:id/grants`：返回默认级别（`none` 表示未设置）、API Key 覆盖列表与有效级别（分页/过滤不做，API Key 数量有限）。
  - `PUT /v3/namespaces/:ns/database/connections/:id/grants/default`：body `{ level: "read"|"ask"|"write"|"none" }`；`none` 移除默认。
  - `PUT /v3/namespaces/:ns/database/connections/:id/grants/api-keys/:apiKeyPublicId`：body `{ level: "read"|"ask"|"write"|"none"|null }`；`null` 删除覆盖恢复继承；API Key 必须属于当前 org；返回有效级别。连接级授权不替代 Namespace ACL，API Key 仍需在现有权限体系中可读该 Namespace 才能使用连接。
  - 授权变更对受影响 API Key 只在有效级别实际变化时失效其待处理审批与未领取答复；失效后请求状态查询返回 `unavailable`，处理接口返回冲突/不可用。
  - 手动设置 API Key 授权时可带 `request`（审批 public_id）：若匹配该 API Key 的无连接绑定访问申请，则同时办结为 `granted`（与 duolo `grants/set` 的 `request` 行为一致）。
- 事件：`database.grant.changed`（`connection_id`、`api_key_id` 可空、`level`、`reason`? 仅存 id 与 level）。

## 11. 审批（ask）状态机与接口

### 入队

- `db_execute` 在有效级别 `ask` 时不执行，创建 `request_kind=execute` 请求：固定连接、`action=execute`、精确 `sql`、`params`、`params_text`、`target_hash`。SQL 非空且 ≤16384，参数 ≤256 且序列化文本 ≤16384，超限拒绝访问类错误。返回 `{status:"pending", request:"<public_id>", executed:false}`。
- 每个 API Key 已有待处理/执行中请求、或 org 未领取总数达 64 → 返回 `{status:"busy", executed:false}`（不入库），不阻塞其他请求。
- `db_request_access`：body `{ namespace_id, reason, sql?, params? }`；先要求调用 API Key 对目标 Namespace 有现有 `space read` 权限（否则拒绝）；`reason` 1..1024；可选 SQL 为只读查询（≤16384，参数限制同上）；Namespace 无 active 连接 → 返回 `{status:"no_connections", executed:false}`；否则创建 `request_kind=access` 请求（无连接绑定，携带可选只读操作）。每次只允许一个待处理。
- `db_execute` 的 `ask` 审批绝不试跑 SQL、不估算影响行数。

入队不写入待执行 SQL 到事件；仅在 `database_query_requests` 保存，记录创建事件只含 id/连接/调用方/状态。

### 处理（用户）

- 列表：`GET /v3/namespaces/:ns/database/requests?status=pending`（默认列出待处理；可查最近处理记录）返回请求公开信息：`id/public_id`、`request_kind`、`api_key`（public id/name）、`connection`（public id/name 可空）、`reason`、`sql`、`params_text`、`expires_at`、`created_at`、`status`。需要 Namespace `read`（执行/拒绝动作需要 `write`）。响应不返回参数原始对象（避免 JS 丢精度），用 `params_text` 展示；敏感内容仅授权用户可见。
- 处理：`POST /v3/namespaces/:ns/database/requests/:id/resolve`，body `{ decision: "deny"|"once"|"read", connection_id?: string }`。校验请求属于该 Namespace/Org、仍是 `pending`、未过期。
  - `deny`：标记 `denied`，答复可领取（5 分钟）。
  - `once`（`request_kind=execute`）：要求请求已绑定连接；重算当前连接 `target_hash` 必须等于请求保存值；重算有效级别必须仍为 `ask`；原子认领为 `executing` 后执行精确保存的操作（`write` 级别），成功存 `completed`+结果答复，失败存 `failed`；结果答复 5 分钟可领取。不得接受客户端替换 SQL/参数/连接。
  - `once`（`request_kind=access`）：必须指定 `connection_id`（属于该 Namespace 且 active，调用方有 `write` 权限）；只允许执行请求附带的那一条只读 SQL（没有则拒绝）；不授予后续权限；执行成功后 `completed`+结果，失败 `failed`。执行读操作是否需要插件门控：执行是审批闭环的一部分，按写入类动作处理，要求插件启用。
  - `read`（仅 `request_kind=access` 且无绑定连接）：必须指定 `connection_id`；仅当该 API Key 当前有效级别为无权限（无覆盖且默认无权限）时允许（已有 ask/write/read 或显式 none 则拒绝，遵循 duolo 逻辑；`none` 是否可提升由实现保持“仅当前无权限”即可，文档明确）；将覆盖授权设为 `read`（写操作需插件启用），请求状态 `granted`；答复可领取 `granted` + 连接信息。若用户已有 `none` 覆盖，按“当前有效级别为 none”视为无权限处理还是拒绝？**定为：`none` 视为当前无权限，允许授予 read**；与 duolo `task_access(...).0.is_none()` 一致（null 和 none 都映射到无访问）。
  - 过期/不匹配/已处理 → 明确错误：`database_request_not_found`(404) 或 `database_request_conflict`(409) 或 `database_target_changed`(409)；不执行任何 SQL。
- 并发：两个用户/两次点击同时处理同一请求，只有一个能 `UPDATE ... WHERE status='pending' RETURNING` 成功；另一个冲突。

### Agent 领取

- `db_request_status`：body `{ request: "<public_id>" }`。仅请求所属 API Key 可查询；其他/不存在返回 `unavailable`。逻辑：
  - `pending`（未过期）→ `{status:"pending"}`；
  - `executing` → `{status:"pending"}`（超过 TTL 未完成 → `unknown`）；
  - `granted`/`completed`/`denied` 且有未领取答复且未过期 → 原子标记 `consumed_at` 并返回答复（`granted` 带 connection；`completed` 带结果；`denied` 状态）；同一请求再次领取 → `unavailable`；
  - 已过期/已领取/失效/不存在 → `{status:"unavailable"}`；
  - 执行失败 `failed`，状态未知 `unknown`；两者答复可领取一次。
- 结果领取不需要插件启用？工具调用统一在插件停用时被拒绝；状态领取也按工具统一拒绝（见 §13）。
- 断连/进程崩溃导致执行中的请求超过 TTL → 状态查询返回 `unknown`，绝不自动重试写入。

### 失效

- 触发：API Key 有效级别变化、连接删除、连接重命名以外的目标轮换/身份轮换、环境变量目标指纹变化后处理校验、插件停用（处理写请求时校验）、审批过期。
- 动作：受影响 `pending`/`executing` 之外的未领取答复与待处理请求标记不可用/清理；`executing` 无法取消时保持到完成或 TTL 判 `unknown`。不自动重试任何写入。
- 手动授权（带匹配 `request` 的 `PUT grants/api-keys/:id`）可将无绑定访问申请直接标 `granted` 并返回答复。

### 状态/答复语义表

| 场景 | 返回/状态 |
| --- | --- |
| 无连接可申请 | `no_connections` |
| 同一 API Key 已有待处理/执行中，或 org 达 64 上限 | `busy` |
| 已入队待审批 | `pending` |
| 用户拒绝 | 答复 `denied` |
| 用户授予只读 | 答复 `granted` + 连接 |
| 单次执行成功 | 答复 `completed` + 结果（≤200 行/512KiB） |
| 单次执行失败 | 答复 `failed`（`retry:false`） |
| 执行状态无法确认（遗留 executing/超时） | `unknown`（`retry:false`） |
| 过期/已领取/被失效/非本人请求 | `unavailable` |

## 12. 用户与 Agent API / 契约

### 用户 API（扩展 `database.routes.ts`）

- 连接：保留路径
  - `GET/POST /v3/namespaces/:ns/database/connections`、`GET/PATCH/DELETE …/:id`
  - `POST …/:id/test`（返回扩展字段）；新增 `POST /v3/namespaces/:ns/database/connections/test`（未保存配置测试，写权限 + 门控）
  - `GET …/:id/tables?search=&offset=` → 真实 Schema 表清单（受 `allowed_tables` 过滤，返回 items/truncated/offset）；`GET …/:id/tables/:table/columns?schema=`（列名/类型/nullable/pk）
  - `GET …/:id/tables/:table/rows?offset=&limit=` → 保留，支持白名单为空时的真实表白名单校验（表存在/在当前 Schema；`where` 仅来自允许配置）
  - `POST …/:id/query` → 只读查询（保持旧语义，响应 `rows` 允许 null 单元格，补参数/记录/审计）
  - `POST …/:id/execute` → 面板写入执行（Namespace write + 插件启用 + 审计 + 记录；返回 columns/rows/truncated/affected/row_count/elapsed_ms）
  - `GET …/:id/history?limit=`、`GET /v3/namespaces/:ns/database/records/:recordId/result`（快照读取，仅当前目标与可读连接可见）
  - `GET/POST/DELETE …/:id/saved-queries`（列表/收藏/取消收藏；写需要 write+门控；收藏 SQL 原文仅授权用户可见）
  - 授权端点见 §10；审批端点见 §11
- 响应/请求 DTO 在 `packages/contracts/src/api/database-connections.ts` 定义并导出；前端生成/手写 API 文件同步更新。
- 现有 `GET/POST /v3/sources/:id/db/*`、`POST /v3/sources/db/test` 兼容保留，内部改用同一执行内核；`sources.config.connection_id` 复用连接的 `allowed_tables` 必须非空才可用于同步（空表清单同步时返回 `tables_required`）。

### Agent 专用 HTTP API

MCP 工具调用新增的 Agent 专用路由（不复用用户路由；仅 `principal.kind === "api_key"` 可调用，JWT 用户调用返回 403）。路由先按现有 Namespace ACL 校验 `space read`，再按 §10 解析连接级授权；`source.database` 停用时全部返回 `plugin_disabled`：

- `GET /v3/database/connections?namespace_id=`
- `POST /v3/database/describe`
- `POST /v3/database/query`
- `POST /v3/database/execute`
- `POST /v3/database/access-requests`
- `GET /v3/database/access-requests/:id`

请求/响应 DTO 同样定义在 `packages/contracts`，SDK 工具只调用这组路由，不另写数据库执行路径。除 `access-requests` 必带 `namespace_id` 外，其余请求可带 `namespace_id` 限定范围；未带时按 §10 在调用方可读 Namespace 内解析连接。

### MCP / SDK 工具（`packages/contracts/sdk/src/mcp.ts` 注册）

全部工具先要求 `source.database` 插件启用（否则 `plugin_disabled`），再按 API Key 的 Namespace 可读性与连接级授权校验；输入输出遵守 MCP 契约：

| 工具 | 输入 | 行为 |
| --- | --- | --- |
| `db_list_connections` | `{namespace_id?}` | 返回已授权连接：`id`、`name`、`namespace_id`、`kind`、`parameter`（PostgreSQL `$1`，MySQL/MariaDB/SQLite `?`）、`access`；无授权返回空数组 |
| `db_describe` | `{connection, table?, schema?, search?, offset?}` | 表清单或列描述，分页/搜索；需要 read 及以上 |
| `db_query` | `{connection, sql, params?}` | 单条只读查询；返回 columns/rows/truncated/elapsed_ms；记录历史与快照 |
| `db_execute` | `{connection, sql, params?}` | write 直接执行（记录+审计）；ask 入队并返回 pending；read 拒绝 |
| `db_request_access` | `{namespace_id, reason, sql?, params?}` | 申请只读访问/一次只读查询；返回 pending/busy/no_connections |
| `db_request_status` | `{request}` | 领取一次结果/状态 |

- 工具结果中的空单元格为 `null`；schema/query 结果字段 `columns`、`rows`、`truncated`、`elapsed_ms`；写入结果加 `affected`。
- SDK 工具只通过 corekg HTTP API 执行，错误映射保持统一错误信封；拒绝类信息不泄露连接是否存在。

### 事件与审计

在 `packages/contracts/src/events/registry.ts` 登记并带样例，`db.query.executed` 兼容扩展（looseObject）：

- `db.query.executed`：保留现有字段（connection_id、actor_id、row_count、elapsed_ms、sql_sha256、truncated），新增可选 `principal_kind`、`action`、`success`、`error_code`（只读查询/结构描述）。
- `db.statement.executed`：写入执行（connection_id、actor_id、principal_kind、affected_rows、row_count、elapsed_ms、sql_sha256、success、error_code、truncated）。
- `db.request.queued`：审批入队（request_id、connection_id 可空、api_key_id、request_kind）。
- `db.request.resolved`：审批处理（request_id、decision、status、connection_id 可空、api_key_id、actor_id）。
- `database.grant.changed`：授权变更（connection_id、api_key_id 可空、level）。
- 所有事件只含内部/public id、计数、哈希、耗时、布尔、枚举；**不含 SQL 原文、参数值、结果、reason、DSN**。
- 成功与失败都写记录与事件；事件通过 outbox 与记录/审批状态写在同一事务（执行外部 SQL 之后的记录事务），纯读查询记录也写事件。

## 13. 插件门控与停用语义

- 用户读路径（连接列表/详情/表/列/只读行/只读查询/历史/收藏读取）保持可用（沿用现状）。
- 用户写/测试/连接管理/授权管理/收藏变更/面板写入执行/处理审批（含 deny/read/once）要求 `source.database` 启用，停用返回 409 `plugin_disabled`；入口隐藏由前端现有插件目录控制。
- MCP 数据库工具：插件停用时全部返回 `plugin_disabled`（不列连接、不查询、不领结果），与 duolo 的“插件关掉工具就不出现、调用被拒”一致。
- 停用不删除任何已有数据；恢复启用后授权/历史/收藏仍保留（过期审批除外）。

## 14. 前端（`frontend/web`）

改 `DatabaseConnectionsPage` 及 API 封装（遵循 `docs/contributing/frontend-interaction-spec.md` 与现有 v3 组件/设计 token/i18n 约定）：

- 连接管理：支持四种驱动；`dsn_ref` 提示环境变量引用；schema、`allowed_tables` 可选（留空表示整 Schema）；新建/编辑弹窗可“测试连接”（调未保存测试接口），保存服务端仍强制先测；列表显示最近测试状态。
- 连接工作区：
  - Schema 浏览器：真实表分页/搜索、查看列（类型/可空/主键）、预览行；
  - SQL 编辑器：参数（JSON 数组或键值输入）、只读查询、写入执行（二次确认 + 只读账号/影响范围风险提示）、结果表（null 显示区分空串）、截断提示、行数/耗时、CSV 导出（仅当前返回数据，不覆盖本地文件）；
  - 历史（最近 100，显示 SQL 截断标记/参数化、成功/失败、调用方归属，可打开保留的快照）；
  - 收藏 SQL（按连接）；
- 审批页/页签：待处理列表显示 API Key、连接（可空）、用途 `reason`、SQL、`params_text`、过期倒计时；动作拒绝/仅此次执行/授予只读（选择连接）；处理完刷新并显示结果；
- 授权页签：按连接显示默认级别与 API Key 覆盖（继承/read/ask/write/none/清除继承），API Key 列表从现有组织 API Key 接口获取；
- 不新增图表、终端/聊天引用、`.env` 扫描。

## 15. 文档与迁移同步

- 修改 `docs/design/V3_0_命名空间与插件架构.md` §4.3.2 为完整数据库能力（四驱动、可选白名单、写入执行、连接级授权、审批、MCP 工具、记录/收藏表、门控语义）。
- 修改 `docs/decisions/2026-12-04-v3-baseline.md` §13：将“v1 ACL 仅到 Namespace 级（不做连接级 ACL）”改为“用户仍按 Namespace ACL；Agent/API Key 增加连接级 read/ask/write 授权；v1 不做用户级连接资源 ACL”。
- 更新 `docs/design/V3_4.2_MCP与SDK.md` 工具清单与 `docs/design/V3_0_模块索引.md`（如包/模块表无变化则只核对，不加包）。
- `docs/contributing/migration-spec.md` 规则不变，新增迁移按 forward-only；放宽 driver CHECK 只追加枚举值（脚本需通过迁移 lint）。
- `packages/contracts` API/事件/SDK 先生成或手写更新（生成物不手改，按仓库现有生成流程）；前端 API 封装同步。
- 设计文档提交到 `docs/superpowers/specs/2026-12-17-database-capability-design.md`；实施计划随后放 `docs/superpowers/plans/`。

## 16. 实施切分与验收

### P1 执行内核与连接生命周期

- 驱动层统一内核支持四驱动、三种动作、单语句、限额、超时/取消、类型保真、Schema 浏览/描述、扩展测试（版本/表数）。
- 连接先测后存、目标变化轮换身份并清理、可选白名单、测试状态；旧只读路由/知识同步回归。
- 验收：单元测试覆盖限额/类型/校验；SQLite 临时文件测试；PG/MySQL/MariaDB 环境守卫的真实驱动测试（缺环境 skip）；现有 source/db 测试通过。

### P2 授权、审批与历史持久化

- 新迁移、repository、grant service、request service、history/saved service、用户路由与契约。
- 审批一次性/并发/目标校验/TTL/失效/限额语义；授权变更失效传播；审计事件；轮换连接身份清理关联数据且 Sources 保留旧 id 并报 `db_connection_unavailable`。
- 验收：fake repo 单元测试 + 真实 PG 守卫的并发/有效期测试；停用/越权/跨 Namespace 隔离测试；API Key 的 Namespace `space read` × 连接级 `none/read/ask/write` 权限矩阵测试（含无 Namespace 权限时拒绝 list/query/execute/request_access）。

### P3 MCP 工具与 SDK

- 6 个 MCP 工具、SDK 注册、插件门控、API Key 授权、结果/历史/快照、错误映射。
- 验收：SDK/MCP 合约测试覆盖授权矩阵（none/read/ask/write）、busy/no_connections、一次性领取、参数大整数（字符串）与空值；现有 MCP 工具回归。

### P4 前端与文档

- 连接管理/工作区/审批/授权 UI、CSV、历史快照；文档更新；全量 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`。
- 验收：前端构建与测试通过；手工/集成路径覆盖：建连→测试→浏览→查询→面板写入→保存收藏→配置 API Key 授权→Agent ask 写入→面板审批→状态领取。

## 17. 风险与待实现决定

- **只读权限边界**：只读 SQL 校验不是数据库权限边界；生产连接必须使用只读/最小权限数据库账号，UI 与文档保留提示。
- **SQLite 服务端风险**：`dsn_ref` 指向服务器本地文件；只允许绝对路径已存在文件，禁止创建；需要运维把可读/可写文件纳入受控目录，文档写明。
- **大整数参数**：Node JSON 解析会丢 >2^53 精度，契约要求大整数以字符串传；实现需在单测中验证绑定与审批原样执行。
- **连接池会话污染**：MySQL/PostgreSQL 池化连接必须在归还前恢复会话设置（只读/超时/事务），否则影响后续请求。
- **审批敏感数据**：请求表暂存精确 SQL/参数最多 5 分钟；不进入事件、日志、错误响应；过期后清理或置不可用；收藏 SQL 原文明文入库（仅授权成员可读）。
- **多实例**：审批/记录全部落库；执行中进程崩溃由 TTL 判 `unknown`，不自动重试写入。
- **API Key 的 Namespace 权限前置**：Agent 数据库工具仍受现有 `api_key_scopes`/ACL 约束；当前 API Key 管理路由没有 scope 配置入口，本能力不新增 scope 管理，授权连接不会自动扩大 Namespace 权限。实现/验收需通过既有权限测试方式配置 API Key 可读 Namespace，并在前端授权页提示“仅对已有 Namespace 读权限的 API Key 生效”。
- **实现层留给 builder**：repository 拆分数、清理任务懒执行位置、快照保留维度（连接或 API Key）、前端组件拆分与测试工具选型、SQLite 驱动库选择（优先 Node 22 内置 `node:sqlite`，若能力不足在 `package.json` 选用维护中的依赖并说明）。

## 18. 实施完成记录与差异（2026-12-17）

- 实施计划：`docs/superpowers/plans/2026-12-17-database-capability.md`（Task 1–12 全部完成并逐任务提交到 `feat/database-capability`）。
- 迁移：`v3.3_0003__expand_database_capability.sql` 扩展四驱动枚举与 `last_test_ok/last_tested_at`，新增 `database_connection_grants`、`database_query_requests`、`database_query_records`、`database_saved_queries` 及所需唯一/部分/NAMESPACE 索引。
- 执行内核：`packages/integrations/src/source-connectors/database-engine.ts` + `database-pg.ts`/`database-mysql.ts`/`database-sqlite.ts`，参数化单语句、只读事务、15s 超时/取消、200 行/512KiB 截断、类型保真与 Schema 描述；连接池会话状态恢复；未提供 `COREKG_TEST_PG_DSN`/`COREKG_TEST_MYSQL_DSN`/`COREKG_TEST_MARIADB_DSN` 时真实驱动测试 skip（PostgreSQL 可回退 `TEST_DATABASE_URL`）。
- 与设计稿的实施差异：
  - SQLite 连接参数占位符对外返回 `?`（设计 §12 表曾写 `?1`）；底层 `node:sqlite` 预编译接受 `?`，待消费者确需编号占位符时再改。
  - 结果快照维度定为“按连接保留最近 12 个非空结果”，且仅对 `principal_kind=api_key` 的非 schema 查询/执行保存；用户面板查询不保存结果快照。
  - `db.query.executed` 在新执行路径（`DatabaseExecutionService`）对 schema/query 的成功与失败均与记录同事务写入，并带可选 `principal_kind/action/success/error_code`；旧 `DatabaseConnectionService.queryReadonly` 兼容路径保持成功才写、字段兼容。写入执行使用 `db.statement.executed`；审批/授权事件见 §12。
  - 授权变更失效传播由 `DatabaseRequestGrantEffects` 落 PostgreSQL：有效级别实际变化时失效该 API Key 的 `pending` 与未领取答复（不触碰 `executing`）；`PUT grants/api-keys/:id` 带 `request` 时可办结匹配的无绑定 access 申请。
  - 连接清理由 `PostgresDatabaseConnectionCleanupRepository` 在连接轮换/删除同事务归档授权、失效/归档请求、归档收藏与执行记录并清空快照；`sources.config.connection_id` 不自动改写。
  - 前端 `DatabaseConnectionsPage` 以页签整合连接管理、审批请求、授权管理；审批列表只展示 `params_text` 不返回参数原始对象；写操作受 `canManage`（Namespace admin 且 `source.database` 启用）门控。
- 验证：`packages/modules/source/tests/database-requests.test.ts` 中 fake 端到端流程覆盖建连→浏览→查询→写→收藏→授权→Agent ask→审批→一次性领取，并校验事件 schema 与无 SQL/DSN 泄漏；真实 PG 守卫用例（连接/授权/历史/审批并发/清理/迁移 schema）通过；MySQL/MariaDB 真实驱动需对应测试 DSN 环境变量；全量 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 见提交与验收记录。
