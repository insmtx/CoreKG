# 统一存储层设计（治理 / 知识 / 查询 / 记忆 / 插件存储）

- 日期：2026-12-20
- 状态：待批准
- 范围：CoreKG 系列（CoreKG / InsGraph / Worker）的统一存储底座，后续可作为 Singer Framework 的稳定 Port 复用
- 依据：`docs/V3_SingerFramework规范.md`、`docs/V3_技术栈.md`、`docs/design/V3_0_模块索引.md`、`docs/design/V3_0_命名空间与插件架构.md`、`docs/decisions/2026-12-04-v3-baseline.md`、`docs/contributing/migration-spec.md`，以及 2026-12-20 需求确认问答

## 1. 已确认需求

| 维度 | 确认结论 |
| --- | --- |
| 服务对象 | 先服务 CoreKG 系列；框架层沉淀可复用 Port 与实现，不先对外做通用存储平台 |
| 交付形态 | 私有化单部署多组织；不使用多租户分片或独立租户库 |
| 目标规模 | 单部署 3 年内：原始文件约 1TB 内、文档 10 万级、记忆/事件 1000 万级以内 |
| 可用性/容灾 | 不在存储层设计主备切换、跨机房容灾；由部署侧决定备份 |
| 数据治理强度 | 企业内控级：权限隔离、溯源、敏感分级、审计、导出、删除传播、保留期；不要求 legal hold、数据驻留、防篡改存证 |
| 统一目录与血缘 | 需要跨来源统一资产目录和血缘 |
| 目录资产粒度 | 文档、外部表、插件集合、文件包、语料库、记忆空间等知识/数据资产进目录；单条记忆、语段、查询记录通过血缘回溯，不逐条登记 |
| 保留策略 | 平台默认 + 组织/Namespace 可按数据类型覆盖 |
| 数据查询 | 实时联邦查询：单源路由执行 + 多源结果汇总，不做跨源 JOIN |
| 查询源 | 内部知识/记忆、关系库、对象存储文件/湖、数仓/OLAP、SaaS/API、外部注册的可查询插件 |
| 查询结果 | 默认只保留执行记录；结果快照仅短期缓存；显式保存时才转为受治理资产 |
| 插件形态 | 官方内置插件 + 允许第三方插件；第三方插件以独立进程/服务接入 |
| 第三方插件存储 | 配置 + 文件 + 带索引的 JSON 记录集合；平台托管，不开放核心库连接、桶凭据或 Schema 迁移 |
| 记忆作用域 | 个人与 Namespace 共享两级；支持用户全局、用户×Agent、Agent 全局、Namespace 共享 |
| Agent 身份 | Agent 是独立一等资源，有稳定 ID、配置和授权 |
| 记忆写入 | 全部自动生效，无人工审核流；必须有去重、冲突检测、置信度、溯源、敏感级别、纠正/删除和审计 |
| 共享记忆 | Namespace 级共享，按 Namespace ACL 读写 |
| 记忆保留 | 分类保留 + 自动压缩；语义记忆长期保留，情景记忆衰减/合并/归档；用户可查看、纠正、删除 |
| 向量演进 | 多模型版本并存，后台可重建；原文/结构化记忆是权威数据，向量是带模型版本的派生投影 |
| 内容模态 | 文本与表格、图片、音视频、二进制附件与归档包全部支持 |

## 2. 目标、非目标与反目标

### 目标

1. 用一套作用域、权限、资产目录、血缘、保留与生命周期规则覆盖知识、外部查询、Agent 记忆和插件数据。
2. PostgreSQL 作为权威元数据与结构化数据存储，S3/MinIO 作为原始内容、媒体、文件和快照存储；所有派生索引可从权威数据重建。
3. 新增 `storage`、`catalog`、`memory`、`query` 模块边界和稳定 Port；业务模块不直接接触对象存储驱动或跨模块表。
4. 支持第三方独立进程插件通过作用域令牌使用平台托管存储与注册查询源。
5. v1 在中小规模下可直接落地，不提前引入数据湖、跨源 SQL 引擎、独立向量库或 ES。

### 非目标

- 不做跨源 JOIN / 统一 SQL 代数 / 虚拟视图语义层。
- 不做数据湖或把外部源数据默认复制进平台。
- 不做第三方插件自带 Schema、迁移或直接数据库访问。
- 不做法律合规级 legal hold、数据驻留、审计存证、租户级 KMS。
- 不做跨机房容灾或自动主备切换设计。
- 不把 `document.uploads` 现有公开上传契约推倒重写；它保留为既有用户附件能力，新存储模块另建通用对象表。

### 反目标

- 任意业务表塞进通用 JSON 大表，或让插件直接操作核心表。
- 把向量库或搜索索引当权威数据；删除/更新只改一个存储而不同步其他存储。
- 把记忆直接做成向量集合，或把记忆自动写入当成知识发布绕过治理。
- 通过调用方自觉做权限过滤；权限必须在存储查询入口统一下推。
- 在 API 或日志里返回原始 `storage_uri`、桶凭据、插件令牌或敏感记忆全文。

## 方案选择（Approaches）

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A. PG 权威 + S3 对象 + 独立领域模块 | 元数据/权限/目录/记忆/查询记录进 PostgreSQL，字节进 S3/MinIO；新增 `storage`、`catalog`、`memory`、`query`，派生索引都可由权威数据重建；第三方插件通过作用域令牌使用平台存储 API | 需要新建模块和一套 Port，但能复用现有 Singer 分层、Outbox、JobQueue、ACL 与迁移体系；中小规模无需新增基础设施 | **采用**。与前序确认的部署、规模、治理和插件边界一致 |
| B. 复用现有 `document.uploads` 并引入独立向量库、数据湖或联邦 SQL 引擎 | 文件沿用上传表，检索用 ES/向量库，查询接外部引擎做跨源 JOIN | 引入多套运维组件，跨源 JOIN 与湖仓复制远超当前规模；插件仍需直连或另建凭据体系 | 否决。v1 明确不做跨源 JOIN 和默认数据搬迁 |
| C. 每个插件/领域自带 Schema、数据库或向量集合 | 插件自行迁移，平台只记录连接串 | 破坏单一数据库与迁移规范；隔离、备份、权限下推和生命周期无法统一 | 否决。插件只能使用平台托管存储，Schema 由平台所有 |

