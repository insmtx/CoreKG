# 插件体系与数据库能力实施方案（按 CoreKG 现状改造，参考 Duolo）

> 状态：建议方案，待确认后拆任务执行。
> 依据：`docs/design/V3_0_命名空间与插件架构.md`、`docs/decisions/2026-12-04-v3-baseline.md` §13、`docs/design/V3_2.1_数据源.md`、`docs/contributing/migration-spec.md`，以及对当前代码的核对。
> 关系：承接 Namespace M1（`docs/plans/2026-12-15-namespace-m1.md`）；只覆盖插件契约、Namespace 启停与数据库能力，不重做 Namespace 改造。

**目标：** 在现有 Singer/TypeScript 多租户服务端架构上补最小插件契约与 Namespace 级启停配置；把现有的数据库来源浏览能力升级为可声明、可校验、可审计的只读数据库能力，不做独立插件运行时，也不推翻现有 `source` 模块。

**架构一句话：** 借 Duolo 的“清单契约 + 注册表 + Namespace 启停 + 停用只读 + 边界测试”和数据库能力的参数/限额/审计思路；落点全部复用现有 `framework/plugins`、`source` 模块、`integrations` 数据库连接器与 `permission` 授权。

**技术栈：** TypeScript、Fastify、Kysely、PostgreSQL、Zod、React、Vite、Vitest、pnpm/turbo。

---

## 0. 先看当前项目事实（避免照搬）

已核对代码：

- `packages/framework/src/plugins/` 已有 `PluginManifest { name, version, kind, configSchema, inputs, outputs, supports }`、`InMemoryPluginRegistry`、`InProcessPluginHost`；`kind` 为单值 `source | parser | transform | index | publisher`。
- 处理链已有三个 manifest：`parser-router`、`passage.index`、`passage.publish`；`backend/corekg/src/modules.ts` 为校验 profile 注册了空 handler，`backend/workers/ts/src/handlers.ts` 注册真实 handler。**清单与处理器当前混在同一个 registry，API 进程持有假插件。**
- `source` 模块已经支持 `database` 来源：`packages/integrations/src/source-connectors/database.ts` 已实现 postgres/mysql 连接、`SOURCE_*` 引用解析、表/列/where 白名单校验、分页读取和连接池复用；`/v3/sources/:id/db/tables`、`/v3/sources/:id/db/tables/:table/rows`、`/v3/sources/db/test` 已存在（`packages/modules/source/src/interfaces/db-browser.routes.ts`）。
- `source` 已有密钥规则 `configSecretError` / `isAllowedSourceRef`（只允许 `SOURCE_*` 引用），但不允许明文密码。
- `AppError(code, status, message)` 的 code 是任意 string；模块已在使用 `source_conflict`、`tag_name_exists` 等领域错误码，不需要改 `packages/contracts/src/errors.ts` 的 `ErrorCode`。
- `namespaces` 与部分表的 `namespace_id` 已由 `database/migrations/v3.2_0003__expand_namespace.sql` 引入；当前最新迁移就是 `v3.2_0003`，尚无 `namespace_plugins`。
- 事件中心 `packages/contracts/src/events/registry.ts` 已有 registry；outbox 由 framework 提供。
- 数据库没有所谓“数据库库”或独立数据库模块；Namespace M1 目标是 Namespace 下的平级插件资源。

因此本文对 Duolo 的取舍：

| Duolo 机制 | CoreKG 处理 | 原因 |
|---|---|---|
| 内核极小，内置功能也走插件接口 | 只把处理链、来源类型、能力资源登记 manifest；权限/审计/事件/任务/检索核心不动 | 多租户核心一致性不能下放插件 |
| 进程隔离、JS runner、第三方安装、启动器/激活事件、崩溃退避 | 不做 | v1 只支持随仓库发布的内置插件 |
| `capabilities` 审批同意框 | 暂不做运行时审批；manifest 仅保留可选的声明字段 | 无第三方进程，审批无安全收益 |
| `storage:own` / `secrets:own` / 系统钥匙串 | 不照搬：插件资源各自建表；密钥继续用现有 `SOURCE_*` 环境引用 | 复用现有密钥规则，不建第二套密钥存储 |
| `grants:own` 按任务授权 | 不照搬：沿用 `permission` 的用户/API Key + Namespace ACL | 授权主体模型不同 |
| agent_tools + 每 Agent 令牌 + MCP 桥 + 写审批 | 不做；数据库能力只读，不接 Agent/MCP | CoreKG 无本机 Agent 进程；避免再造令牌/审批队列 |
| 通用插件 UI iframe/组件树 | 不做；前端直接调用 contracts/API | 现有 Web 前端模型 |
| 清单单一事实、Namespace 启停、停用只读、边界测试、逐个停用测试 | 借 | 维护成本低、直接对应目标架构 |
| 数据库只读边界、表白名单、行/字节上限、SQL 哈希审计、limits 诚实说明 | 借并接入现有 database connector/db-browser | 当前缺只读查询、连接复用与审计 |

