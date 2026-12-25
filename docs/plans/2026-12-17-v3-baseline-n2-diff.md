# CoreKG V3 基线核对与 N2 差异清单

> **2026-12-25 取代注**：pipeline 已成为唯一入库链路（`PIPELINE_ENABLED` 与旧 `document.parsed → passage-index` 链路删除）；处理链相关插件门控（`processing.workflow`、阶段插件、`parser.*`、`chunker.*`）与空壳 manifest（`processing.workflow`、`transform.multimodal/asr`、`chunker.*`）已删除，Workflows 入口常驻；切块策略 `v1`/`v2` 已删除，现行默认 `v3`（另有 `heading-v1`、`window-v1`）。本文涉及上述内容的描述为历史快照，不代表现行行为；能力/来源插件门控不变。现行设计：`docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`、`docs/design/V3_2.4_语段与索引.md`。

- 日期：2026-12-17（对应开发计划 N2）
- 核对对象：`C:\coreKG\CoreKG` 当前 V3 TypeScript 代码（`backend/`、`packages/`、`database/`）
- 对照文档：`docs/plans/2026-12-16-knowledge-base-secondary-development-plan.md`（下称"二开方案"）
- 结论口径：**能沿用 / 要改 / 补表**

## 0. 核对结论摘要

1. 二开方案 §1.3 的 15 条差异、§2 的 D1–D8 建议与当前代码基本一致；**落 V3 TypeScript 基线成立**。
2. 主干能力（多租户/组织/部门/成员、Namespace、对象存储、任务租约、Outbox、模型网关、pgvector + 全文检索、权限下推、证据、审计表、API Key 网关、迁移框架、MCP 传输骨架）都能沿用；净增量集中在解析格式、切块 v2、ES 适配器与投影、检索模式/加权融合/阈值/标题路径、权限主体扩展与部门归属、`parse_status` 状态机、`/api/*` 门面、MCP 最小 5 工具、审计覆盖、插件契约与门控。
3. **补表规模很小**：无需新增 Forest/File/Chunk/Vector/Task/Grant/Audit 业务主表；只需对现有表加归属列、统计列、扩展 ACL 主体与 chunk ACL 列，并新增 `namespace_plugins`。
4. 核对发现 **3 处二开方案底稿需要修正**（详见 §4）：
   - §7.2.3 把 `source.*` / `document.*` / `retrieval.lexicon` / `processing.workflow` / `semantic.graph` 标为"已有"插件，实际仓库只有 3 个阶段插件 manifest；
   - `chunks.acl_read` / `visibility` 列存在且检索 SQL 有谓词，但**索引写入从未计算/写入受限 ACL**（全部落默认 `visibility='space'`、`acl_read='{}'`）；
   - 迁移规范要求大表 `CREATE INDEX CONCURRENTLY` 且"单独事务"，与当前迁移执行器"每个脚本单事务"冲突，T1.1 落索引前需定实施口径。

## 1. 基线快照（已核实）

| 项 | 现状值 |
|---|---|
| 最新迁移 | `database/migrations/v3.2_0004__contract_namespace.sql`（无 `v3.2_0005+`、无 `v3.3_0001`） |
| 业务模块（`packages/modules/`） | `chat`、`context`、`curation`、`document`、`evidence`、`extraction`、`gateway`、`model-gateway`、`passage`、`permission`、`pipeline`、`processing`、`retrieval`、`semantic`、`source`、`template`、`tenancy` |
| 业务表命名空间 | 旧 `knowledge_workspaces` / `knowledge_spaces` / `space_grants` 与全部 `space_id` 列已在 `v3.2_0004` 删除；统一 `namespaces` + `namespace_id` |
| 插件 manifest | 仅 3 个：`parser-router@1.0.0`（parser）、`passage.index@1.0.0`（index）、`passage.publish@1.0.0`（publisher） |
| 插件设施 | 仅 `packages/framework/src/plugins/{types,registry,host}.ts`；无 `PluginCatalog`、无 `plugin` 模块、无 `namespace_plugins` 表 |
| 对外路由 | 只有 `/v3/*` 与 `/internal/v3/*`（+ 动态注册的 `/v3/namespaces*`）；无 `/api/*` |
| 兼容路由 | `/v3/keapi.*`（`Search/ListFile/UploadFile/CreateChat`，`LEGACY_ENDPOINTS` 可关）+ `/v3/keapi/mcp` |
| MCP 工具 | `packages/contracts/sdk/src/mcp.ts` 共 26 个（含 chat/graph/context 旧工具），无 `kb_*` |
| ES | 仅 `deployment/env/docker-compose.yml` 中的 `elasticsearch` 容器与 `env.example` 的 `ES_PORT`；无客户端、无适配器、无投影/对账 |
| 多模态 / ASR | 无（`packages/integrations/src` 只有 email/model-gateway/oauth/object-storage/sms/source-connectors） |
| Python worker | 仅 `mineru`（PDF）与 `plaintext`（txt/md）两个分支 |
| 检索模式 | 仅 `fast`；`adaptive`/`agentic` 请求降级为 `fast` 并标 `mode_fast_fallback` |