补充取舍：

- 媒体派生（缩略图、转码、OCR、预览）在阶段 1 **只实现派生文件的登记、读取、权限与生命周期**，不内置 ffmpeg/OCR 处理链；后续 Worker 通过 Port 写入派生记录。见 §15 默认取舍。
- 外部查询源中，关系库与数仓/OLAP 复用现有数据库连接执行内核（含 ClickHouse 驱动）；对象文件查询读 `storage_files` 元数据；SaaS/API 与第三方能力优先通过通用 HTTP/插件适配器接入，凭据只存 `secret_ref`。

## 3. 架构总览

```text
┌──────────────────────────────────────────────────────────────┐
│ 应用/模块层                                                   │
│  document/evidence …    storage(新)   catalog(新)              │
│  memory(新)             query(新)     plugin(扩展)   chat(扩展) │
└───────────────▲──────────────────────────────────────────────┘
                │ 公开 Port / 事务内调用
┌───────────────┴──────────────────────────────────────────────┐
│ Framework                                                    │
│ DI / Transaction / RequestContext / Jobs / Outbox / Audit    │
│ StreamingObjectStoragePort（新） ObjectStoragePort（既有）      │
└───────────────▲──────────────────────────────────────────────┘
                │ 适配器实现
┌───────────────┴──────────────────────────────────────────────┐
│ Integrations：PostgreSQL / S3 / MinIO / 外部数据源连接器        │
└──────────────────────────────────────────────────────────────┘
```

- **权威层**：PostgreSQL 保存元数据、目录、血缘、权限、记忆、查询记录、保留策略；S3/MinIO 保存字节对象。两者一致性用「先写对象/元数据 + 补偿清理 + Outbox 派生投影」处理，不做分布式事务。
- **派生层**：全文索引、向量、JSON 集合 GIN 索引、目录检索投影全部可从权威表重建，记录模型/版本信息。
- **作用域**：`org_id` + `namespace_id`（组织级/个人级数据用 `0` 哨兵）+ 主体（用户、Agent、用户×Agent、Namespace）；所有查询入口必须带作用域与权限过滤。
- **字段约定**：内部 `bigint` 主键、`public_id varchar(16)`、`status`、`created_at`、`updated_at`、`created_by`；可变对象带版本/状态；删除先软删（tombstone）再异步清理。

## 4. 模块与包归属

| 包 | 变化 | 职责 |
| --- | --- | --- |
| `packages/framework` | 扩展 | `StreamingObjectStoragePort`、既有事务/任务/Outbox/审计/上下文；不放业务表 |
| `packages/integrations` | 扩展 | local/S3 对象存储实现流式、Range、分片；外部查询源适配器 |
| `packages/modules/storage`（新） | 新建 | `storage_files`、`media_derivatives`、插件文件与 JSON 集合、配额；作用域文件服务 |
| `packages/modules/catalog`（新） | 新建 | `catalog_assets`、`catalog_lineage_edges`、`retention_policies`；目录、血缘、保留策略查询与清理 |
| `packages/modules/memory`（新） | 新建 | 记忆记录/版本/向量投影、抓取、合并、召回、遗忘 |
| `packages/modules/query`（新） | 新建 | 查询源目录、单源路由执行、多源汇总、查询记录、结果保存 |
| `packages/modules/plugin` | 扩展 | 第三方插件服务注册、作用域令牌、插件运行时入口；不承载业务资源表 |
| `packages/modules/chat` | 扩展 | `agents` 一等资源与 `AgentDirectory` 公开 Port；对话完成后触发记忆抓取 |
| `packages/modules/permission` | 扩展 | `SensitivityGate`：敏感级别读取判定（`confidential` 需 Namespace `write`，`restricted` 需 `sys_admin` 或显式资源 allow）与 `file` 资源类型 ACL 查询 |
| `packages/modules/document` | 保持不变 | 现有 `uploads` 与文档存储继续工作；后续按需接入目录/血缘 |
| `packages/contracts` | 扩展 | `api/storage.ts`、`api/catalog.ts`、`api/memory.ts`、`api/query.ts`、`api/plugin-runtime.ts` 与事件 schema |

新增包必须先更新 `docs/design/V3_0_模块索引.md`、根 `AGENTS.md` 与本设计对应章节，再落地代码。

## 5. 数据平面

| 平面 | 权威/派生 | 内容 | v1 实现 |
| --- | --- | --- | --- |
| 元数据与业务 | 权威 | 组织/Namespace、文档、插件配置、目录资产、血缘、记忆、查询执行、保留策略 | PostgreSQL |
| 原始内容/文件 | 权威 | 原文、图片/音视频、附件、归档包、导出/快照、媒体派生文件 | S3/MinIO；元数据在 `storage_files`/`media_derivatives` |
| 检索投影 | 派生 | 全文、向量、JSON 集合 GIN 索引、图查询 | PG `tsvector` / `pgvector` / `jsonb_path_ops` / 递归 CTE；后续可替换适配器 |
| 事件与审计 | 只追加 | Outbox、审计日志、查询执行记录、记忆版本、血缘边 | PostgreSQL；审计与事件不存原文/敏感值 |
| 外部数据源 | 目录与元数据 | 连接目录、Schema 快照、授权、查询记录 | PostgreSQL 元数据 + 实时连接执行；不搬数据 |
| 记忆 | 领域层 | 记忆条目、版本、作用域、保留策略、向量投影 | PostgreSQL 权威 + 派生向量表 |

