# Namespace 插件体系与数据库能力实施方案（按 CoreKG 现状改造）

> **2026-12-25 取代注**：pipeline 已成为唯一入库链路（`PIPELINE_ENABLED` 与旧 `document.parsed → passage-index` 链路删除）；处理链相关插件门控（`processing.workflow`、阶段插件、`parser.*`、`chunker.*`）与空壳 manifest（`processing.workflow`、`transform.multimodal/asr`、`chunker.*`）已删除，Workflows 入口常驻。本文涉及上述内容的描述为历史快照，不代表现行行为；能力/来源插件门控不变。现行设计：`docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`。

> 状态：已实施（2026-12-16，Task 1–14 落地于分支 `feat/namespace-plugin-database`；四项决策于 2026-12-16 确认，对应 M1 计划中的 M2/M3）。实际实现差异见 §7。
> 依据：`docs/design/V3_0_命名空间与插件架构.md`、`docs/design/V3_0_产品与交互方案.md`、`docs/design/V3_0_模块索引.md`、`docs/decisions/2026-12-04-v3-baseline.md` §13、`docs/contributing/migration-spec.md`，以及当前代码（M1 已落地）。
> 前置：`docs/plans/2026-12-15-namespace-m1.md` 的 Namespace 底座与 `v3.2_0004__contract_namespace.sql` 已实现；本方案不再处理旧 Workspace/Space 迁移。

**目标：** 把 Namespace 定为所有资源的唯一归属与权限/配置边界；核心只保留平台内核与 Namespace 容器，其余来源、处理阶段、能力资源、工作流入口统一以插件清单声明，按 Namespace 安装/启用/配置，资源表物理独立。

**架构一句话：** Namespace 是核心容器；一切可启停的业务资源和能力通过 `PluginManifest` 声明、由 `namespace_plugins` 挂载进 Namespace；不引入独立插件进程/市场，不推翻现有 Singer 模块。

**技术栈：** TypeScript、Fastify、Kysely、PostgreSQL、Zod、React、Vite、Vitest、pnpm/turbo。

---

## 1. 当前项目事实（已重新核对）

M1 已落地，不能再按旧假设写：

- 数据库已删除 `knowledge_spaces`、`knowledge_workspaces`、`space_grants` 及所有 `space_id` 列；`namespaces`、`namespace_grants` 已存在，业务表已有 `namespace_id` 并在 `v3.2_0004__contract_namespace.sql` 补了非空、外键和 `(namespace_id, ...)` 索引。**最新迁移是 `v3.2_0004`。**
- 租户与权限已切 Namespace：`/v3/namespaces` CRUD/ACL 在 `tenancy`；`Authorizer` 只收 `namespaceId`，现有代码用 `resourceType: "space"` + `resourceId: namespaceId` 做 Namespace 级校验；涉及命名空间的接口都要求显式 `namespace_id` / `namespace_ids`。
- 标签、词表、来源、文档、处理链、图谱等模块与 contracts 已切到 `namespace_id`；前端已有 `/namespaces`、`/namespaces/:id/*` 布局（概览/来源/文档/工作流/能力/设置）和 `v3/namespace/store.ts`；`NamespaceCapabilitiesPage` 当前只是静态链接到标签/词表设置页，`NamespaceWorkflowsPage` 还是空状态。
- 插件脚手架仍是旧形态：`packages/framework/src/plugins/types.ts` 只有 `name/version/kind/configSchema/inputs/outputs/supports`，`kind` 单值且无 `capability`；`PluginRegistry` 把 manifest 和 handler 混在一起；API 进程注册空 handler，Worker 注册真实 handler；尚无 `namespace_plugins` 表和插件模块。
- `source` 已支持六种来源 connector：file、manual、web、api、business_record、database（`packages/integrations/src/source-connectors/`）；数据库已有 `SOURCE_*` 密钥引用、postgres/mysql 连接池复用、表白名单、分页浏览和 `/v3/sources/:id/db/*`、`/v3/sources/db/test`。
- 已有事件 registry 和 outbox；`AppError(code, status, message)` 的 code 是任意字符串，可继续用 `plugin_disabled`、`source_conflict` 等领域错误码，不改 `contracts/errors.ts` 的公开 `ErrorCode`。