## 2. 能沿用清单

| # | 对齐稿能力 | V3 现状（证据） | 沿用方式 / 注意点 |
|---|---|---|---|
| 1 | Forest（知识库） | `namespaces`（`v3.2_0003` + `v3.2_0004`）含 `public_id/org_id/name/description/status/created_by/public_scope(company\|custom)`；`/v3/namespaces` CRUD + `GET/PUT /:id/acl`（`packages/modules/tenancy/src/interfaces/tenancy.routes.ts`）；`DELETE` 为归档 `status='archived'` | 直接复用；`/api/forest` 做门面与字段映射；只缺 `dept_id` |
| 2 | File（文档） | `documents` + `document_versions`（`v3.0_0006` + `v3.0_0010` `index_error` + `v3.2_0002` `profile_version`）：`content_hash`、`version_no`、`parse_status(uploaded/parsing/parsed/failed)`、`index_status`、`content_kind(text/excel)`、`storage_uri/ir_uri` | 复用表与 `DocumentService`（`create/addVersion/switchCurrentVersion/purge`）；`parse_status='parsing'` 目前有枚举值但从不写入 |
| 3 | Chunk / Passage | `passages`（`heading_path text[]`、`page_start/page_end`、`block_refs`、`chunker_version`，唯一键 `(document_version_id, chunker_version, section_no)`）+ `chunks`（`content_tsv` 生成列 GIN、`pg_trgm` GIN、`visibility/acl_read/acl_truncated` 列） | 表结构与并存版本键直接复用；只补输出字段与 ACL 写入 |
| 4 | Vector | `chunk_vectors(chunk_id, profile_id, embedding vector(1024))`，HNSW 余弦（m=16, ef_construction=64）；`chunks.profile_id` 隔离；`model_profiles(scene='embedding', is_primary)` 主唯一；`PassageService` 校验维度必须 1024 | 复用；可加模型/维度快照列（可选） |
| 5 | Task | `jobs`（`public_id/queue/job_type/payload/status/attempts/max_attempts/idempotency_key/locked_by/lease_expires_at/dead_letter_at/progress/trace_id`），`FOR UPDATE SKIP LOCKED` 认领、心跳续租、租约过期回收、幂等键、死信（`packages/framework/src/jobs/postgres-job-queue.ts`） | 直接作任务权威源；`POST /v3/documents` 入队时写死 `maxAttempts: 5`（`parse-service.ts`）需改为 3 或按 N3 口径 |
| 6 | 事件 / Outbox | `outbox_events` + `event_consumer_inbox` + `ConsumerRegistry` + `OutboxPublisher`；已有 `document.parsed/deleted`、`passage.created/invalidated`、`index.switched`、`pipeline.step.*` 等事件 | 复用为 PG→ES 投影的事件源；新增投影消费者与重试 job |
| 7 | 对象存储 | `ObjectStoragePort` + `LocalObjectStorage` / `S3ObjectStorage`（MinIO 兼容，`S3_*` 环境变量，factory `packages/integrations/src/object-storage`） | 密函若 S3 兼容直接复用；否则加适配器 |
| 8 | 权限内核 | `roles/role_permissions/role_bindings/resource_acl/policy_rules/api_key_scopes`；`PermissionService.check` 固定优先级（API-key scope → 跨库 → 显式 deny → 显式 allow → `public_scope='company'` → 角色 → 拒绝）；`Authorizer`；`RetrievalAcl`；`createPostgresReadFilter` 下推图查询 | 复用决策内核与下推框架；扩展主体类型与部门链继承、补 chunk ACL 写入 |
| 9 | 组织 / 部门 / 成员 | `organizations/users/employees/departments(parent_id)/employee_departments(is_primary)`（`v3.0_0002`）；`/v3/departments` 树 CRUD、`/v3/members` 支持 `departmentIds` 绑定与按部门筛选 | 部门数据源已齐全，可直接做"用户→部门→上级部门→公司"继承展开；缺组织/部门主体授权枚举 |
| 10 | 检索编排 | `RetrievalService.query`：namespace 权限过滤 → 词表改写 → query embedding → 并发 keyword/vector/QA 召回 → RRF(k=60) → `acl_truncated` 回退校验 → rerank 前 50 → evidence 装配 → `degraded[]`；SQL 内 `statement_timeout=2000`；向量 over-fetch 500/1000 | 骨架、降级语义、权限下推全部复用；只增强模式、权重、阈值、标题路径、ES 路 |
| 11 | PG 关键词检索 | `chunks.content_tsv @@ plainto_tsquery('simple', q)` + `pg_trgm` + `ILIKE`，`greatest(ts_rank_cd, similarity)`；`PassageSearchPort` 抽象 | 按 D4 保留为 ES 不可用时的降级路（需补 `es_unavailable` 标记） |
| 12 | 证据 / 溯源 | `evidences`（locator 幂等唯一 `(namespace_id, document_version_id, block_id, evidence_type)`）+ `evidence_links`；`PassageService` 写证据、`createPassageEvidenceLookup` 批量回查；检索项含 `pageStart/pageEnd` 与 `evidence[].blockId` | 复用；`kb_locate`/`kb_read_chunk` 可基于 chunk→passage→version→storageUri 与 evidence 实现 |
| 13 | 模型网关 | `OpenAiCompatibleDriver` 支持 chat/embed/rerank（`/chat/completions`、`/embeddings`、`/rerank`）；`model_profiles` 场景 `qa/embedding/rerank/extraction`，每 `(org, scene)` 主唯一；配额/用量/调用记录、密钥 `secret_ref`/AES-GCM、host allowlist（`packages/modules/model-gateway`） | 复用 embedding/rerank；多模态/ASR 复用同一网关配置口径或新增 integrations 客户端 |
| 14 | 审计 | `audit_logs`（`org_id/namespace_id/actor_id/action/resource_type/resource_id/before/after/decision/trace_id`）；`writeAuditLog` 与业务同事务（`packages/framework/src/audit/audit-log.ts`）；目前 `document-service.ts` 与 `upload-service.ts` 调用 | 复用表与 helper；补 `dept_id`、覆盖范围与查询接口 |
| 15 | API Key 网关 | `api_keys/api_key_scopes/api_quotas/api_rate_windows/api_call_logs`；`gateway` 模块 onRequest 对 keyed `/v3/*` 限流+日配额，onResponse 记调用日志（`packages/modules/gateway/src/module.ts`） | 复用；需把路径条件从 `/v3/` 扩到 `/api/` |
| 16 | 兼容旧 ID | `id_mappings`（`v3.1_0007`）+ `/v3/keapi.*` 仅 4 个方法 + envelope；`LEGACY_ENDPOINTS` 可全关 | 复用 D2 的旧数字 id 映射方案 |
| 17 | 插件脚手架（部分） | `PluginManifest`（单值 `kind: source\|parser\|transform\|index\|publisher`）、`PluginRegistry`、`PluginHost`；API 进程注册空 handler，Worker 注册真实 handler（`backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts`）；`pipeline/src/domain/profile.ts` 校验阶段顺序与 kind | 按 WP11 改造契约；3 个现有 manifest 做回归基线 |
| 18 | MCP 传输骨架 | `StreamableHTTPServerTransport` + 每请求新 Server + Bearer API Key 鉴权（`backend/corekg/src/mcp/{module,server,client}.ts`）；SDK 工具定义在 `packages/contracts/sdk/src/mcp.ts` | 复用传输/鉴权；工具清单替换为 5 个 `kb_*` |
| 19 | 迁移与数据库框架 | Kysely + `pg`；`runMigrations` 启动自动执行、advisory lock、checksum、单脚本单事务；`corekg_v3`；`pgvector/pgvector:pg16` | 复用；补表按 §3 |
| 20 | 观测与部署 | Fastify、Pino、OTel、`env.example`、compose（PG/MinIO；ES/NATS/Redis 容器存在但默认不启）、CI 四项门禁 | 复用；新增 `ES_*` 等配置项 |