媒体派生文件只保留「原文件 → 派生文件」关系；删除原文件时派生文件随状态归档/清理，不反向成为独立真相。

## 6. 核心数据模型

所有新表遵守 `docs/contributing/migration-spec.md`；`org_id` 必填，`namespace_id` 必填，组织级/个人级数据使用 `0` 哨兵，建 `(namespace_id, status)` 索引。

### 6.1 文件与媒体（`storage` 模块）

**`storage_files`**

- `id bigserial PK`、`public_id varchar(16) NOT NULL`
- `org_id bigint NOT NULL`、`namespace_id bigint NOT NULL DEFAULT 0`
- `owner_kind varchar(16) NOT NULL`：`platform | plugin`
- `owner_key varchar(128) NOT NULL`：模块名或插件 `plugin_key`
- `purpose varchar(64) NOT NULL`
- `filename varchar(512) NOT NULL`、`mime_type varchar(255) NOT NULL`
- `media_kind varchar(16) NOT NULL`：`text | table | image | audio | video | archive | other`
- `size_bytes bigint NOT NULL`、`sha256 varchar(64) NOT NULL`
- `storage_uri text NOT NULL`（仅服务端保存/读取，不返回客户端）
- `sensitivity varchar(16) NOT NULL DEFAULT 'internal'`：`public | internal | confidential | restricted`
- `metadata jsonb NOT NULL DEFAULT '{}'::jsonb`（仅扩展属性，带 `schema_version`）
- `retention_class varchar(32) NOT NULL DEFAULT 'generic_file'`（`owner_kind='plugin'` 时为 `plugin_file`）
- `expires_at timestamptz`
- `status varchar(16) NOT NULL DEFAULT 'active'`：`active | deleted | expired`
- `created_by bigint NOT NULL DEFAULT 0`、`created_at`、`updated_at`
- 唯一索引 `uk_storage_files_public_id(public_id)`；索引 `idx_storage_files_namespace_status(namespace_id, status)`、`idx_storage_files_owner(namespace_id, owner_kind, owner_key, status)`。

**`media_derivatives`**

- `id`、`public_id`、`org_id`、`namespace_id`、`file_id bigint NOT NULL REFERENCES storage_files(id)`
- `derivative_kind varchar(32) NOT NULL`：`thumbnail | transcode | preview | ocr_text | other`
- `storage_uri text NOT NULL`、`mime_type varchar(255)`、`size_bytes bigint NOT NULL DEFAULT 0`
- `metadata jsonb NOT NULL DEFAULT '{}'::jsonb`、`status`、`created_at`、`updated_at`
- 索引 `(file_id, status)`、`(namespace_id, status)`。

**`plugin_collections` / `plugin_records` / `plugin_storage_quotas`**（第三方插件 JSON 存储，见 §9）

- `plugin_collections`：`id/public_id/org_id/namespace_id/plugin_key/name/indexed_fields jsonb/quota_records int/quota_bytes bigint/status/timestamps`；唯一活跃 `(namespace_id, plugin_key, name)`。
- `plugin_records`：`id/public_id/org_id/namespace_id/collection_id/jsonb data/status/timestamps`；索引 `(namespace_id, collection_id, status)` 与 `GIN(data jsonb_path_ops)`；集合归属决定 `plugin_key`，同一 Namespace 内插件只能读写自己的集合。
- `plugin_storage_quotas`：按 `(namespace_id, plugin_key)` 记录 `max_bytes`、`max_records`、`status`；平台默认上限由服务常量兜底，配额变更写审计。

### 6.2 目录、血缘与保留（`catalog` 模块）

**`catalog_assets`**

- `id`、`public_id`、`org_id`、`namespace_id`（组织级 `0`）
- `asset_type varchar(32) NOT NULL`：`document | external_table | plugin_collection | file_bundle | corpus | memory_space | query_source | saved_query_result`
- `owner_module varchar(64) NOT NULL`、`owner_key varchar(128) NOT NULL`（资产在归属模块内的稳定外部标识，如 public_id）
- `display_name varchar(255)`、`description text`
- `sensitivity varchar(16) NOT NULL DEFAULT 'internal'`：`public | internal | confidential | restricted`
- `retention_class varchar(32) NOT NULL`（该资产的保留 data class，如 `document`/`generic_file`/`saved_query_result`）
- `metadata jsonb NOT NULL DEFAULT '{}'::jsonb`
- `status varchar(16) NOT NULL DEFAULT 'active'`：`active | archived | deleted`
- `created_by`、`created_at`、`updated_at`
- 唯一活跃索引 `(org_id, namespace_id, asset_type, owner_module, owner_key) WHERE status='active'`；索引 `(namespace_id, status)`、`(org_id, asset_type, status)`。

**`catalog_lineage_edges`**

- `id`、`public_id`、`org_id`、`namespace_id`
- `from_asset_id bigint NOT NULL REFERENCES catalog_assets(id)`
- `to_asset_id bigint NOT NULL REFERENCES catalog_assets(id)`
- `relation varchar(32) NOT NULL`：`derived_from | extracted_from | indexed_from | queried_from | saved_from | references`
- `detail jsonb NOT NULL DEFAULT '{}'::jsonb`（如 run_id、字段映射摘要，不含正文）
- `actor_type varchar(16)`、`actor_id bigint`、`status`、`created_at`、`updated_at`
- 索引 `(namespace_id, status)`、`(from_asset_id, status)`、`(to_asset_id, status)`。

**`retention_policies`**