因此“所有资源以插件形式装进 Namespace”在 CoreKG 里应落为：

| 层 | 内容 | 是否插件 |
|---|---|---|
| 平台内核（跨 Namespace 共享基础设施） | tenancy 认证、permission、framework 的 job/event/outbox/DI、model-gateway、evidence 主数据、retrieval/context/chat 执行引擎、audit | 否，稳定内核 |
| Namespace 内核（每个 Namespace 必有） | `namespaces` 记录与生命周期、成员/角色/ACL、插件目录与 `namespace_plugins` 安装状态、统一内容对象（source/document/version/IR/passage/evidence） | 否，容器本身 |
| Namespace 插件（可安装、可停用、可配置） | 来源插件、处理阶段插件、处理工作流入口、标签/词表/表格/QA/图谱/数据库能力 | 是，全部走 manifest + `namespace_plugins` |
| 组织级 | 插件目录（v1 为代码内置目录）、成员、模型服务、登录配置、审计用量 | 组织管理，不归属 Namespace |

Duolo 机制的取舍保持上次结论：借“清单单一事实、注册表、Namespace 启停、停用只读、逐个停用/边界测试、数据库只读边界与限额审计”；不做第三方加载/进程隔离/沙箱/同意框/系统钥匙串/Agent 工具令牌/MCP 写库/插件 iframe。

---

## 2. 核心原则

1. **Namespace 是唯一资源归属**：所有可安装资源表必须带 `org_id` + `namespace_id`，所有查询/写操作按 `namespace_id` 下推过滤；跨 Namespace 只通过 `namespace_grants` 或显式授权。
2. **插件只挂载进 Namespace，不拥有独立租户模型**：插件没有自己的 ACL、任务队列、事件总线、连接池或租户边界；一律使用现有 authorizer、jobs、outbox、模型网关。
3. **平台内核不插件化**：权限、任务、事件、检索执行、证据主数据始终可用；插件只提供资源和入口，避免“停用权限插件导致越权/不可用”。
4. **清单是唯一事实**：插件能做什么、支持哪些来源/内容类型、声明哪些资源类型与入口、配置 schema、是否默认启用，全部在 manifest 校验。
5. **按 Namespace 安装/启停**：组织只维护插件目录；Namespace 通过 `namespace_plugins` 启用、停用、配置。缺省值由 `defaultEnabled` 决定，历史 Namespace 不需要批量补行。
6. **停用不等于删数据**：停止后入口隐藏、写操作和新任务返回明确 `plugin_disabled`，已有数据可读；依赖它的处理工作流不可保存/运行，不静默降级为空结果。
7. **插件资源物理独立**：标签、词表、表格、QA、图谱、数据库连接各自建表/保留原表，不塞通用 JSON 大表；只新增 `namespace_plugins` 与 `database_connections`。
8. **v1 只支持内置插件**，但契约按可扩展写；不预留未使用的动态加载代码。

---

## 3. 插件契约与内核机制

### 3.1 统一 PluginManifest（对齐目标文档 §4.3）

把现有 `PluginManifest` 从单值 `kind` 调整为 `key + kinds[]`；目前只有 3 个 manifest，改动面小，避免之后再迁移：

```ts
export type PluginKind =
  | "source" | "parser" | "transform" | "index" | "publisher" | "capability";

export interface PluginManifest {
  key: string;                        // 稳定键，如 parser-router / source.database
  version: string;                    // 与 key 组成 key@version
  kinds: PluginKind[];
  configSchema: ZodType;              // 必须 strict object
  inputs: string[];
  outputs: string[];
  supports?: Array<"text" | "excel">; // workflow 类插件必填
  resourceTypes?: string[];           // capability/source 插件声明的资源类型
  ui?: { entry?: string; settingsPage?: string }; // Namespace 导航/设置入口标识
  secretRefs?: string[];
  defaultEnabled?: boolean;           // 缺省 true
}
```