---

## 1. 核心原则

1. **插件只扩展，不接管核心**：编排、权限、事件、审计、任务、检索、证据继续由现有模块负责；插件经 manifest 和现有 Port 接入。
2. **Namespace 是唯一启停/配置边界**：组织不维护隐式插件状态；每个 Namespace 独立启用/配置。缺省值来自 manifest `defaultEnabled`，不需要为历史 Namespace 批量插行。
3. **清单是唯一事实**：处理链、来源、能力资源声明都进 manifest；未注册/未启用的插件不得进入新保存的 profile 或新运行的步骤。
4. **停用不等于删数据**：停用后写接口返回明确错误、入口隐藏、依赖它的 profile 不能保存/运行；已有数据仍可读。
5. **资源物理独立**：标签、词表、表格、QA、图谱继续用各自表；只新增 `namespace_plugins` 与 `database_connections`，不建通用 JSON 资源大表。
6. **权限和密钥不下放**：所有接口沿用现有 `authorizer`；数据库连接不落 DSN/密码，只存 `dsn_ref`；日志/响应/事件不输出解析后的密钥或查询结果原文。
7. **v1 只支持内置插件，契约按可扩展写但不写未使用的动态加载代码**。

---

## 2. 相关机制设计

### 2.1 清单与处理器分离（贴合当前代码）

当前问题：API 进程注册空 handler，Worker 注册真 handler，同一 registry 承担两件事。

改动：

- `packages/framework/src/plugins/types.ts`
  - **保留**现有 `name`、`version`、单值 `kind`（`kind` 增加 `"capability"`），不改成 `kinds[]`/`key`，避免动 `processing_profiles.stages`、`PluginRegistry.get(name@version)` 和现有三个 manifest/测试；与目标文档 §4.3 的字段差异写回文档登记。
  - 新增可选字段：
    ```ts
    export type PluginKind =
      | "source" | "parser" | "transform" | "index" | "publisher" | "capability";

    export interface PluginManifest {
      name: string;
      version: string;
      kind: PluginKind;
      configSchema: ZodType;
      inputs: string[];
      outputs: string[];
      supports: Array<"text" | "excel">;
      defaultEnabled?: boolean;          // 缺省 true
      resourceTypes?: string[];          // capability/source 插件可用，如 ["db_connection"]
      ui?: { settingsPage?: string };
      secretRefs?: string[];
    }
    ```
    `source` 类型插件（如 `source.database`）用 `kind: "source"` + `resourceTypes` 声明能力资源，不需要多 kind。
- 新增 `packages/framework/src/plugins/catalog.ts`
  - `PluginCatalog` 接口：`get(nameAtVersion)`、`list()`；`InMemoryPluginCatalog` 校验重复 `name@version`、`kind` 合法、`source/parser/...` 的 `supports` 非空（`capability` 的 `resourceTypes` 非空）、`configSchema.safeParse({})` 能返回结构结果。
- `registry.ts`/`host.ts` 不动接口；新增的 `PluginCatalog` 只服务 API 校验与列表。
- 组合根：
  - 新增 `backend/corekg/src/plugin-catalog.ts`（或 `packages/modules/pipeline/src/plugins.ts` 导出 `builtinPluginManifests`，供 API 和 Worker 共用）；API 只建 catalog，不再注册空 handler。
  - `backend/workers/ts/src/handlers.ts` 注册真实 handler 时同时从同一 manifest 列表构造 registry；`packages/modules/pipeline` 的 profile 校验改为接收 `PluginCatalog`（或现有 `ProfilePluginRegistry` 接口保持兼容，仅由 catalog 实现）。
- 现有三个 manifest 只补 `defaultEnabled: true`，保持 `name/version/kind` 不变。

### 2.2 Namespace 插件启停与配置

迁移新增表（当前最新 `v3.2_0003`；实施时取最新序号，若 M1 Contract 已合入则顺延）：