- `id`、`public_id`、`org_id`、`namespace_id`（`0` 表示组织级覆盖）
- `data_class varchar(32) NOT NULL`：`generic_file | document | memory_episodic | memory_semantic | memory_procedural | memory_summary | memory_shared | query_record | audit | plugin_file | plugin_record | media_derivative | saved_query_result`
- `retain_days integer NOT NULL CHECK (retain_days > 0)`
- `delete_mode varchar(16) NOT NULL DEFAULT 'soft_then_purge' CHECK (delete_mode IN ('soft_then_purge', 'tombstone_only'))`
- `version integer NOT NULL DEFAULT 1`、`status varchar(16) NOT NULL DEFAULT 'active'`
- `created_by`、`created_at`、`updated_at`
- 唯一活跃索引 `(org_id, namespace_id, data_class) WHERE status='active'`。

解析优先级：`Namespace 覆盖 > 组织覆盖（namespace_id=0）> 平台代码默认`。策略变更写审计与 Outbox；清理任务按解析结果标记过期/删除，对象删除异步执行且可重试。平台默认保留期（可在代码常量中维护，按上表 data_class 解析）：

| data_class | 默认天数 | delete_mode |
| --- | --- | --- |
| `generic_file` / `media_derivative` | 3650 | `soft_then_purge` |
| `document` | 3650 | `soft_then_purge` |
| `memory_semantic` / `memory_procedural` | 3650 | `soft_then_purge` |
| `memory_episodic` | 180 | `soft_then_purge` |
| `memory_summary` / `memory_shared` | 365 | `soft_then_purge` |
| `query_record` | 90 | `soft_then_purge` |
| `saved_query_result` | 365 | `soft_then_purge` |
| `audit` | 1095 | `tombstone_only` |
| `plugin_file` / `plugin_record` | 365 | `soft_then_purge` |

`audit` 的清理仅由部署运维按保留策略执行，业务模块不删审计原文。

### 6.3 Agent 与记忆（`chat` + `memory` 模块）

**`agents`（`chat` 模块，组织级资源）**

- `id`、`public_id`、`org_id`、`namespace_id bigint NOT NULL DEFAULT 0`
- `name varchar(128)`、`description text`、`config jsonb NOT NULL DEFAULT '{}'::jsonb`
- `status`：`active | archived`，`created_by`、`created_at`、`updated_at`
- 公开 Port：`AgentDirectory.findByPublicId(orgId, publicId)` / `exists(orgId, agentId)`。
- Agent 不是独立登录身份：调用由已认证用户/API Key 发起，沿用调用者的组织成员关系与 Namespace ACL；Agent 本身只提供稳定 ID 与配置。创建/修改/归档由 `sys_admin` 或创建者执行，组织成员可列出/使用 active Agent。需要记录 Agent 归属时在查询执行和审计里带可空 `agent_id`，不新增 `principal_kind='agent'`。

**`memory_items`（当前视图）**

- `id`、`public_id`、`org_id`
- `namespace_id bigint NOT NULL DEFAULT 0`：`namespace_shared` 使用真实 Namespace；个人/Agent 作用域使用 `0`
- `scope_type varchar(16) NOT NULL`：`user | user_agent | agent | namespace`
- `subject_user_id bigint`、`subject_agent_id bigint`
- `memory_type varchar(16) NOT NULL`：`episodic | semantic | procedural | summary`
- `content text NOT NULL`、`structured jsonb NOT NULL DEFAULT '{}'::jsonb`
- `content_hash varchar(64) NOT NULL`
- `importance numeric(5,4) NOT NULL DEFAULT 0.5`、`confidence numeric(5,4) NOT NULL DEFAULT 0.5`
- `sensitivity varchar(16) NOT NULL DEFAULT 'internal'`：`public | internal | confidential | restricted`
- `provenance jsonb NOT NULL DEFAULT '{}'::jsonb`（来源消息/文档/资产/run ID，不含大段原文）
- `current_version_id bigint`、`superseded_by_id bigint`
- `valid_from timestamptz`、`valid_to timestamptz`
- `last_accessed_at timestamptz`、`access_count integer NOT NULL DEFAULT 0`
- `expires_at timestamptz`、`retention_class varchar(32) NOT NULL`（按 scope/type 写入对应 data class：`namespace` 用 `memory_shared`，个人/Agent 按 memory_type 映射到 `memory_*`）
- `status varchar(16) NOT NULL DEFAULT 'active'`：`active | superseded | archived | forgotten`
- `created_by`、`created_at`、`updated_at`
- 约束：scope 与 subject 字段成对约束；唯一 `public_id`；索引 `(namespace_id, status)`、`(org_id, scope_type, subject_user_id, subject_agent_id, status)`、`(expires_at)`。
- 普通全量索引：`content_tsv` 生成列 + GIN，支持词法召回。

**`memory_versions`**

- `id`、`public_id`、`memory_id bigint NOT NULL REFERENCES memory_items(id)`
- `version_no integer NOT NULL`、`content text NOT NULL`、`structured jsonb NOT NULL DEFAULT '{}'::jsonb`
- `content_hash`、`importance`、`confidence`、`provenance jsonb`、`sensitivity`
- `status varchar(16) NOT NULL`：`active | superseded`
- `created_by`、`created_at`
- 唯一 `(memory_id, version_no)`；每次更新写新版本并切换 `memory_items.current_version_id`。

**`memory_vectors`（派生）**

- `memory_id`、`memory_version_id`、`profile_id bigint NOT NULL REFERENCES model_profiles(id)`、`embedding vector(1024) NOT NULL`、`updated_at`
- 唯一 `(memory_id, memory_version_id, profile_id)`；仅在 `vector` 扩展存在时创建（沿用 `chunk_vectors` 守卫模式）；模型/维度来自 `model_profiles`，重建任务可批量生成/切换。

### 6.4 联邦查询（`query` 模块）