- `packages/framework/src/plugins/types.ts` 更新类型；`registry.ts` 的 map key 改用 `${manifest.key}@${manifest.version}`；`StepRequest` 保留现有 `plugin/pluginVersion` 字段值（key 作为值），不改 `pipeline_steps` 表。
- 新增 `packages/framework/src/plugins/validate.ts`：校验 key/version 非空、`kinds` 非空且合法、workflow kind 声明 `supports`、`capability` 声明 `resourceTypes`、`kinds` 含 `source`/`capability` 时声明对应资源、`configSchema` 可解析、`ui.entry` 只允许已知入口标识；`defaultEnabled` 缺省 true。
- 新增 `packages/framework/src/plugins/catalog.ts`：`PluginCatalog { get(keyAtVersion); list(); }`；`InMemoryPluginCatalog` 注册重复 key@version 启动报错。
- 保持 `PluginRegistry`（handler）与 `PluginCatalog`（清单）分离：
  - API 进程只创建 catalog，不再注册空 handler；
  - Worker 用同一份内置 manifest 列表构造 registry（`createPluginRegistry` 仍持有真实 handler）。
- 修改现有三个 manifest（`parser-router`、`passage.index`、`passage.publish`）为 `key` + `kinds: ["parser"|"index"|"publisher"]` + `defaultEnabled: true`；同步改 `packages/modules/pipeline/src/domain/profile.ts` 的 stage 校验为 `manifest.kinds.includes(stage.kind)`，以及 `dispatcher.ts`、相关测试与事件样例（事件里的 plugin 字段值不变）。
- 密钥引用校验上移：把 `packages/modules/source/src/domain/source.ts` 的 `SOURCE_REF_PATTERN`、`isAllowedSourceRef`、`configSecretError` 移到 `packages/framework/src/config/secret-ref.ts`，`source` 原导出保留转发，不复制实现。

### 3.2 Namespace 插件安装/启停

新增迁移（当前最新 `v3.2_0004`，取下一个未用序号，例如 `v3.3_0001__create_namespace_plugins.sql`）：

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

- `plugin_key` 存 manifest `key`，`plugin_version` 存 manifest `version`。
- 解析生效状态 = catalog 内置清单 + Namespace 行合并；无行按 `defaultEnabled`。首次启停/配置写入行。
- 配置保存前用 `manifest.configSchema` 校验 + `configSecretError` 校验；计算 `config_hash`；敏感引用名可不回显解析值。
- 权限：复用 `authorizer.require({ resourceType: "space", resourceId: namespaceId, namespaceId, action })`；列表/详情 `read`，启停/配置 `write`。不新增资源类型名，保持与 M1 代码一致。
- 事件写入 `packages/contracts/src/events/registry.ts`：`namespace.plugin.enabled`、`namespace.plugin.disabled`、`namespace.plugin.configured`（looseObject，字段 `namespace_id`、`plugin_key`、`plugin_version`、可选 `config_hash`），由服务层通过 `PostgresOutboxWriter` 写。
- 错误用现有 `AppError`：未注册 `404 not_found`，配置非法 `400 invalid_argument`，停用依赖 `409 plugin_disabled`。

新增模块 `packages/modules/plugin`（先更新 `docs/design/V3_0_模块索引.md` 包清单）：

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

契约 `packages/contracts/src/api/plugins.ts`：

- `NamespacePluginResponse { key, name, version, kinds, enabled, default_enabled, config, resource_types, ui }`；
- `GET /v3/namespaces/:namespaceId/plugins`：catalog 与当前 Namespace 合并结果；
- `PUT /v3/namespaces/:namespaceId/plugins/:key`：body `{ enabled?: boolean, config?: unknown }`，返回更新后状态。

### 3.3 运行期门控

- 新增公开 Port（放 `packages/framework/src/plugins/gate.ts` 或 `plugin` 模块接口）：
  ```ts
  export interface NamespacePluginGate {
    isEnabled(namespaceId: number, pluginKey: string): Promise<boolean>;
    isAnyEnabled(namespaceId: number, pluginKeys: readonly string[]): Promise<boolean>;
    requireEnabled(namespaceId: number, pluginKey: string): Promise<void>; // 抛 409 plugin_disabled
  }
  ```