## 3. 要改清单（按工作包）

| 工作包 | 当前代码事实 | 需要改什么 |
|---|---|---|
| **门面 / 路由（WP8、§5）** | 无任何 `/api/*` 路由；文档仅 `POST /v3/documents`（multipart `files: 1`，总上限 `UPLOAD_MAX_BYTES` 默认 1GiB，无格式白名单，不支持的格式在解析阶段才标 failed）；命名空间/文档/检索均为 `/v3/*`；chat/excel/context/graph 路由默认全部注册；`PIPELINE_ENABLED=false` 时 pipeline 模块直接不注册路由（已符合门控） | 新增 `/api/forest`（CRUD/归档）、`/api/forest/:id/file`（批量上传+格式白名单+返回任务号）、`/api/file/:id`（含统计与错误）、`/api/file/:id/reparse`、`/api/file/:id/chunk`、`/api/search`、`/api/grant`；统一错误/分页/public_id 转换；新增对外路由开关（`KB_API_ENABLED_ROUTES`、`CHAT_PUBLIC_ENABLED=false` 等）关闭 chat/excel/context/graph 与旧全量 MCP；`gateway` 模块路径判断支持 `/api/` |
| **解析格式（WP1）** | `parser-router.ts` 仅 `mineru`（PDF）、`plaintext`（txt/md）、`excel`（xlsx/csv，TS worker 写 `excel_sheets` 动态表且不切 passage）；Python worker `doc_worker_main.py` 仅 `mineru`/`plaintext` 两分支；其他格式 `markUnsupported` 直接 `parse_status='failed'`；`parserRouterManifest.configSchema.chain` 枚举仅 3 项 | 扩展路由与 MIME/扩展名表（docx/pptx/html/web/图片/视频/音频）；扩展 manifest chain 枚举与 `PARSERS`；Python 新增 doc-parser（Office）与 doc-reader（HTML）分支；图片/图表描述回填 IR `figure`/`chart` 块；音频 ASR 依赖 D7；新增多模态客户端（`packages/integrations`）与 `transform.multimodal` / `transform.asr` 插件（依赖 WP11 catalog）；Excel 是否进入切块按 D11 定 |
| **切块 v2（WP2）** | `CHUNKER_VERSION='v1'`，`MAX_CHUNK_TOKENS=512`，`ceil(chars/2)` 估算；按 heading 分节正确；**表格超长按行拆并重复表头**；`formula` 被并入普通文本 chunk，不单列；段落只有超过 512 token 才按句切（`chunker.ts` `splitTable`/`splitText`） | 新写 v2 规则：标题硬边界、表格整块（超长行拆按 N3）、公式单列、段落按句对齐；`CHUNKER_VERSION='v2'`；复用 `(version, chunker_version, section_no)` 并存键与重解析重建路径；补规则单测 |
| **Embedding（WP2/T1.5）** | `ModelGatewayService.maxBatch` 默认 64（options 可传但装配未传）；`PassageService.embedChunks` 一次提交全部 chunk 文本由网关内部分批；`reembed` 固定 64 一批；维度 1024 校验已有 | 新增 `EMBED_BATCH_SIZE`（默认 16）配置并透传到网关/补嵌；保持单条降级重试与维度校验；注意 `findReembedCandidates` 未按 `profile_id` 过滤是已知短板，本次顺手修 |
| **ES（WP3）** | 无 ES 客户端/映射/适配器/消费者/对账；`PassageSearchPort` 只有 PG 实现；无 `es_unavailable` 降级标记 | 新增 `packages/integrations` ES 客户端；`SearchPort` 关键词实现切 ES（PG 保留降级）；Outbox 消费者订阅 `passage.created/invalidated/index.switched/document.deleted` 写/删 ES（id=`chunk_id`）；失败走 jobs 重试/死信；对账巡检任务与指标；`es_unavailable` 降级标记；索引映射按 §6.3 |
| **多模态/媒体（WP4）** | 无多模态/ASR 客户端；IR 有 figure/chart 类型但无描述生成；chunker 对 figure 仅用 caption 或 `[figure]` | 多模态描述客户端与回填阶段；图片/视频关键帧/图表/音频分支；输出作为 IR 块参与切块；错误不阻塞整篇 |
| **检索增强（WP5）** | 模式仅 `fast`；`fuseRankings(rankings, k)` 等权 `Σ1/(k+rank)`，`RRF_K=60` 常量；无向量相似度阈值（`order by distance limit`）；检索 item 与 SQL 均无 `heading_path`；候选数 `clamp(topK*4,50,200)`；rerank 前 50 已有 | 新增 `semantic`/`exact`（替换或兼容 `fast/adaptive/agentic` 契约）；加权 RRF（0.7/0.3 可对调、k 可配）；向量阈值配置（仅候选 SQL 过滤，阈值不改融合/重排）；SQL 输出 `p.heading_path` 并加入 item/响应；`es_unavailable` 降级；更新 contracts 类型与检索路由 |
| **权限/归属（WP6）** | `resource_acl`/`role_bindings` 的 `subject_type` CHECK 仅 `user/group/service_account/api_key`；`PermissionService` 主体类型仅 user/api_key/service_account；`chunks` 的 `visibility/acl_read/acl_truncated` 列存在，但 `PostgresPassageRepository` 插入 chunk 不写 ACL 列（全部默认 `visibility='space'`、`acl_read='{}'`），检索仅靠 `deniedDocumentIds` + `acl_truncated` 回退；所有表无 `dept_id`；无统一 org/namespace/dept 过滤封装（只有图查询用的 `createPostgresReadFilter` 和检索自带过滤） | 迁移扩展主体 CHECK 为 `department/company` 并扩宽领域类型；新增"用户→部门链→公司"继承展开查询（复用 `departments.parent_id`、`employee_departments`）；文件级默认继承库级、单独收权才落 `resource_acl`；索引时计算并写入 chunk ACL（`acl_read` 用户、`acl_dept_read` 部门、`acl_org` 公司，`visibility='restricted'` 语义），检索 SQL 下推三列；`acl_truncated` fail-closed 保留；框架层统一过滤封装 + 越权回归用例 |
| **任务状态机/文档生命周期（WP7）** | `claim` 只领 job，不写 `parse_status='parsing'`；`ParseService.fail` 直接 `markFailed` + `jobs.fail`（终态），不 `retry`；`enqueueParse` 写死 `maxAttempts: 5`；JobRuntime 对 handler 抛异常有退避重试、租约回收/死信已实现；无 `reparse` 接口（仅 `POST /v3/documents/:id/versions` 新增版本）；无 `page_count/chunk_count/index_duration_ms` 列与写入；`content_hash` 去重仅 `findVersionByHash(document.id, hash)`（文档内），无 namespace 级查重；删除：`DELETE /v3/documents/:id` 软删并发 `document.deleted` → `passage-invalidate` 置 invalid；`purge` 物理删 versions→passages/chunks 级联 + evidences；`DELETE /v3/namespaces/:id` 归档 | claim 后回写 `parsing`；`fail` 按 `<3` 次走 `jobs.retry`（重试策略与 `maxAttempts` 对齐 3，N3 确认），并允许 `failed→parsed` 重置；新增 `reparse` 复用 addVersion/重新入队；落 `page_count/chunk_count/index_duration_ms`；新增 namespace 级指纹查重与复用（索引 `(namespace_id, content_hash)`）；删除/重解析时联动清理 chunk/vector/证据/ES；批量上传返回任务号 |
| **MCP（WP8）** | `createMcpTools()` 返回 26 个旧工具；无 `kb_list_forest/kb_upload/kb_search/kb_read_chunk/kb_locate`；`/v3/mcp` 与 `/v3/keapi/mcp` 都暴露全量工具 | 新增最小 5 工具定义与注册集（共用 `/api/*` 内部服务或现有 service），旧工具不对外暴露；`kb_read_chunk`/`kb_locate` 基于 chunk→passage→evidence→storageUri；上传形态 N3 定契约；响应补页码与 `headingPath` |
| **审计（WP9）** | 仅 `document-service.ts`、`upload-service.ts` 写审计；namespace/成员/授权/检索/重解析等未写；无审计查询/导出接口；`audit_logs` 无 `dept_id` | 补 `dept_id`；拓展写路径（建库/归档/上传/删除/重解析/授权/检索敏感访问）与业务同事务；审计查询/导出接口（若 M3 需要） |
| **插件契约与门控（WP11/§7.2）** | `PluginKind` 单值、无 `capability`；`PluginManifest` 无 `key/kinds[]/resourceTypes/ui/defaultEnabled`；`PluginRegistry` 混装 manifest+handler；API 进程注册空 handler；无 `PluginCatalog`/`validate.ts`/`PluginGate`/`plugin` 模块/`namespace_plugins`；`profile.ts` 用 `manifest.kind !== stage.kind` 单值校验；**只有 3 个阶段 manifest**，其余"插件"实际是模块功能或 source connector 类 | 改契约 `key + kinds[]`、校验器；拆 `PluginCatalog`（API）/`PluginRegistry`（Worker）；注册键 `key@version`；新增迁移与 `plugin` 模块、`GET/PUT /v3/namespaces/:id/plugins`；`NamespacePluginGate` 注入写路径（停用 409 `plugin_disabled`、读可用）；`profile.ts` 改 `manifest.kinds.includes(stage.kind)`；为内置能力补 manifest（范围需按 §4 修正后再定）；事件登记 outbox；3 个既有 manifest 回归 |