**`query_sources`（目录登记，不复制外部数据）**

- `id`、`public_id`、`org_id`、`namespace_id`（`0` 组织级）
- `source_kind varchar(32) NOT NULL`：`internal_knowledge | internal_memory | database_connection | object_files | olap | saas_api | plugin`
- `owner_module varchar(64) NOT NULL`、`owner_key varchar(128) NOT NULL`（连接 public_id、插件 key、内部服务名）
- `display_name varchar(255)`、`capabilities jsonb NOT NULL DEFAULT '{}'::jsonb`（查询语言、参数、限额、能力声明；外部源仅存 `endpoint`、`protocol`、`secret_ref` 等非敏感引用，不存明文密钥）
- `status`、`created_by`、`created_at`、`updated_at`
- 唯一活跃 `(org_id, namespace_id, source_kind, owner_module, owner_key)`；索引 `(namespace_id, status)`。

**`query_runs`（只追加执行记录）**

- `id`、`public_id`、`org_id`、`namespace_id`
- `principal_kind varchar(16)`（`user | api_key | plugin`）、`principal_id bigint`
- `agent_id bigint`（可空；调用由某 Agent 发起时记录），`run_kind varchar(16)`：`single | aggregate`
- `source_ids bigint[] NOT NULL`、`request_summary varchar(2048) NOT NULL`、`request_sha256 varchar(64)`
- `status`（`succeeded | failed`）、`row_count integer`、`bytes_returned integer`、`elapsed_ms integer`、`truncated boolean`、`error_code varchar(64)`
- `created_at`
- 不保存 SQL/参数原文和结果集；索引 `(namespace_id, created_at DESC)`、`(org_id, principal_kind, principal_id, created_at DESC)`。

**`query_saved_results`**

- `id`、`public_id`、`org_id`、`namespace_id`、`run_id bigint REFERENCES query_runs(id)`、`file_id bigint REFERENCES storage_files(id)`
- `title varchar(255)`、`schema jsonb NOT NULL DEFAULT '{}'::jsonb`、`row_count integer`、`status`、`created_by`、`created_at`、`updated_at`
- 保存结果时写 `storage_files`（`media_kind='table'`）+ `catalog_assets`（`saved_query_result`）+ `catalog_lineage_edges`（`saved_from`/`queried_from`）。

## 7. 框架存储 Port 与文件服务

### 7.1 `StreamingObjectStoragePort`

保留既有 `ObjectStoragePort` 兼容现有模块；新增独立 Port 供媒体、大文件、流式上传下载使用：

```ts
export interface PutStreamInput {
  key: string;
  body: AsyncIterable<Uint8Array>;
  contentType: string;
  contentLength?: number;
}

export interface ByteRange {
  start: number;
  end?: number;
}

export interface ObjectStream {
  body: AsyncIterable<Uint8Array>;
  contentType: string;
  size: number;
  range?: { start: number; end: number; total: number };
}

export interface StreamingObjectStoragePort extends ObjectStoragePort {
  putStream(input: PutStreamInput): Promise<PutObjectResult>;
  open(key: string, range?: ByteRange): Promise<ObjectStream>;
  stat(key: string): Promise<{ size: number; contentType: string }>;
}
```

- `LocalObjectStorage` 用流式文件写入/读取并验证路径不越界；`S3ObjectStorage` 用 `@aws-sdk/client-s3` 流式和 Range。
- 现有 `createObjectStorage()` 返回对象同时满足两个 Port；新模块注入 `StreamingObjectStoragePort`。
- 流式上传失败或中断必须删除半成品对象；不接受客户端传入任意 key。

### 7.2 作用域文件服务

`@corekg/storage` 公开服务接口：

```ts
export interface PutFileInput {
  orgId: number;
  namespaceId: number;
  ownerKind: "platform" | "plugin";
  ownerKey: string;
  purpose: string;
  filename: string;
  contentType: string;
  mediaKind: MediaKind;
  body: AsyncIterable<Uint8Array> | Buffer;
  sensitivity?: string;
  retentionClass?: string;
  createdBy?: number;
}

export interface FileScope {
  orgId: number;
  namespaceId: number;
  ownerKind?: "platform" | "plugin";
  ownerKey?: string;
}
```

- key 由服务生成：`org/{orgId}/ns/{namespaceId}/files/{ownerKind}/{ownerKey}/{purpose}/{publicId}{ext}`；对 `ownerKey` 做白名单校验，拒绝路径控制字符和 `..`。
- `get`/`open`/`signedUrl` 只接受 `public_id` 并先做作用域查询；公开接口不返回 `storage_uri`。下载走鉴权后的流式路由或短时签名 URL。
- 权限：文件元数据读写按 Namespace ACL；插件写路径还经过 `NamespacePluginGate`，且只能访问 `owner_key = plugin_key` 的文件；`deleted` 状态不可下载。审计记录只写文件元数据/哈希/大小，不写文件内容。
- 敏感级别在所有读取路径上生效：读取 `public/internal` 需要基础 `read`；`confidential` 需要 Namespace `write` 权限；`restricted` 需要 `sys_admin` 或显式资源 allow。筛选在 SQL/下载鉴权入口完成，不先取后滤。派生记录继承原文件敏感级别，记忆/目录保存结果继承来源最高级别。
- 软删先置 `status='deleted'`；对象物理删除由清理任务按幂等操作执行，失败可重试，孤儿对象记录在任务结果日志中。

## 8. 统一目录、血缘与保留

### 8.1 公开 Port

`@corekg/catalog` 对外暴露：