- 所有插件模块通过 DI 注入该 Port，不直接查 `namespace_plugins` 表。
- 写路径在 application 层校验（路由层可辅助）；读路径停用后保留可读。处理链在保存 profile、启动 run、执行 step 三处校验（见 4.2）。
- 测试：
  - `packages/modules/plugin/tests/turn-off-each.test.ts`：遍历 catalog 每个插件，停用后对应写入口/任务失败、其他插件与只读不受影响；
  - 边界测试：`packages/framework/src/plugins` 不 import `packages/modules/*`；模块只从包入口导入；禁止插件自建连接池/事件通道/ACL（复用现有 ESLint boundaries / dependency-cruiser，缺则补脚本）。

### 3.4 内置插件目录（v1 全量挂载清单）

| key | kinds | 归属模块 | resourceTypes / 入口 | defaultEnabled |
|---|---|---|---|---|
| `source.file` | source | `source` | 上传文件 | true |
| `source.manual` | source | `source` | 人工录入 | true |
| `source.web` | source | `source` | 网页抓取 | true |
| `source.api` | source | `source` | API 接入 | true |
| `source.business_record` | source | `source` | 业务记录 | true |
| `source.database` | source, capability | `source` | `db_connection`；`ui.entry: database` | true |
| `parser-router` | parser | `processing` | 现有 | true |
| `passage.index` | index | `passage` | 现有 | true |
| `passage.publish` | publisher | `passage` | 现有 | true |
| `processing.workflow` | capability | `pipeline` | `processing_profile`；`ui.entry: workflows` | true |
| `document.tags` | capability | `document` | `tag_group`, `tag`；`ui.entry: tags` | true |
| `retrieval.lexicon` | capability | `retrieval` | `lexicon_entry`；`ui.entry: lexicon` | true |
| `document.excel` | capability | `document` | `excel_sheet`；`ui.entry: excel` | true |
| `document.qa` | capability | `document` | `qa_pair`；`ui.entry: qa` | true |
| `semantic.graph` | capability | `semantic`（+ extraction/curation） | `graph`, `entity`, `relation`, `fact`, `event`, `ontology`, `candidate`, `review`；`ui.entry: graph` | true |

说明：
- 平台内核（permission/evidence/audit/model-gateway/retrieval 执行/chat 执行）不列入插件目录；它们始终存在，但只消费已启用插件提供的资源（如只使用启用的词表、标签、图谱）。
- 标签、词表等已有表和数据已经在 Namespace 下，无需数据迁移；`defaultEnabled: true` 保证升级后默认行为不变。
- 6 个来源插件在 `source` 模块内按 `source_type` 声明，共用现有 connector；不为每个来源拆包。`source.database` 同时声明 `db_connection` 能力资源。

---

## 4. 具体业务实现

### 4.1 阶段 1：插件内核（Task 1–3）

**Task 1：文档与契约**
- 更新 `docs/design/V3_0_模块索引.md`：包清单新增 `plugin`（不新增 `database`）；说明插件目录/安装表职责。
- 更新 `docs/design/V3_0_命名空间与插件架构.md`：记录实施采用的 manifest 字段（`key/kinds/ui.entry/defaultEnabled`）及 M1 已完成状态。
- 新增 `packages/contracts/src/api/plugins.ts` 并从 `api/index.ts` 导出；事件 registry 加 `namespace.plugin.*`。
- 测试：`packages/contracts/tests/plugins.test.ts`。

**Task 2：framework 插件 catalog/registry 分离**
- 修改 `packages/framework/src/plugins/{types,registry,host}.ts`；新增 `validate.ts`、`catalog.ts`、`config/secret-ref.ts`。
- 新增内置目录源文件（如 `packages/framework/src/plugins/builtin.ts` 不能依赖模块 → 实际放 `backend/corekg/src/plugin-catalog.ts` 导出清单由 API/Worker 共用，或由各模块 `src/plugins/*.ts` 导出后在各组合根汇总）。API 只建 catalog；Worker 构造 registry。
- 改造三个现有 manifest、`pipeline/domain/profile.ts`、`dispatcher.ts` 与测试。
- 验收：现有 pipeline/profile/contracts 测试通过。