```sql
CREATE TABLE namespace_plugins (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  plugin_key varchar(128) NOT NULL,
  plugin_version varchar(64) NOT NULL,
  enabled boolean NOT NULL DEFAULT TRUE,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_hash varchar(64) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_namespace_plugins_status CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX uk_namespace_plugins_public_id ON namespace_plugins(public_id);
CREATE UNIQUE INDEX uk_namespace_plugins_namespace_key
  ON namespace_plugins(namespace_id, plugin_key);
CREATE INDEX idx_namespace_plugins_namespace_status
  ON namespace_plugins(namespace_id, status);
```

- `plugin_key` 用现有 manifest `name`（如 `parser-router`、`source.database`）；`plugin_version` 存 manifest 版本。
- 缺省规则：无行时按 manifest `defaultEnabled`（default true）生效；只在显式启停/改配置时写行。
- 配置校验：
  - `manifest.configSchema.safeParse(config)`；
  - 递归检查所有 `*_ref` 只能是 `SOURCE_*`、拒绝 `password/secret/token/api_key/...` 明文字段。把 `packages/modules/source/src/domain/source.ts` 的 `isAllowedSourceRef` / `configSecretError` / `SOURCE_REF_PATTERN` 上移到 `packages/framework/src/config/secret-ref.ts`，`source` 原导出保留转发，避免复制实现。
  - 保存成功计算 `config_hash`；敏感字段不回显，只返回引用名。
- 权限：沿用 `authorizer.require` + `resourceType: "space"`（Namespace 改造后跟现有目录解析一致），读列表 `read`，启停/配置 `write`；不建新 ACL。
- 事件：在 `packages/contracts/src/events/registry.ts` 加 `namespace.plugin.enabled` / `disabled` / `configured`（looseObject，字段 `namespace_id`、`plugin_key`、`plugin_version`、可选 `config_hash`），由服务层通过 `PostgresOutboxWriter` 写入。
- 错误：用 `AppError("plugin_disabled", 409, ...)`、`AppError("invalid_argument", 400, ...)` 等既有模式；不改 `errors.ts` 公开错误码。
- 新模块 `packages/modules/plugin`（先更新 `docs/design/V3_0_模块索引.md` 包清单）：
  ```text
  src/
  ├── domain/namespace-plugin.ts
  ├── application/plugin-service.ts
  ├── application/ports.ts
  ├── infrastructure/postgres-plugin.repository.ts
  ├── interfaces/plugin.routes.ts
  ├── module.ts
  └── index.ts
  ```
- 契约 `packages/contracts/src/api/plugins.ts`：
  - `NamespacePluginResponse { key, name, version, kind, enabled, default_enabled, config, resource_types, ui }`（`key` 对外即 manifest.name）；
  - `GET /v3/namespaces/:namespaceId/plugins`：合并内置 catalog 与 Namespace 行；
  - `PUT /v3/namespaces/:namespaceId/plugins/:key`：body `{ enabled?: boolean, config?: unknown }`；
  - 未注册插件 `404 not_found`；非法配置 `400 invalid_argument`；停用后依赖功能 `409 plugin_disabled`。

### 2.3 运行期检查（保存、启动、执行三次）

- `packages/modules/pipeline/src/application/ports.ts` 定义 Port：
  ```ts
  export interface NamespacePluginGate {
    isEnabled(namespaceId: number, pluginName: string): Promise<boolean>;
  }
  ```
- 注入点：`createPipelineModule` / `createPipelineRuntime` / `registerPipelineDispatcher` 的依赖增加该 Port，由 `backend/corekg/src/modules.ts` 与 `backend/workers/ts/src/handlers.ts` 用 `plugin` 模块服务实现。
- `profile-service.ts`：保存/新版本处理 profile 时检查每阶段 `kind` 与 `name@version` 已注册且该 Namespace 启用；否则 `invalid_argument` / `profile_invalid: plugin_disabled:<name>`。
- `PipelineOrchestrator.start`：启动前再检查，防止保存后停用；`dispatcher.ts` 执行前检查，命中停用则 step 标失败且 `retryable: false`，错误 `plugin_disabled:<name>`，不静默跳过。
- 处理链允许停用 `parser-router`、`passage.index`、`passage.publish` 与能力插件；逐个停用测试覆盖。
- 能力插件：标签、词表、Excel、QA、图谱及数据库写接口前置 `NamespacePluginGate`（或 `plugin` 模块提供的 `assertPluginEnabled`），停用时写返回 `409 plugin_disabled`，读/列表保留只读（是否允许读由能力决定，数据库连接与资源列表可读）。
- 测试：`packages/modules/plugin/tests/turn-off-each.test.ts` 逐个停用 catalog 插件验证其写入口/处理链失败、其他插件不受影响；边界测试检查 `packages/framework/src/plugins` 不 import `packages/modules/*`、模块只从包入口导入（复用现有 ESLint boundaries / dependency-cruiser）。