```ts
export interface CatalogAssetInput {
  orgId: number;
  namespaceId: number;
  assetType: CatalogAssetType;
  ownerModule: string;
  ownerKey: string;
  displayName: string;
  description?: string;
  sensitivity?: string;
  retentionClass?: string;
  metadata?: Record<string, unknown>;
  createdBy?: number;
}

export interface LineageEdgeInput {
  orgId: number;
  namespaceId: number;
  fromAssetId: number;
  toAssetId: number;
  relation: LineageRelation;
  detail?: Record<string, unknown>;
  actorType?: string;
  actorId?: number;
}

export interface CatalogServicePort {
  registerAsset(input: CatalogAssetInput): Promise<CatalogAsset>;
  archiveAsset(input: { orgId: number; assetPublicId: string }): Promise<void>;
  recordLineage(input: LineageEdgeInput): Promise<void>;
  traceLineage(input: { orgId: number; assetPublicId: string; depth?: number }): Promise<LineageGraph>;
  resolveRetention(input: { orgId: number; namespaceId: number; dataClass: DataClass }): Promise<RetentionPolicyValue>;
}
```

- 其他模块只能调用 `CatalogServicePort`，不得直接写 `catalog_*` 表；涉及同一事务的业务写入可通过注入事务执行器/仓储 Port 协调，禁止跨模块 SQL。
- 顶层目录 API：`GET /v3/catalog/assets`（只返回调用者可读 Namespace 且敏感级别可见的资产；`namespace_id=0` 组织级资产仅 `sys_admin` 可读）、`GET /v3/catalog/assets/:id`、`GET /v3/catalog/assets/:id/lineage`、`GET/PUT /v3/namespaces/:ns/retention-policies`（Namespace 覆盖，需要 `write`）、`GET/PUT /v3/runner/...` 不新增；组织级覆盖走 `GET/PUT /v3/org/retention-policies`（仅 `sys_admin`）。所有目录返回按权限过滤。
- 预置目录资产类型与归属模块：`document`→`document`、`external_table`/`query_source`→`source`/`query`、`plugin_collection`→`storage`、`file_bundle`→`storage`、`memory_space`→`memory`。

### 8.2 血缘与保留执行

- 血缘边只追加；资产归档时保留边用于审计，不物理删除。
- 依赖资产被删除时，按 `retention_policies.delete_mode` 走软删；引用关系保留，读取已删除资产返回不可用，清理任务只清理对象和过期派生数据。
- 清理任务通过现有 `PostgresJobQueue` 运行（队列 `maintenance`，`jobType` 固定为 `storage_cleanup`/`memory_compaction` 等），按业务事务标记 tombstone 后再调用对象存储；任务幂等，可重入，不跨对象存储事务。

## 9. 第三方插件存储与运行时

- 第三方插件以独立服务运行，平台不把核心 PostgreSQL 连接、S3 凭据、内部模型密钥交给插件。
- `plugin` 模块扩展：`plugin_services` 注册插件服务（`org_id`、`namespace_id`、`plugin_key`、`plugin_version`、`endpoint`、`capabilities jsonb`、`status`），`plugin_service_tokens` 保存令牌哈希、作用域（`storage:read|write`、`query:register|execute`）、过期时间与撤销状态；明文令牌只在签发响应出现一次。
- 插件服务管理流程：`POST /v3/namespaces/:ns/plugins/:key/service`（Namespace `write`，且该插件已启用）登记或更新 endpoint；`POST /v3/namespaces/:ns/plugins/:key/tokens` 签发令牌（返回一次明文，默认 90 天，最长 365 天，可轮换）；`DELETE /v3/namespaces/:ns/plugins/:key/tokens/:tokenId` 撤销。所有变更写审计并校验 endpoint：仅允许 http/https，复用 SSRF 防护；私网 host 必须在部署配置 `PLUGIN_ALLOWED_HOSTS` 白名单中。
- 插件运行时 API（`/v3/plugin-runtime/v1/...`）统一使用插件令牌鉴权，不依赖用户 JWT；令牌绑定 `(org_id, namespace_id, plugin_key)`，每次请求校验令牌未过期/未撤销、插件在目标 Namespace 启用且 `owner_key = plugin_key`。
- 存储 API 能力：
  - 文件：上传（流式/multipart/分片）、下载（Range）、列表、软删；写入落到 `storage_files`（`owner_kind='plugin'`），沿用 §7 key 规则和配额/类型/大小限制；所有查询强制附加 `owner_key = plugin_key`。
  - JSON 集合：创建/列出/删除集合，插入/更新/软删记录，按声明字段做等值/范围过滤与分页（v1 等值字段走 GIN 包含查询，范围过滤在集合作用域索引扫描内完成，不提供任意 SQL 和插件自定义 DDL）；集合按 `(namespace_id, plugin_key)` 隔离；单条记录大小、集合记录数、总字节按配额限制。
  - 所有调用写审计（含授权失败），事件只写元数据与计数，不写数据正文。
- 插件作为查询源：插件通过运行时声明 `query_source` 能力（名称、输入 Schema、能力/限额，存入 `plugin_services.capabilities`），查询模块经 `PluginServiceDirectory` 公开 Port 读取声明并登记 `query_sources(source_kind='plugin')`；查询模块通过 `PluginServiceInvoker` 调用插件 HTTP 端点，请求带平台 HMAC 签名（部署配置 `PLUGIN_CALLBACK_SECRET`），受超时/字节限额约束；插件运行时令牌只能访问自己 `plugin_key` 的资源。
- manifest 声明配置和存储/查询能力时只描述所需能力与上限，平台负责配额与审计；不加载插件代码进 CoreKG 进程，不允许插件执行核心迁移。

## 10. Agent 长期记忆

### 10.1 记忆作用域与主体