**Task 3：`plugin` 模块 + `namespace_plugins`**
- 新增迁移脚本；新增 `packages/modules/plugin` 上述文件；更新 `backend/corekg/src/modules.ts`、`backend/insgraph/src/modules.ts` 装配 `plugin` 模块并注入各业务模块。
- 测试：两个 Namespace 启停/配置互不影响；配置非法/明文密钥 400；停用后列表仍返回 enabled=false；缺省启用规则；越权读写 403；事件写 outbox。
- 验收：`GET/PUT /v3/namespaces/:id/plugins` 可用。

### 4.2 阶段 2：所有现有能力以插件挂载（Task 4–5）

**Task 4：处理链与工作流插件化**
- `processing.workflow` manifest 声明 `processing_profile` 与 `ui.entry: workflows`；`pipeline` profile 保存/版本、run 启动接口需 `processing.workflow` 启用；`pipeline` 编排入口增加 `NamespacePluginGate` 依赖。
- `ProfileService`：每阶段检查 manifest 已注册且已在该 Namespace 启用；否则 `invalid_argument`/`profile_invalid: plugin_disabled:<key>`。
- `PipelineOrchestrator.start` 与 `dispatcher` 再检查；停用时 step 标失败且 `retryable: false`，不重试、不静默跳过。`backend/corekg/src/modules.ts` 与 `backend/workers/ts/src/handlers.ts` 注入门控（worker 直接查 plugin repository 或通过注入服务）。
- 测试：保存引用未启用插件的 profile → 400；保存后停用插件 → 启动失败或 step 失败且不可重试；重新启用恢复；`processing.workflow` 停用后 profile 不可写、run 不可启动。

**Task 5：来源与能力资源插件化**
- 来源：`source` 模块为 6 个 `source_type` 导出 manifest；创建/更新/触发同步前校验对应来源插件启用（停用后既有来源列表/详情可读，触发同步返回 `plugin_disabled`）；`backend/workers/ts` 同步任务执行前检查，停用明确报错。
- 标签/词表/表格/QA/图谱：在各模块 `src/plugins/*.ts` 导出 manifest 并经 `src/index.ts` 导出；在各模块写路由/服务入口前置 `NamespacePluginGate`：
  - `document/src/interfaces/tag.routes.ts`、`excel.routes.ts`、`qa-pair.routes.ts`；
  - `retrieval/src/interfaces/retrieval.routes.ts` 的词表接口；
  - `semantic`（含 extraction/curation）图谱/实体/事实/审核写接口。
  - 停用后：写/导入/审核接口 409 `plugin_disabled`，读/列表保持可用。
- 前端：`NamespaceCapabilitiesPage` 改为读取 `/v3/namespaces/:id/plugins`，按启用插件和 `ui.entry` 渲染能力卡片/入口；停用隐藏写入口；`NamespaceLayout` 导航中的「工作流」等入口由启用插件决定；把当前 `SettingsSidebar` 里标签/词表入口只保留在 Namespace 能力页内，组织设置不再展示（旧路由过渡保留）。
- 测试：`turn-off-each`；现有标签/词表/Excel/QA/归档/图谱测试在默认启用下全部通过；前端 `namespace-ui.test.tsx` 覆盖插件开关、停用隐藏入口与只读保留。

### 4.3 阶段 3：数据库能力（`source.database`）

当前已有 `source` 数据库连接、`/v3/sources/:id/db/*` 浏览、`/v3/sources/db/test`、`SOURCE_*` 引用、pg/mysql 池复用。增量：

1. **连接资源表**（迁移例如 `v3.3_0002__create_database_connections.sql`）：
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
   不存 DSN/密码，`dsn_ref` 仅允许 `SOURCE_*`。
2. **仍放在 `source` 模块内**，不新建 `database` 包：
   - `domain/connection.ts`、`application/connection-service.ts`、`infrastructure/postgres-connection.repository.ts`；
   - `application/ports.ts` 增 `DatabaseConnectionRepository`；
   - `integrations/src/source-connectors/database.ts` 扩展现有 connector 增加 `testConnection` 与 `queryReadonly`（PG `BEGIN READ ONLY` + `statement_timeout`；MySQL `START TRANSACTION READ ONLY`；拒绝多语句/DDL/DML；≤128KiB SQL、参数 ≤256、超时 15s、返回 ≤200 行/512KiB、截断标记 `truncated`）；不另建连接池/驱动。
   - `source-service` 的 database 配置新增可选 `connection_id`（public_id）引用同 Namespace 连接，旧内联 `dsn_ref/schema/tables` 保持兼容，不迁移旧来源；连接不可用时报 `db_connection_unavailable`。