### 2.4 内置插件目录（v1）

| manifest name | kind | 归属模块 | 资源/说明 |
|---|---|---|---|
| `parser-router` | parser | `processing` | 现有 |
| `passage.index` | index | `passage` | 现有 |
| `passage.publish` | publisher | `passage` | 现有 |
| `document.tags` | capability | `document` | `resourceTypes: ["tag_group", "tag"]` |
| `retrieval.lexicon` | capability | `retrieval` | `resourceTypes: ["lexicon_entry"]` |
| `document.excel` | capability | `document` | `resourceTypes: ["excel_sheet"]` |
| `document.qa` | capability | `document` | `resourceTypes: ["qa_pair"]` |
| `semantic.graph` | capability | `semantic` | `resourceTypes: ["graph", "entity", "relation", "fact", "event"]` |
| `source.database` | source | `source` | `resourceTypes: ["db_connection"]`；来源同步与只读数据库能力共用 |

说明：file/web/api 等来源类型 v1 继续留在 `source` 模块内置支持，不强行拆插件；后续按来源逐个声明。标签、词表、Excel、QA、图谱已有表和服务，本方案只补 manifest、目录注册与启停校验，不做数据迁移。

---

## 3. 数据库能力改造（在现有 source 模块内完成）

### 3.1 现状与目标

现有 `database` source 已具备：

- postgres/mysql DSN 由 `SOURCE_*` 引用解析；连接池按 DSN 复用；
- 配置固定 schema + 表清单（name / primary_key / columns / where 白名单）；`configSecretError` 拒绝明文密钥；
- 只读浏览表结构和单页行（≤200 行）；`/v3/sources/db/test` 试连校验。

缺口（对 Duolo 数据库模式的合理吸收）：

1. 数据库连接不是 Namespace 级可复用资源，每个 source 各存一份 config，无法在多个来源/查询间共享与单独授权；
2. 只有白名单单表浏览，没有受控只读 SQL 查询；
3. 缺查询审计与结果截断字节上限；
4. 没有插件启停门控。

**不新建 `packages/modules/database`**：所有能力由现有 `packages/modules/source` 负责，连接执行复用 `packages/integrations/src/source-connectors/database.ts`。

### 3.2 数据模型

新增 `database_connections` 表（与 `namespace_plugins` 同一迁移序号或紧随其后，实施时按最新号）：

```sql
CREATE TABLE database_connections (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  name varchar(128) NOT NULL,
  driver varchar(16) NOT NULL,
  dsn_ref varchar(64) NOT NULL,
  schema_name varchar(128) NOT NULL DEFAULT '',
  allowed_tables jsonb NOT NULL DEFAULT '[]'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_database_connections_driver CHECK (driver IN ('postgres', 'mysql')),
  CONSTRAINT ck_database_connections_status CHECK (status IN ('active', 'disabled', 'deleted'))
);
CREATE UNIQUE INDEX uk_database_connections_public_id ON database_connections(public_id);
CREATE UNIQUE INDEX uk_database_connections_namespace_name
  ON database_connections(namespace_id, lower(name)) WHERE status <> 'deleted';
CREATE INDEX idx_database_connections_namespace_status
  ON database_connections(namespace_id, status);
```

不存 DSN/密码；`dsn_ref` 仅允许 `SOURCE_*`。`allowed_tables` 为只读浏览/查询表（含待查询列/主键可选），空数组时拒绝浏览/查询并提示显式配置。

### 3.3 代码落点