## 4. 二开方案底稿需修正 / 补充确认的点

| # | 方案位置 | 方案写法 | 仓库实际 | 建议 |
|---|---|---|---|---|
| 1 | §7.2.3 插件清单表 | `source.file/manual/web/api/business_record`、`source.database`、`document.tags/qa/excel`、`retrieval.lexicon`、`processing.workflow`、`semantic.graph` 标"已有" | 这些是 `source` 模块的连接器（`packages/integrations/src/source-connectors/`）、普通模块功能或路由；**不是 PluginManifest**。仓库只有 `parser-router`、`passage.index`、`passage.publish` 3 个 manifest | N4 前明确 WP11 的"内置插件清单"范围：若要把上述能力纳入插件目录，需为每个能力补 manifest + catalog 注册，工作量计入 T1.9；否则表格改为"模块已有，manifest 后续补齐"并把 capability/source 插件移出本期验收 |
| 2 | §1.3 #5 / §4.3 / §6.2 | 表述为已有 `chunks.acl_read/visibility/acl_truncated` 下推 | 列与检索 SQL 谓词已有，但**写入端从未计算/写入受限 ACL**：`PostgresPassageRepository` 插 chunk 不设这些列，全部默认 `visibility='space'`、`acl_read='{}'`；当前只有文档显式 deny 列表和 `acl_truncated` 回退 | 方案中明确 WP6 新增"索引时 ACL 计算写入"任务；T1.2/WP6 增加 chunk ACL 写入单测与越权回归基线 |
| 3 | §6.2 迁移脚本 + `migration-spec.md` | 迁移脚本里建 GIN 索引（`chunks` 新 ACL 列 GIN、`document_versions` 查重索引） | `migration-spec.md` 要求"大表先 `CREATE INDEX CONCURRENTLY`，单独事务，不能与其它语句混在一个脚本里"；但 `migrate.ts` 每个脚本在**单个事务**执行，PG 不允许事务内 `CONCURRENTLY` | T1.1 前定口径：沿用现有脚本做法（脚本内普通 `CREATE INDEX`，当前数据量可接受）并同步修订规范，或在执行器支持 `CONCURRENTLY` 脚本（需要改 `migrate.ts`）。不要只按规范写导致启动失败 |
| 4 | §6.2 迁移编号 | `v3.2_0005`–`v3.2_0008`；插件 §7.2.6 为 `v3.3_0001` | 迁移按文件名 `localeCompare(numeric)` 排序，已应用记录按文件名校验 checksum；若先应用 `v3.3_0001` 后再补 `v3.2_000x`，会出现编号倒挂、顺序失控 | 建议在 T1.1 一次性落定 `v3.2_0005`–`v3.2_0008`，再把 `v3.3_0001` 排在其后；避免在 `v3.3_*` 之后再新增 `v3.2_*` 脚本 |
| 5 | §6.2 可选迁移 | `v3.2_0008__create_search_reconcile.sql` | 当前 `jobs`/`outbox_events`/`event_consumer_inbox` 已具备重试、死信、幂等与消费者状态能力，暂时无需新表 | 初始实现不建表：投影重试复用 `jobs`，对账水位可放 `jobs.payload`/指标；确需断点表时再单开迁移 |
| 6 | §6.1 namespaces 列清单 | 列了 `public_scope` 等 | 表另有 `created_at/updated_at`，无 `metadata`；`dept_id` 不存在，需新增 | 字段定义按 §5 补表清单落 |