3. **路由**（`source/src/interfaces/database.routes.ts`）：
   - `GET/POST /v3/namespaces/:ns/database/connections`，`PATCH/DELETE .../:id`，`POST .../:id/test`，`GET .../:id/tables`，`GET .../:id/tables/:table/rows`，`POST .../:id/query`；
   - 权限沿用 `Authenticator` + `Authorizer`（`resourceType: "space"`, `resourceId: namespaceId`, `namespaceId`）；写/测试要求 `write`，浏览/查询 `read`；写接口校验 `source.database` 启用，只读接口停用后仍可读。
   - 旧 `/v3/sources/:id/db/*` 与 `/v3/sources/db/test` 保留兼容。
4. **契约与审计**：`contracts/src/api/database-connections.ts`；新增事件 `db.query.executed`（`connection_id`、`actor_id`、`row_count`、`elapsed_ms`、`sql_sha256`、`truncated`），不写 SQL 原文/结果/DSN；日志同样不打印。
5. **前端**：`NamespaceCapabilitiesPage` 中数据库入口管理连接/表清单/行预览/只读查询与截断提示；不展示 `dsn_ref` 解析值；`frontend/web/src/api/v3/domains/db.ts` 旧映射保留兼容。
6. **测试**：跨 Namespace 访问被拒；非法 `dsn_ref`/明文密钥被拒；白名单外表 400；多语句/写语句被拒；行/字节截断；审计事件只含哈希；插件停用写 409、读 200；旧 `/v3/sources/:id/db/*` 回归通过；真实数据库集成用例缺环境时按 `docs/contributing/integration-tests.md` skip。

### 4.4 阶段 4：前端收口与文档回写

- Namespace「能力与插件」统一展示所有插件（来源、工作流、标签、词表、表格、QA、图谱、数据库）及启停；`ui.entry` 映射现有页面；不实现通用 JSON Schema 表单引擎，v1 手写配置表单。
- 移除用户全局设置里的标签/词表/旧能力入口；旧页面可路由到 Namespace 上下文过渡；移除旧 `/settings/tag*` 等全局入口在 M3 完成。
- 更新 `docs/design/V3_0_命名空间与插件架构.md` 实施状态、模块索引和事件/接口文档，记录实际实现差异与“只读 SQL 不是数据库权限边界”的提示。

---

## 5. 实施顺序与验收

| 顺序 | 内容 | 产出 | 验收 |
|---|---|---|---|
| 0 | 文档/契约 | 插件 manifest 契约、`namespace.plugin.*` 事件、数据库 DTO/事件 | contracts 测试通过 |
| 1 | framework catalog/registry 分离 + manifest 迁移 | `key/kinds`、catalog、API/Worker 拆分、三个现有 manifest | 现有 pipeline/profile 测试通过 |
| 2 | `plugin` 模块 + `namespace_plugins` | Namespace 插件列表/启停/配置 API、门控 Port | 隔离/权限/缺省启用/事件测试通过 |
| 3 | 全部现有能力挂载 | 来源 6 插件、3 阶段插件、工作流插件、标签/词表/Excel/QA/图谱插件；pipeline 三处门控；前端能力页 | 现有能力测试默认启用全过；turn-off-each、边界测试通过 |
| 4 | 数据库能力插件 | `database_connections`、连接 CRUD/test/浏览/只读查询、连接复用、审计 | 只读/白名单/限额/权限/密钥/截断/审计/旧路由回归通过 |
| 5 | 前端收口 + 全量检查 | 所有入口归 Namespace 插件页，旧全局入口下线 | `pnpm lint && pnpm typecheck && pnpm test && pnpm build` |