- `packages/modules/source/src/domain/connection.ts`：`DatabaseConnection` 实体、`allowed_tables` 校验、查询限额常量（max 128KiB SQL、参数 ≤256、超时 15s、返回 ≤200 行/512KiB、`truncated`）。
- `packages/modules/source/src/application/connection-service.ts`：列表/创建/修改/软删/test/tables/rows/query。创建/修改前 `configSecretError` 校验并用 connector 试连；表必须在白名单。
- `source/src/application/ports.ts` 增加 `DatabaseConnectionRepository`；`source/src/infrastructure/postgres-connection.repository.ts` 实现（`org_id` + `namespace_id` + `status` 条件查询，权限过滤下推 SQL，不先取后滤）。
- `packages/integrations/src/source-connectors/database.ts` 抽出/扩展 `DatabaseConnector`：
  - 保留现有 `list`/`fetch`/`listTables`/`readRows` 与 source 配置解析；
  - 新增 `testConnection({ dsnRef, schema }): Promise<void>` 与 `queryReadonly({ dsnRef, driver, schema, sql, params, timeoutMs, maxRows, maxBytes })`；
  - PG 用 `BEGIN READ ONLY` + `statement_timeout`；MySQL 用 `START TRANSACTION READ ONLY` + 查询超时；单条语句、拒绝多语句/DDL/DML 前缀，并在文档说明这不是数据库权限边界，生产连接必须用只读账号；
  - 查询结果限制行数与字节数，超限截断并返回 `truncated: true`；失败只抛用户可读错误，不泄露 DSN/堆栈；不记录 SQL 原文与结果数据。
- `packages/modules/source/src/application/source-service.ts`：database source 配置新增可选 `connection_id`（public_id）指向同 Namespace 的连接；存在时从 connection 读取 `dsn_ref`/`schema`/表配置，取消内联重复配置的优先级按“显式 connection_id 为准”；旧内联 config 保持兼容，不迁移旧数据。连接停用/删除后同步任务返回 `db_connection_unavailable`。
- 路由：
  - 新增 `source/src/interfaces/database.routes.ts`：
    - `GET /v3/namespaces/:ns/database/connections`
    - `POST /v3/namespaces/:ns/database/connections`
    - `PATCH /v3/namespaces/:ns/database/connections/:id`
    - `DELETE /v3/namespaces/:ns/database/connections/:id`
    - `POST /v3/namespaces/:ns/database/connections/:id/test`
    - `GET /v3/namespaces/:ns/database/connections/:id/tables`
    - `GET /v3/namespaces/:ns/database/connections/:id/tables/:table/rows?offset=&limit=`
    - `POST /v3/namespaces/:ns/database/connections/:id/query`
  - 认证/权限复用 `TenancyAuthenticator` + `Authorizer`；写/测试 `action=write`，列表/浏览/查询 `action=read`，`resourceType` 沿用 Namespace 体系；`requirePluginEnabled("source.database")` 于写接口，只读接口停用后仍可读。
  - 旧 `/v3/sources/:id/db/*` 与 `/v3/sources/db/test` 保留兼容，内部可复用同一 service；前端 legacy `frontend/web/src/api/v3/domains/db.ts` 暂不改，新增 `frontend/web/src/api/v3/domains/connections.ts` 供新页面使用。
- 审计事件：`contracts/src/events/registry.ts` 增加 `db.query.executed`：`connection_id`、`actor_id`、`row_count`、`elapsed_ms`、`sql_sha256`、`truncated`；不落 SQL 原文、结果数据或 DSN。服务层用 outbox 写。
- 契约：`packages/contracts/src/api/database-connections.ts` 定义 DTO、query 请求/响应、错误码；导出到 `api/index.ts`。
- 模块装配：`createSourceModule` 依赖增加 `pluginGate`（可选，缺省视为启用）并注册新路由与 repository；`backend/corekg/src/modules.ts` 注入 `plugin` 服务；worker 的 `createSourceSyncService` 不依赖 HTTP gate，但同步解析 `connection_id` 时通过 repository 查询连接并检查连接状态。

### 3.4 前端最小落点

- Namespace 详情页「能力与插件」页签：`GET /v3/namespaces/:id/plugins` 渲染插件卡片与启停开关；v1 内置插件数量少，配置表单手写（或复用现有页面入口），不做通用 JSON Schema 表单引擎。
- 数据库页：连接列表、新建/编辑、测试连接、表清单、行预览、只读 SQL 查询结果与截断提示；不展示 `dsn_ref` 解析值。
- 停用 `source.database` 后隐藏新建/编辑/查询入口，只读列表保留；停用其他能力插件后隐藏对应写入口并提示“插件已停用”。
- 更新前端测试覆盖开关请求、停用处只读、查询结果/截断展示。

---

## 4. 实施顺序与验收