## 5. 补表 / 迁移清单（N2 核定版）

> 规则遵循 `docs/contributing/migration-spec.md`：forward-only、只增不改、Expand → Migrate → Contract；加列先 nullable/带默认；枚举只追加。

| 建议脚本 | 对象 | 变更 | N2 核对备注 |
|---|---|---|---|
| `v3.2_0005__add_kb_attribution.sql` | `namespaces` | `ADD COLUMN dept_id bigint`（nullable，建议 `REFERENCES departments(id) ON DELETE SET NULL` + 索引） | 归属部门；回填可按 `created_by` 关联 `employees`/`employee_departments(is_primary)`，历史无归属保持 NULL |
| 同上 | `documents` | `ADD COLUMN dept_id bigint`（nullable） | 文档归属部门；子表经父外键继承不重复存 |
| 同上 | `audit_logs` | `ADD COLUMN dept_id bigint`（nullable） | 审计三维归属补齐 |
| 同上 | `document_versions` | `ADD COLUMN page_count int`、`chunk_count int`、`index_duration_ms int`（建议 nullable 或 `DEFAULT 0`） | 现有表无统计列；`parse_error/index_error` 已有 |
| 同上 | `document_versions` | `CREATE INDEX idx_document_versions_ns_hash ON document_versions(namespace_id, content_hash)` | 支撑命名空间级指纹查重；非唯一（允许重复上传复用，不阻止历史版本）；注意 §4 #3 的 CONCURRENTLY 口径 |
| `v3.2_0006__expand_acl_subjects.sql` | `resource_acl` / `role_bindings` | DROP 原 CHECK `ck_resource_acl_subject_type` / `ck_role_bindings_subject_type`，重建为追加 `'department'`、`'company'` 的 CHECK | 枚举只追加；`role_bindings` 现有 CHECK 名为 `ck_role_bindings_subject_type`（`v3.0_0003`） |
| 同上 | `chunks` | `ADD COLUMN acl_dept_read bigint[] NOT NULL DEFAULT '{}'`、`ADD COLUMN acl_org boolean NOT NULL DEFAULT FALSE`；为两列建索引（`acl_dept_read` GIN；`acl_org` 可用部分索引 `WHERE acl_org`) | 避免 user/dept/org id 混在现有 `acl_read bigint[]` 冲突；`visibility` CHECK 仍为 `space/restricted`，需要明确 `restricted` 语义与 `acl_truncated` 回退规则 |
| `v3.2_0007__add_vector_metadata.sql`（可选） | `chunk_vectors` | `ADD COLUMN model_name varchar(128)`、`ADD COLUMN dimensions int`；按 `model_profiles` 回填后新写入带值 | D7 建议；不影响主检索逻辑 |
| `v3.2_0008__...`（可选） | — | 初始**不建表**：投影重试复用 `jobs`，对账结果出指标/健康检查；确需断点再建表（须带 `org_id/namespace_id/public_id` 与 `(namespace_id,status)` 索引） | 见 §4 #5 |
| `v3.3_0001__create_namespace_plugins.sql`（WP11，T1.9） | 新表 `namespace_plugins` | 按插件计划 DDL：`id/public_id/org_id/namespace_id/plugin_key/plugin_version/enabled/config/config_hash/status/created_by/created_at/updated_at`，`uk_public_id`、`uk(namespace_id, plugin_key)`、`idx(namespace_id, status)` | 新表须带 `org_id/namespace_id` + `(namespace_id,status)`；排在 `v3.2_0008` 之后；若 N4 决定只做代码内注册（§7.2.7 缩项），此脚本可取消 |