**全局约束（每个任务都适用）**
- 严格 TypeScript，禁用 `any`；跨模块只从包名 `src/index.ts` 导入；不改 `V2/`。
- 迁移 forward-only、不改历史脚本；新表带 `org_id`、`namespace_id`、`public_id` 和 `(namespace_id, status)` 索引；不手改生成的 Kysely 类型。
- 对外只暴露 `public_id`；域服务不接受 `public_id`。
- 所有返回知识/计数/聚合/检索/插件/数据库资源的接口必须下推 `namespace_id` 与权限过滤，禁止先取后滤。
- 配置中只允许 `SOURCE_*` 密钥引用；日志/响应/事件不得出现解析后的密钥值、SQL 原文或查询结果原文。
- 插件只能经统一 Port 访问 DB/任务/事件/权限/模型网关，禁止直接写其他模块的表或自建基础设施。

## 6. 依赖、风险与待确认

- 依赖 M1 已落地的 `namespaces`/`namespace_id`（`v3.2_0004` 已执行）；新迁移取 `v3.3_0001` 起，实施时确认无并行迁移占用序号。
- 把 manifest 从 `name/kind` 迁到 `key/kinds` 会同步改三个 manifest、pipeline 校验、注册表 key 与部分测试；不改数据库 profile 字段值，风险可控，但需一次任务内改完避免半迁移。
- 插件门控在写路径与 workflow 热路径查库；`(namespace_id, plugin_key)` 有唯一索引，v1 不加跨进程缓存，避免停用后仍可写。
- 停用数据库插件后旧来源只读保留；同步/新查询需明确报错，不能静默产出空文档。
- 只读 SQL 不是数据库权限边界（只读事务内仍可能有副作用函数、共享凭据可被其他进程复用），产品提示与上线说明必须要求生产连接使用只读数据库账号。
- 平台内核（权限/任务/事件/检索执行/证据/模型网关）不插件化，这是刻意的边界；如后续要求连检索/问答也按插件启停，需另行设计降级与默认可用性，不能直接套用当前门控。

**已确认的决策（2026-12-16）**
1. 采用目标文档的 `key + kinds[]` manifest 字段，同步迁移三个现有 manifest 与 pipeline 校验。
2. 数据库连接权限 v1 只做 Namespace 级 read/write，暂不接 `resource_acl` 连接级授权。
3. 数据库来源本期支持可选 `connection_id` 复用连接，旧内联配置保留兼容。
4. `namespace.plugin.*` 事件写入 outbox，与现有事件体系一致。

## 7. 实施差异（2026-12-16 Task 1–14 落地后回写）

按代码与测试实况记录，与上文设计不一致处以本节为准；历史设计与迁移脚本不改。

**迁移与模块**

1. 迁移序号按原计划落地：`v3.3_0001__create_namespace_plugins.sql`、`v3.3_0002__create_database_connections.sql`。
2. 未建 `backend/corekg/src/plugin-catalog.ts`：15 个 manifest 由各模块 `src/plugins/*.ts` 导出并经 `src/index.ts` 暴露，组合根汇总（`backend/corekg` `pipelineCatalog` 14 个、`backend/workers/ts` 追加 `semantic.graph`、`backend/insgraph` 只挂 `semantic.graph`）。
3. `packages/modules/plugin` 仅依赖 contracts/framework/shared；`tests/turn-off-each.test.ts` 为矩阵断言增加对各业务包的 workspace devDependencies。

**契约与响应**

4. `NamespacePluginResponse.name` 即 manifest `key`（v1 无独立展示名）；v1 每 key 单版本——catalog 拒绝重复 key，`namespace_plugins` 以 `(namespace_id, plugin_key)` 唯一。
5. 门控以内部 `namespace_id` 为键：路由层先 authenticate + 解析/鉴权 org/namespace，再调 `gate.requireEnabled(namespaceId, key)`；`gate` 每次查 `namespace_plugins` 现行 enabled（无缓存）。
6. `service.update` 只传 `enabled` 时保留已存 `config` 与 `config_hash`；`PUT` 未知 key 404，配置非法或明文密钥 400，与 §3.2 一致。
7. 插件事件 key 为 `namespace.plugin.enabled / disabled / configured`（同事务 outbox，payload 见 §3.2 与设计文档），`db.query.executed` 仅在查询成功后写入；审计 append 失败则整个查询请求失败（fail-closed），重试会重新执行查询。

**数据库能力**