| scope_type | subject_user_id | subject_agent_id | namespace_id | 读写授权 |
| --- | --- | --- | --- | --- |
| `user` | 必填 | 空 | 0 | 本人登录 JWT 或属于本人的 API Key |
| `user_agent` | 必填 | 必填 | 0 | 本人 + 当前 Agent 上下文（请求显式带 `agent_id` 且 Agent active） |
| `agent` | 空 | 必填 | 0 | 当前 Agent 上下文匹配该 `agent_id`；调用者仍须通过本请求所选 Namespace 的 `read`/`write` 校验 |
| `namespace` | 空 | 空 | 真实 Namespace | Namespace ACL（读/写） |

- 记忆 API 统一挂在 `/v3/namespaces/:ns/...` 下：先校验调用者对 `:ns` 的 `read`/`write`，再按上表检查主体作用域；个人作用域数据行仍用 `namespace_id=0`，不把 `:ns` 当成数据归属。这样用户无法用一个无权 Namespace 绕过检查。
- 召回优先级：用户×Agent > 用户全局 > Agent 全局 > Namespace 共享（同一请求显式指定作用域时按指定范围召回）；每条结果返回作用域、来源和置信度。共享记忆跨 Namespace 只返回调用者有权读取的 Namespace。
- 用户不能通过搜索记忆绕过其 Namespace/对象权限；跨作用域引用只记录引用，不复制权限。
- Agent 归档后其 `agent` 作用域记忆不可再被召回；本人仍可查看/删除自己的 `user`/`user_agent` 记忆；`agent` 作用域数据按保留策略归档或遗忘。

### 10.2 自动写入与版本

1. 对话完成/显式 `POST /v3/namespaces/:ns/memory/items` 进入抓取管道；全部自动生效。
2. 写入前去重与冲突检测（v1 规则，不引入额外 LLM 调用）：
   - 同作用域内内容哈希完全相同：直接返回既有 `active` 记录，不产生新版本。
   - 同作用域同 `memory_type` 且向量可用时，最近邻余弦相似度 ≥ `0.92` 视为冲突；向量不可用时用 `pg_trgm` 文本相似度 ≥ `0.75` 兜底。
   - 冲突时新建版本并将旧记录标为 `superseded`（整条内容快照更新，不自动做结构化字段合并），旧版本保留。
   - 敏感级别继承来源最大值，置信度缺省 0.5；提取结果低于 0.35 不自动生效而记录审计跳过。
3. 每次写入同时写 `memory_versions`、审计和 Outbox 事件；内容正文只存权威表，事件只带 `memory_id`、作用域、类型、哈希与版本号。
4. 自动提取由 `MemoryExtractor` Port 完成；v1 默认把 completed 对话轮次写成一条 `episodic` 记忆（内容为问题与答案摘要，provenance 引用消息 ID），模型抽取作为后续适配器注入；失败可重试且不阻塞对话响应，任务经框架 JobQueue 执行。
5. 记忆内容只引用知识资产/消息/证据，不自动发布为 Namespace 知识；知识发布仍走既有审核流程。

### 10.3 召回、压缩与遗忘

- 召回顺序：先作用域与权限过滤（含敏感级别）→ 关键词/向量混合候选 → 重要性、置信度、时间衰减与访问频次重排 → 返回带引用的结果；向量检索结果必须回表校验状态/权限。
- 分类保留默认按 §6.2 的平台默认表：语义/程序记忆长期保留，情景记忆衰减/合并/归档，共享记忆按 `memory_shared` 保留；组织/Namespace 可通过 `retention_policies` 覆盖。
- `memory_compaction` 任务将过旧/低重要度情景记忆合并为摘要、衰减低价值记录并归档；删除写 `forgotten` tombstone，异步删除向量投影和引用对象，保留审计与版本标识用于追溯（不含正文）。
- 用户 API：列表、召回、纠正（新版本）、删除、导出；组织/Namespace 管理员可查看共享记忆审计。
- 向量版本：`memory_vectors` 按 `profile_id` 区分；更换 Embedding 模型时新 profile 后台批量重建，验证后切换召回配置，旧 profile 可保留或清理；权威文本/结构化内容不变。

## 11. 实时联邦查询

### 11.1 查询源契约

```ts
export type QuerySourceKind =
  | "internal_knowledge"
  | "internal_memory"
  | "database_connection"
  | "object_files"
  | "olap"
  | "saas_api"
  | "plugin";

export interface QuerySourcePort {
  readonly kind: QuerySourceKind;
  describe(input: { orgId: number; namespaceId: number; sourcePublicId: string }): Promise<QuerySourceDescriptor>;
  execute(input: QueryExecutionInput): Promise<QueryExecutionResult>;
}
```

- 查询源在 `query_sources` 登记并通过 `QuerySourceRegistry` 解析到具体适配器，v1 适配范围：
  - `internal_knowledge`：调用 `retrieval` 公开 Port；
  - `internal_memory`：调用 `memory` 公开 Port；
  - `database_connection` / `olap`：复用 `source` 数据库连接执行内核（ClickHouse 走现有驱动，不复制凭据）；源授权沿用连接级授权与审批规则；
  - `object_files`：按可读 Namespace 与敏感级别查询 `storage_files` 元数据/下载流，不默认搬数据；
  - `saas_api`：通用 HTTP 适配器，`capabilities` 存 endpoint、方法、参数 Schema、分页映射与 `secret_ref`，不存明文密钥，复用 SSRF 防护与超时/字节限额；
  - `plugin`：经 `plugin` 模块 `PluginServiceInvoker` 调用独立插件服务。
- 查询请求只能落到单个源或显式列出多个源分别执行；不做跨源 JOIN。多源请求由服务按源并行受控执行并返回各源结果与错误，由上层/Agent 汇总。
- 执行前统一做 Namespace ACL + 敏感级别 + 插件门控；v1 不新增按源粒度的资源 ACL，查询源可见性随 Namespace 与源状态；执行受单源超时、行数、字节数上限约束；查询记录只写摘要、哈希、计数、耗时与错误码，不写 SQL/参数/结果原文。
- 结果默认不落库；用户/Agent 显式保存时写 `storage_files`（表格快照）+ `query_saved_results` + 目录资产与血缘。