**明确不需要新增的表**：Forest/File/Chunk/Vector/Task/Grant/Audit 主表均复用现有 `namespaces/documents+document_versions/passages+chunks/chunk_vectors/jobs/resource_acl/audit_logs`；chunk 级不建授权表；不建独立 `embedding_profiles` 表；不为 NATS/ES 建业务表；ES 只新增索引映射（非 SQL 表）。

## 6. 关键核对证据（文件索引）

- 迁移与 Schema：`database/migrations/v3.0_0003__create_authz.sql`、`v3.0_0004__create_jobs_events.sql`、`v3.0_0006__create_documents.sql`、`v3.0_0009__create_passages.sql`、`v3.2_0003__expand_namespace.sql`、`v3.2_0004__contract_namespace.sql`
- 迁移执行器与规范：`packages/framework/src/db/migrate.ts`、`docs/contributing/migration-spec.md`
- 解析：`packages/modules/processing/src/domain/parser-router.ts`、`packages/modules/processing/src/application/parse-service.ts`、`packages/modules/processing/src/infrastructure/postgres-processing.repository.ts`、`backend/workers/pipeline/doc_worker_main.py`
- 切块/向量：`packages/modules/passage/src/application/chunker.ts`、`packages/modules/passage/src/domain/passage.ts`、`packages/modules/passage/src/application/passage-service.ts`、`packages/modules/passage/src/infrastructure/postgres-passage.repository.ts`
- 检索：`packages/modules/retrieval/src/application/retrieval-service.ts`、`packages/modules/retrieval/src/domain/rrf.ts`、`packages/modules/retrieval/src/domain/retrieval.ts`、`packages/modules/passage/src/infrastructure/postgres-passage-search.ts`
- 权限/归属：`packages/modules/permission/src/application/permission-service.ts`、`packages/modules/permission/src/retrieval-acl.ts`、`packages/modules/permission/src/infrastructure/postgres-read-filter.ts`、`packages/modules/tenancy/src/interfaces/tenancy.routes.ts`、`packages/modules/tenancy/src/application/department-service.ts`
- 插件/流水线：`packages/framework/src/plugins/types.ts`、`packages/framework/src/plugins/registry.ts`、`backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts`、`packages/modules/pipeline/src/domain/profile.ts`
- MCP / 网关 / 门面：`backend/corekg/src/mcp/{module,server,client}.ts`、`packages/contracts/sdk/src/mcp.ts`、`packages/modules/gateway/src/module.ts`、`backend/corekg/src/legacy/routes.ts`
- 审计：`database/migrations/v3.0_0001__create_core.sql`、`packages/framework/src/audit/audit-log.ts`