8. `database_connections.allowed_tables` 为表描述对象数组（`{name, primary_key?, columns[], where?}`，snake_case JSON），与旧内联 `sources.config.tables` 同形；`primary_key` 必须属于 `columns`，`where` 拒绝 `;`/`--`/`/*`/`*/`。
9. `source.database` 只读语义：浏览/列表/详情/受控只读查询（`POST .../query`）只需 Namespace `read`，**不受**插件启停门控；写路由（POST/PATCH/DELETE/test）要求 `write` 并受 `source.database` 门控，停用返回 409 `plugin_disabled:source.database`。
10. `PATCH /connections/:id` 携带 `driver` 直接 400（driver 不可变；contracts `.partial()` 允许字段出现，由路由层拒绝）。连接重名（大小写不敏感、非 deleted）409；删除为软删，名字可复用。
11. Repository `list(namespaceId)` 不带 org 参数，跨租户由路由层 `spaces.resolve` + `Authorizer.require` 先行拦截。
12. `DatabaseConnector` port 在 `source` 模块侧以结构化类型声明（ESLint boundaries 禁止 module→integrations import）；`listTables?/readRows?/queryReadonly?` 为可选方法，缺失时返回 400 `database_browsing_unavailable` / `database_query_unavailable`，`asDatabaseConnector` 只窄化 `testConnection`。
13. 只读 SQL 校验为词法级 fail-closed 扫描（`packages/integrations/src/source-connectors/database-query.ts`）：字符串字面量先置 opaque，逗号多表/括号表引用/子查询/MySQL 提示词/`straight_join` 都会走到白名单比较；无条件拒绝 `;`、`--`、`/*`、`*/`（含字面量内）、反斜杠、任何非占位符 `$`（dollar-quote）、`into/outfile/dumpfile`、`set_config`（会话配置会跨连接池残留，列入禁止词）；嵌套深度 >16 或未知 token 拒绝。已知假拒（`WITH RECURSIVE`、引号别名 `as "x"`、`FROM ONLY t`、MySQL `#` 注释等）列在文件头 `shortcut:` 注释；完整 SQL parser 为后续任务。“只读 SQL 不是数据库权限边界”的结论不变，生产账号必须只读。
14. MySQL 的 `testConnection/queryReadonly` 实连路径无可用服务器，相关用例按环境守卫 skip，未经真实验证。
15. `sources.config.connection_id` 指向连接 `public_id`，存在且可解析时优先于内联 `dsn_ref/schema/tables`；连接缺失/不可用报 `db_connection_unavailable`；旧内联来源不迁移。
16. 旧 `/v3/sources/:id/db/*` 浏览改为经 `effectiveConfig` 解析（支持 `connection_id` 来源），读路由不门控；`POST /v3/sources/db/test` 门控且 dead reference 返回 `{connection_status:"invalid", failure_reason:"db_connection_unavailable"}`（200），不泄漏 DSN。

**门控与挂载点补充**

17. `source.file` 门控覆盖所有文本类文档内容进入（含 web/database/manual 同步产生的摄取），`document.excel` 门控 Excel 摄取（含 `createDocumentIngest` 入口），key 复用为有意设计；停用后列表/详情/检索可读。
18. `POST /v3/graphs` 与 `POST /v3/recognitions` 已要求 `namespace_id` 并无条件门控 `semantic.graph`（接口变更，前端与集成流程已同步）；停用图谱插件只归档图谱（graph 置 archived），不归档 Namespace，归档图谱继续占用每 Namespace 单图约束。
19. 前端：`NamespaceCapabilitiesPage` 渲染 catalog 全部插件（非仅 capability kind），按 `ui.entry` 映射页面（含 `database → /namespaces/:id/database`）；`DatabaseConnectionsPage` 覆盖连接 CRUD/测试/表浏览/只读查询与截断提示。`NamespacePages` 集群沿用硬编码中文文案（i18n 例外已在任务记录中登记，属全局欠账）。

**验证方式**

20. 全量检查 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`；DB 守卫测试（含 `turn-off-each.test.ts`）缺 `TEST_DATABASE_URL` 时 skip，有环境时 15 个插件 key 逐一停用/隔离/恢复全过。