### 11.2 API

- `GET /v3/namespaces/:ns/query/sources`：按权限过滤列出已登记查询源。
- `POST /v3/namespaces/:ns/query/run`：body `{ targets: [{ source_id, query? , params?, input? }], mode: 'single' | 'aggregate' }`；`single` 只允许一个 target；`aggregate` 对每个 target 独立执行并汇总。
- `POST /v3/namespaces/:ns/query/runs/:id/save`：保存结果资产，需 `write` 权限。
- `GET /v3/namespaces/:ns/query/runs`：查询历史按权限过滤。

## 12. 迁移与部署

| 迁移 | 内容 | 所属计划 |
| --- | --- | --- |
| `v3.4_0001__create_storage_foundation.sql` | `storage_files`、`media_derivatives`、`catalog_assets`、`catalog_lineage_edges`、`retention_policies` | 实施计划 1 |
| `v3.4_0002__create_agent_memory.sql` | `agents`、`memory_items`、`memory_versions`、`memory_vectors`（按 `vector` 扩展条件创建） | 实施计划 2 |
| `v3.4_0003__create_plugin_storage.sql` | `plugin_collections`、`plugin_records`、`plugin_storage_quotas`、`plugin_services`、`plugin_service_tokens` | 实施计划 3 |
| `v3.4_0004__create_query_federation.sql` | `query_sources`、`query_runs`、`query_saved_results` | 实施计划 4 |

- 迁移 forward-only，不修改既有脚本；未启用 `vector` 扩展时记忆只走词法召回，后台重建任务等待可用 profile。
- 新包加入 `pnpm-workspace.yaml` 覆盖范围后无需改根配置；`backend/corekg` 与 `backend/workers/ts` 只在组合根注入模块、仓储与适配器。
- 所有新模块遵守 ESLint Boundaries；模块间只从公开 `index.ts` 导入 Port，不跨模块直接引用内部文件。

## 13. 分阶段实施

| 阶段 | 计划文件 | 交付 | 依赖 |
| --- | --- | --- | --- |
| 1 存储地基 | `docs/superpowers/plans/2026-12-20-storage-foundation.md` | 流式对象存储、作用域文件/媒体存储、目录/血缘/保留策略、清理任务 | 无 |
| 2 Agent 记忆 | `docs/superpowers/plans/2026-12-20-agent-memory.md` | Agent 资源、记忆模型/版本/召回/压缩/遗忘、自动抓取 | 阶段 1 |
| 3 插件运行时存储 | `docs/superpowers/plans/2026-12-20-plugin-storage-runtime.md` | 第三方插件服务注册、令牌、文件与 JSON 集合 API、插件查询源注册 | 阶段 1 |
| 4 联邦查询 | `docs/superpowers/plans/2026-12-20-federated-query.md` | 查询源登记/路由/执行记录/结果保存资产、内部与外部源适配 | 阶段 1、3 |

阶段 2 与 3 可在阶段 1 完成后并行；阶段 4 的插件查询适配依赖阶段 3 的插件服务调用 Port。

## 14. 验收标准

- [ ] 大文件可流式上传、Range 下载，文件下载受 Namespace ACL 与插件门控约束；客户端永远看不到 `storage_uri`。
- [ ] 所有文件/媒体元数据都有 `org_id`、`namespace_id`、`public_id`、`status`、敏感级别和保留策略解析。
- [ ] 目录资产按资产粒度登记，血缘可沿 `from_asset_id → to_asset_id` 追踪；单条记忆/语段/查询记录不逐条进入目录。
- [ ] 平台默认保留策略可被组织/Namespace 覆盖，过期数据软删并可由维护任务幂等清理。
- [ ] 记忆四种作用域隔离正确；自动写入去重、冲突版本化、敏感继承、真实删除传播到向量投影均可验证。
- [ ] 更换 Embedding profile 时旧向量仍可用，新 profile 可后台重建并切换。
- [ ] 实时查询只做单源路由或多源独立执行与汇总，不执行跨源 JOIN；执行记录不含 SQL/结果原文，结果保存才入目录和存储。
- [ ] 第三方插件独立服务只能通过作用域令牌访问配置/文件/JSON 集合，无法获取数据库或桶凭据；配额与审计生效。
- [ ] 新模块无跨模块内部导入，依赖边界检查通过；`pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全过。

## 15. 风险与工程决定

- **全部自动记忆**：错误或敏感记忆可能自动扩散到共享作用域。必须用作用域隔离、敏感级别继承、内容哈希/相似冲突检测、版本可回溯、用户删除传播和审计兜底；共享记忆写操作保持 Namespace `write` 与插件门控。
- **第三方插件独立服务**：令牌与回调是信任边界；令牌只绑定单个 `(org, namespace, plugin_key)`，仅存哈希，可撤销、可过期；平台不把内网任意 URL 直接当可信源，需复用 SSRF 防护与超时/限额。
- **实时联邦查询**：不做跨源 JOIN 降低复杂度，但多源聚合仍要限制并发、总时长与总字节，失败源要单独返回错误而不拖垮整个请求。
- **既有上传与旧对象存储接口**：保留 `ObjectStoragePort` 兼容，不在本阶段迁移 `document.uploads`；后续再评估是否把旧上传接入目录/血缘。
- **规模演进**：当前按 1TB/10 万文档/1000 万事件设计；出现容量、检索延迟或向量规模瓶颈时，优先增加时间分区/归档与独立检索适配器，不改权威模型。
- **备份与容灾**：本设计不包含主备/跨机房方案；生产数据仍依赖部署侧备份与恢复流程，不能因“不考虑容灾”省略备份。