| 顺序 | 内容 | 产出 | 验收 |
|---|---|---|---|
| 0 | 文档/契约先行 | 更新 `V3_0_模块索引.md` 模块清单（只新增 `plugin`，不新增 `database`）、`V3_0_命名空间与插件架构.md` 字段差异；`contracts` 插件与数据库 DTO/事件 | 相关 contracts 测试通过 |
| 1 | framework 插件目录与校验 | `catalog.ts`、`types.ts` 扩展、`secret-ref.ts` 上移；API/Worker 拆 catalog/registry | 现有 pipeline/profile 测试通过 |
| 2 | `plugin` 模块 + `namespace_plugins` 迁移 | 启停/配置 API、默认启用合并、事件、权限 | 双 Namespace 隔离、非法配置/越权、缺省启用测试通过 |
| 3 | pipeline/能力插件 gate | 保存/启动/执行三处检查、逐个停用测试、边界测试 | 现有 pipeline/标签/词表/图谱等测试默认启用下全过；逐个停用测试通过 |
| 4 | `source` 数据库连接资源 + 只读查询 | `database_connections` 迁移、connection service/routes、connector 扩展、审计事件 | 只读/白名单/限额/权限/密钥/截断/审计测试通过；旧 `/v3/sources/:id/db/*` 回归通过 |
| 5 | 来源复用连接 + 前端入口 | database source 可选 `connection_id`；Namespace 插件/数据库 UI | 旧来源兼容、连接停用报错、前端测试通过 |
| 6 | 全量检查与文档回写 | 实际实现差异、只读边界说明、迁移清单 | `pnpm lint && pnpm typecheck && pnpm test && pnpm build` |

**全局约束（每个任务都适用）**

- 严格 TypeScript，禁用 `any`；跨模块只从包名 `src/index.ts` 导入。
- 迁移 forward-only、不改历史脚本；新表带 `org_id`、`namespace_id`（或可推导父外键）、`public_id`、`(namespace_id, status)` 索引；不手改生成的 Kysely 类型，走仓库生成流程。
- 对外只暴露 `public_id`；域服务不接受 `public_id`。
- 任何返回知识/计数/聚合/检索/插件/数据库资源的接口都必须在 SQL/权限层下推 Namespace 与权限过滤，禁止先取后滤。
- 配置中只允许 `SOURCE_*` 密钥引用；日志/响应/事件不得出现解析后的密钥值、SQL 原文或查询结果原文。
- 不改 `V2/`；不引入新基础设施；新增包先更新 `docs/design/V3_0_模块索引.md`。

## 5. 依赖与风险

- 依赖 M1 的 `namespaces` 表与 `namespace_id` 已可用；当前 `v3.2_0003__expand_namespace.sql` 已存在。实施前确认 M1 是否已合入 Contract 脚本，按 migration-spec 取下一个未用序号，不复用旧号。
- 保留旧数据库来源配置与 `/v3/sources/:id/db/*` 兼容窗口；新连接资源落地后不要删除旧路由，直到前端 legacy 页迁移完成。
- 只读 SQL 不是数据库权限边界（只读事务内可能仍有副作用函数、共享凭据可能被其他进程复用）；文档、UI 提示与上线说明必须要求生产连接使用只读数据库账号。
- `plugin` 启停检查在热路径；`(namespace_id, plugin_key)` 有唯一索引，v1 直接查库即可，若后续成为瓶颈再加短 TTL 缓存，写路径以库为准。
- 当前 manifest 单值 `kind` 与目标文档 `kinds[]`/`key` 有差异；本方案选择保留现有字段以避免 profile/registry 大改，需同步更新目标文档或在后续版本统一。若确认要改成 `kinds[]`/`key`，需单独迁移 `processing_profiles` 插件标识与前端/事件字段。
- 外部插件、沙箱、Agent 工具、MCP 数据库访问不在本期；将来引入时必须重新评估审批、隔离与密钥模型，不能外推当前内置信任模型。

## 6. 需确认的决策（可改后再执行）

1. 插件 manifest 是否接受本方案保留 `name` + 单值 `kind`（最小改动），还是按目标文档改为 `key` + `kinds[]`（需额外迁移面）？建议保留现有字段并在目标文档登记差异。
2. 数据库连接权限 v1 只做 Namespace 级 read/write，还是同时接 `resource_acl` 做连接级授权？建议先 Namespace 级，有明确需求再接。
3. 数据库来源是否本期就支持 `connection_id` 复用连接？建议同阶段做最小复用，避免长期两套配置并存。
4. `namespace.plugin.*` 事件是否必须进 outbox？建议进 outbox，与现有事件体系一致；若只需审计日志可降级但需产品确认。
