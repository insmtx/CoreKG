# 知识库底座二次开发方案与开发节点

- 版本：V1.0（基于《知识库底座二开方案（V0.2 对齐稿）》对齐，正文标题仍为 V0.1）
- 日期：2026-12-16
- 状态：方案对齐稿（可作为 N2 差异清单与 N3/N4 评审底稿）
- 输入：
  - 对齐稿：`C:\Users\Administrator\Desktop\知识库\知识库底座二开方案（V0.2 对齐稿）.docx`
  - 仓库代码导览：`docs/plans/2026-12-16-rag-knowledge-base-module-overview.md`
  - 仓库设计：`AGENTS.md`、`docs/V3_技术栈.md`、`docs/design/V3_0_模块索引.md`、`docs/design/V3_2.*`、`docs/design/V3_0_命名空间与插件架构.md`
- 约定：本文默认以**当前活跃的 V3 TypeScript 代码**为二开落点。对齐稿中"Go / kb-api / kb-pipeline / Forest"等表述来自旧 Go 基线（`V2/`，2026-12-02 已冻结），差异与决策见 §2。
- 变更（2026-12-17）：新增 §7.2 插件与卡槽落地口径，配套新增 WP11、M1/T1.9；D14 由"本次不启用插件配置面"改为"契约与门控落地、只挂内置插件"；§1.2 插件化表述同步修正。
- 变更（2026-12-25，处理链单一化取代本稿相关口径）：pipeline 已成为**唯一入库链路**，`PIPELINE_ENABLED` 开关与旧事件驱动固定链路（`document.parsed → passage-index`）已删除；`/v3/processing-profiles`、`/v3/pipeline-runs` 为现行内部接口（含 purpose/Artifact 契约、staged/原子发布、attempts/重试），Workflows 调试页常驻；处理链相关插件门控（`processing.workflow`、阶段插件、`parser.*`、`chunker.*`）与空壳 manifest（`processing.workflow`、`transform.multimodal/asr`、`chunker.*`）已删除，多模态/ASR 能力由 parser 内部实现。本稿中"保持 `PIPELINE_ENABLED=false`/不开放 profile/run/处理链门控"等处置为历史决策，凡标注"2026-12-25 已取代"处不再代表现行行为；现行设计见 `docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`。

---

## 0. 结论摘要

1. **业务范围与接口口径完全采纳对齐稿**：底座只做"取回证据"；不做图谱、AI 写作、工作流编排、独立问答产品；对外只提供 REST（`/api/*`）与 MCP（5 个最小工具）。
2. **落点建议采用 V3 TypeScript，而不是 fork V2 Go**：仓库 `AGENTS.md` 已规定 `V2/` 只读、新代码只进 `backend/` `packages/` `database/`；V3 已具备任务表/租约、Outbox、权限下推、证据、切块、pgvector 检索、模型网关等主干能力，二次开发的净增量远小于在 V2 上重做。
3. **对齐稿要求与 V3 现状有 8 个必须对齐的差异点（§1.3）**：其中改动量最大的是 **ES 全文 + PG 向量的双路分职**、**部门/公司级授权继承**、**三维归属字段与统一过滤**、**解析格式扩展**、**切块规则 v2**、**加权 RRF 与检索模式**、**MCP 最小 5 工具**、**Chat/图谱/流水线配置面下线或门控**。
4. **节点沿用对齐稿日期**：方案阶段 N1–N5（12/16–12/23），准备期 12/24–12/31，开发 2027-01-01 启动，M1（1–3 周）→ M2（4–6 周）→ M3（7–9 周），计划 2027-03-04 完成整体验收。详见 §10。

---

## 1. 范围与边界

### 1.1 本次交付

一个可被上层业务调用的知识库底座，通过 REST 与 MCP 对外提供服务，不直接面向最终用户页面：

- **知识库管理**：建库、删库（归档）、改可见范围；库级、文件级授权。
- **文档接入**：上传（批量）、删除、重新解析；支持 PDF、Word、PPT、Excel、图片、视频；音频在 M2/M3 补齐。
- **解析与切块**：Python 解析服务产出结构化内容，TS 侧完成切块、向量化、入库；ES 写全文，PG 写向量与业务数据。
- **检索**：语义（PG 向量）+ 关键词（ES 全文）双路召回，加权倒数排名融合，Rerank 重排，返回**页码 + 标题路径**的片段。
- **权限与审计**：库级、文件级授权（主体支持人员/部门/公司并支持继承）；业务数据留存公司、部门、人员三维归属；操作审计落库。
- **两种出口**：REST 与 MCP 共用内部同一套应用服务，不做两套实现。

### 1.2 明确不做（V3 对应处置）

| 对齐稿不做项 | V3 现状 | 本次处置 |
|---|---|---|
| 不做工作流编排（无画布/节点/条件分支，链路固定代码路径、不进配置） | 有 `pipeline` 模块（Processing Profile / Run / Step / 插件，`PIPELINE_ENABLED` 默认关闭）；2026-12-15 起另有插件化计划 | **保持 `PIPELINE_ENABLED=false`**，沿用默认事件驱动固定链路；不开放 `/v3/processing-profiles`、`/v3/pipeline-runs`；插件**契约与 Namespace 门控**按 §7.2 落地（只挂内置插件、不做市场/动态加载），但落地的是资源挂载与启停口径，不是编排配置面（见 §11 D14）（2026-12-25 已取代：pipeline 唯一入库链路，开关删除，profile/run 为现行内部接口，见顶部变更注） |
| 不做知识图谱 | 有 `semantic` / `extraction` / `curation` 模块与 `backend/insgraph` | **不部署 `insgraph`、不暴露图谱路由/工具**；`semantic`/`extraction`/`curation` 不在本次交付与验收范围；现有代码可保留但不启用（是否物理删除由架构决策另行评估，避免破坏仓库模块索引） |
| 不做 AI 写作 | V3 无 | 无动作 |
| 不做独立 RAG 问答产品，不对外暴露 Chat（只做取回证据） | 有 `chat` 模块与 `/v3/chat/*`、`/v3/chat/completions` | **对外不开放 Chat**：网关/启动开关关闭 chat 路由（或仅内部保留、不纳入 MCP 工具清单与验收）；底座对外只保留检索、上下文可选、片段/证据 |
| 不做物理隔离式多租户 | 已有 `org_id` + `namespace_id` 逻辑隔离 | 沿用逻辑隔离；补"公司/部门/人员"三维归属字段与统一过滤封装（§2 D5/D6） |

### 1.3 方案 vs 仓库现状差异清单（N2 核对底稿）

| # | 对齐稿表述 | 仓库现状（V3） | 差异/动作 |
|---|---|---|---|
| 1 | `kb-api` / `kb-pipeline` 为 Go 自研；准备期要 Fork 仓库、Go 版本升级与公共依赖回归 | V3 为 TypeScript + Fastify + Kysely；`V2/` Go 已冻结只读 | **决策 D1**：默认落 V3 TS；服务名映射为 `backend/corekg` + `backend/workers/ts`（§3.1） |
| 2 | 知识库/文档命名为 Forest / File，接口 `/api/forest`、`/api/file` | V3 领域对象为 `namespace` / `document`+`document_version`；旧 `forest` 只通过 `legacy` 路由与 `id_mappings` 映射 | 对外提供 `/api/*` 兼容门面并映射到 V3 服务（§2 D2、§5）；内部不新造两套表 |
| 3 | NATS 写入库任务消息 | V3 v1 用 `jobs` 表 + 租约 + Outbox；NATS 属下一阶段适配器 | **决策 D3**：任务表为权威；NATS 作为可选唤醒/事件适配器，不阻塞 M1（§2 D3） |
| 4 | ES 只做全文与过滤，PG 只做向量与业务；双写先 PG 后 ES | V3 仅 PG（`tsvector` + `pg_trgm` + `pgvector`），无 ES 适配器；`SearchPort` 已预留可替换 | 新增 ES 适配器 + Outbox 投影 + 对账 + 降级回 PG（§2 D4、§7 WP3） |
| 5 | 授权表主体含人员/部门/公司，支持继承；chunk 级不建表，检索期过滤 | 已有 `resource_acl`（主体仅 user/group/service_account/api_key）、`role_bindings`、`policy_rules`；`chunks.acl_read/visibility/acl_truncated` 列与检索 SQL 谓词已存在，但**写入端从未计算/写入受限 ACL**（全部落默认 `visibility='space'`、`acl_read='{}'`，当前仅靠文档 deny 列表与 `acl_truncated` 回退） | 扩展主体类型 + 部门/公司继承展开 + chunk ACL 列扩展（§2 D5、§6），并新增**索引时 ACL 计算写入**（WP6 新增实现，不是纯复用） |
| 6 | 所有业务表带公司、部门、人员三维归属；数据访问层统一封装 | 业务表有 `org_id`、`created_by`（人员），**缺部门归属**；无统一 filter 封装 | 增加 `dept_id` 等归属列 + 框架层统一接入 + 越权回归测试（§2 D6、§7 WP6） |
| 7 | Vector 表含模型名、维度；换模型需重建全量 | `chunk_vectors(chunk_id, profile_id, embedding vector(1024))`，模型名/维度在 `model_profiles`；`chunks.profile_id` 绑定 | 复用现有结构，检索强制校验 profile 一致；可增模型/维度快照列（§2 D7） |
| 8 | 解析支持 PDF/Word/PPT/Excel/图片/视频，音频 M2 补；`doc-parser` + `doc-reader` | 仅 PDF（MinerU）、txt/md、xlsx/csv；无 Word/PPT/图片/视频/音频/多模态 | 解析路由与 Python worker 扩展（§7 WP1、WP4）；补齐缺失服务确认（ASR 未在 11 服务清单，§11 D7） |
| 9 | 切块规则：标题硬边界、表格整块、公式单列、段落按句对齐 | `chunker v1`：按 heading 分节，但表格超长按行拆（重复表头）、公式含入文本、仅超长段落按句切 | 新写 `chunker v2` 并升 `CHUNKER_VERSION`，提供重解析重建（§7 WP2） |
| 10 | 检索：语义优先/精确优先模式，RRF 权重 0.7/0.3 可对调，向量阈值只卡候选 | `retrieval` 仅 fast；RRF k=60 无权重；无向量阈值；返回体无 `heading_path` | 新增 `semantic|exact` 检索模式、加权 RRF、向量阈值、结果补标题路径（§7 WP5） |
| 11 | 对外只提供 5 个 MCP 工具：`kb_list_forest`/`kb_upload`/`kb_search`/`kb_read_chunk`/`kb_locate` | 已有 26 个 MCP 工具（`list_forest`、`upload_file`、`search`、`get_file_chunks`、`preview_file_url` 等），无 `kb_*` 命名 | 新增最小 5 工具注册集（可在现 SDK 上包装/裁剪），旧工具不对外暴露（§7 WP8） |
| 12 | 接口为 `/api/forest`、`/api/file`、`/api/search`、`/api/grant` | 现有 `/v3/*` 与 legacy `/v3/keapi.*` | 新增 `/api/*` 路由门面（§5）；`/v3/*` 保留给内部/管理端，不对外文档化 |
| 13 | 任务状态含"解析中 + 认领人 + 租约到期"；重试 <3 次可重新认领 | `jobs` 已有认领/租约/重试/幂等；但 `parse_status='parsing'` 从未写入，解析失败直接终态不重试 | 补状态写入与可重试策略（§7 WP7）；任务字段直接映射为 Task |
| 14 | 文档记录含页数、块数、耗时；内容指纹全局去重 | `document_versions.content_hash` 已有，但去重仅按文档内唯一；无页数/块数/耗时列 | 新增统计列 + 命名空间级指纹查重复用（§6） |
| 15 | 服务清单 11 个（含 NATS、ES） | V3 进程更少（API、TS worker、Python worker、WEB）；ES/NATS/Redis 容器存在但默认不启动 | 运维申请仍按对齐稿 11 项口径提交；进程映射见 §3.1 |

---

## 2. 关键技术决策

| 编号 | 决策项 | 建议结论 | 理由与影响 |
|---|---|---|---|
| **D1** | 二开基线：V3 TS 还是 V2 Go fork | **落 V3 TypeScript** | V3 已是活代码且仓库规范约束新代码只进 V3；V2 冻结且缺 vendor/本地补丁，在 V2 上重做权限/任务/证据/检索等于重写。若评审坚持 Go，则所有任务包按 V2 仓库重估（工作量、风险显著上升），需在 N4 前定稿 |
| **D2** | Forest/File 命名与接口 | 对外 `/api/forest`、`/api/file` 兼容门面；内部沿用 `namespace` / `document`+`document_version` | 不另造表，避免两套模型并存；`forest_id` 对外可用 `public_id`（推荐）或 `id_mappings(legacy_type='forest')` 映射旧数字 id，N3 定接口字段 |
| **D3** | 消息通道 | `jobs` 表 + 租约为唯一权威；Outbox 驱动异步；NATS 仅作为可选唤醒/集成事件适配器（若运维已提供 NATS 且团队要求，则包装 `MessageBus` 实现，消费仍以任务表租约为准） | 避免 M1 被中间件阻塞；任务表已具备认领、租约回收、幂等、重试、dead letter；兼容"11 个服务"口径 |
| **D4** | ES 与 pgvector 分工 | ES 只存 chunk 全文 + 过滤字段（不做向量）；PG 只存向量与业务数据；应用层加权 RRF（语义 0.7 / 全文 0.3，精确模式对调）；向量阈值只卡候选；先 PG 后 ES，Outbox 补偿 + 巡检对账 | 避免 ES 内部混合打分压制语义；两路各用强项；写路径最终一致，ES 不可用时降级回 PG `tsvector/pg_trgm` 关键词并标注 `es_unavailable` |
| **D5** | 权限模型 | 授权对象 = 知识库（namespace）与文件（document），同一张 `resource_acl`；主体扩展为公司/部门/人员并支持继承展开；chunk 级不建授权表，索引时计算 ACL 列并在检索 SQL 下推；`acl_truncated` 保留回退校验 | 三级中前两级是授权对象、第三级是过滤时机；`chunks.acl_read bigint[]` 不同主体类型 id 会冲突，需拆分列或编码（§6） |
| **D6** | 多租户与归属 | 逻辑隔离：命名空间/文档/审计补齐公司（org_id）、部门（dept_id）、人员（created_by）三维归属；子表经父外键继承不重复存；数据访问层统一封装 org/namespace/dept 过滤，禁止业务手写 | 对齐稿要求"漏一处就是越权"，需框架层统一入口 + 自动化越权查询回归用例 |
| **D7** | 向量表与模型一致性 | 复用 `chunk_vectors` + `model_profiles(scene='embedding', is_primary)`；检索按 `chunks.profile_id = 当前主 profile` 过滤；建议给 `chunk_vectors` 加 `model_name`/`dimensions` 快照列便于审计与排障 | 向量固定 1024 维；换模型需新建 profile 并全量重嵌，禁止新旧向量混算 |
| **D8** | 切块规则 | 新写 `chunker v2`：标题硬边界、表格整块（超长时按 N3 确认是否允许行拆）、公式单列、段落按句对齐；`CHUNKER_VERSION='v2'`；重解析接口用新版本重建 | 同输入确定性输出；表结构已有 `chunker_version` 唯一键，可直接并用/切换 |

---

## 3. 目标架构

### 3.1 服务清单（对齐稿 11 项 → V3 落点）

| # | 对齐稿服务 | 职责 | 来源 | V3 落点 |
|---|---|---|---|---|
| 1 | kb-api（Go） | 对外接口、权限校验、知识库与文档管理 | 自研 | `backend/corekg`（Fastify）+ `packages/modules/{tenancy,document,retrieval,permission,evidence}` + 新增 `/api/*` 门面 |
| 2 | kb-pipeline（Go） | 任务消费、流程编排、切块、写入 | 自研 | `backend/workers/ts` + `packages/modules/{pipeline,document,processing,passage}`（`PIPELINE_ENABLED=false`，走事件驱动固定链路）（2026-12-25 已取代：pipeline 唯一入库链路，无开关） |
| 3 | doc-parser（Python） | MinerU 版面分析，PDF 与 Office 转结构化 | 复用 | `backend/workers/pipeline`（现有 `mineru` 分支；扩展 Office 路由与外部服务调用） |
| 4 | doc-reader（Python） | 纯文本与网页类格式轻量解析 | 复用 | 同上（现有 `plaintext` 分支；扩展 HTML/Web 解析） |
| 5 | 多模态模型服务 | 图片与图表理解，产出描述文本 | 公共资源 | **新增**：`packages/integrations` 多模态客户端 + `processing` 图片描述回填阶段；密钥走 `MODEL_*`/网关配置 |
| 6 | embedding 服务 | 文本向量化，1024 维 | 公共资源 | `model-gateway`（OpenAI 兼容 `/embeddings`）；批大小改为 10–20 可配 |
| 7 | rerank 服务 | 候选片段重排 | 公共资源 | `model-gateway`（OpenAI 兼容 `/rerank`） |
| 8 | 密函对象存储 | 原始文件与解析产物存储 | 公共资源 | `ObjectStoragePort`（`packages/integrations/src/object-storage`）；N2 确认是否 S3 兼容或新增密函适配器 |
| 9 | PostgreSQL + pgvector | 元数据、权限、任务、向量 | 公共资源 | 现有 `pgvector/pgvector:pg16`（需 `vector`、`pg_trgm`） |
| 10 | Elasticsearch | 全文检索与元数据过滤 | 公共资源 | **新增**：`packages/integrations` ES 客户端 + 索引映射 + 投影/对账；`SearchPort` 扩展关键词实现 |
| 11 | NATS | 入库任务消息 | 公共资源 | 可选适配器（D3）；M1 不依赖 |

> 运维资源申请按对齐稿 11 项提交；其中 1/2/3/4 为自研/复用进程（V3 中 1+2 为两个 TS 进程，3+4 为同一 Python worker 两个解析分支），5–11 为公共资源/中间件。

### 3.2 逻辑架构

```mermaid
flowchart LR
  UP["上层业务系统 / Agent"] -->|REST /api/*| API["kb-api（backend/corekg）"]
  UP -->|MCP 5 tools| MCP["MCP Server（最小工具集）"]
  MCP --> API
  API --> AUTH["permission / tenancy 权限与归属"]
  API --> SVC["document / retrieval / evidence 应用服务"]
  SVC --> PG[("PostgreSQL + pgvector\n业务/权限/任务/向量")]
  API --> OUTBOX[("outbox_events")]
  OUTBOX --> WORKER["kb-pipeline（backend/workers/ts）"]
  WORKER --> PY["doc-parser / doc-reader（Python worker）"]
  PY --> OBJ[("密函对象存储 / S3")]
  WORKER --> MG["模型网关 embedding / rerank"]
  WORKER --> ES[("Elasticsearch\n全文 + 过滤字段")]
  API --> ES
  WORKER --> MM["多模态模型服务"]
  WORKER --> PG
```

---

## 4. 核心流程设计

### 4.1 入库流程（九步）与改造点

| 步骤 | 对齐稿要求 | V3 现状 | 改造点 |
|---|---|---|---|
| 1 | 上层上传，kb-api 校验类型/大小，原文写对象存储，返回文件地址 | `POST /v3/documents` multipart，写对象存储 + 元数据；无扩展名/大小白名单（仅全局 1GiB） | `/api/forest/:id/file` 支持**批量**；按支持格式白名单校验；返回任务号 + 文档号 + 文件地址 |
| 2 | 落文档记录（待解析）+ 写任务 + 投消息 | documents/versions + jobs + outbox 已有；解析任务由 `enqueueParse` 提交 | 统一经 `/api` 门面触发；NATS 可选（D3） |
| 3 | kb-pipeline 消费、认领任务、置"解析中"、写认领人/租约 | jobs.claim 有 `locked_by/lease_expires_at`；**`parse_status='parsing'` 从未写入** | claim 后回写 `parse_status='parsing'`；租约回收策略保留；失败重试上限 3 次（对齐稿口径，与现有 `max_attempts=5` 取齐为 3，N3 确认） |
| 4 | 调 doc-parser 解析（PDF 走 MinerU，产出阅读顺序结构化块） | Python worker 轮询 claim + 下载原文 + 调 MinerU + 回传 IR | 扩展 parser 路由：Word/PPT → doc-parser；HTML/Web → doc-reader；Excel → 表格解析进入切块（与现有动态表方案对齐，N3 确认是否保留表格问答）；视频/图片新增分支 |
| 5 | 图片/图表交多模态模型产出描述，回填对应块 | 无 | Python 回传 IR 后（或调用多模态后）对 `figure`/`chart` 块回填描述文本；模型故障时保留原文并标记，不阻塞整篇 |
| 6 | 切块：标题硬边界、表格整块、公式单列、段落按句对齐 | `chunker v1`（表格行拆、公式并入文本、仅超长句切） | WP2 实现 `chunker v2`，`CHUNKER_VERSION='v2'`；重解析可重建 |
| 7 | 批量 embedding（每批 10–20） | 网关 `maxBatch=64` | 改为可配批大小，默认 16；保留失败逐条降级；维度校验 1024 |
| 8 | 双写入库：先 PG 写 chunk + 向量，再 ES 写全文 + 过滤字段；ES 失败进重试 | 仅 PG（chunks + chunk_vectors + passages + evidences） | 事务落 PG 并写 Outbox → ES 投影消费者写入 + 失败重试 + 巡检对账；ES 失败不阻断 PG、不标失败（标记 `es_sync_pending`，重试） |
| 9 | 文档状态置可检索；记录 chunk 数/页数/耗时；任务完成释放租约 | `index_status='indexed'`、`switchCurrentVersion` 已有；**无页数/块数/耗时列** | 迁移增加 `page_count`/`chunk_count`/`index_duration_ms` 等；在 `buildVersion` 落值；接口 `/api/file/:id` 返回 |
| 失败 | 失败置任务失败写错误；重试 <3 次可重新认领；租约到期可抢占 | 解析 fail 直接终态、不重试；租约回收已有 | 改造 `ParseService.fail` 走 `jobs.retry`（<3 次）；`markFailed` 允许重试中间态；补"重新解析"接口 |

### 4.2 检索流程

```
POST /api/search {forest_id(s), query, top_k, mode: semantic|exact}
  1. 鉴权与可见范围：先算可见库集合 + 文件级 deny/allow（含部门/公司继承展开），无权限直接拒绝，不进检索
  2. 文本向量化（主 embedding profile，1024 维）；保留原始 query 给关键词路
  3. 并发两路召回：
     - PG 向量：按余弦相似度阈值过滤 → 取前 50（阈值只在这里卡）
     - ES 全文：按相关度（BM25 等）取前 50，带过滤字段（org/namespace/document/status/ACL）
  4. 应用层加权倒数排名融合：
       semantic 模式：0.7 × 1/(k+rank_sem) + 0.3 × 1/(k+rank_kw)
       exact    模式：0.3 × 1/(k+rank_sem) + 0.7 × 1/(k+rank_kw)
     （k 默认 60，可按配置；同 Passage 多 chunk 取最高，保持 V3 现有聚合规则）
  5. 融合后取前若干送 Rerank 重排，按重排取前 K（top_k）；融合与重排不再二次卡阈值
  6. 拼装输出：片段文本、页码（pageStart/pageEnd）、标题路径（headingPath）、文档/版本标识、证据可选
  降级：ES 不可用 → 回退 PG 关键词（tsvector/pg_trgm）并标 es_unavailable；
        rerank 不可用 → 保留融合顺序；向量不可用 → 仅关键词路；全失败 503
```

关键参数：两路各取 50；`topK` 默认 10；RRF k=60；权重 0.7/0.3 可配置；向量阈值可配置（取值在 M2 检索效果验收时校准）；`statement_timeout` 维持 2s。

### 4.3 权限过滤顺序

1. **先算可见库集合**：请求库逐个 `check(read, namespace)`，拒绝的进 `skipped_spaces`；无任何可见库返回空结果。
2. **文件级**：同一 `resource_acl` 中 `resource_type='document'`；默认继承库权限，只在单独收权/放权时落记录；显式 deny 的文档进入 `denied_document_ids` 下推 SQL。
3. **chunk 级不建授权表**：索引时把文档/库 ACL 计算为 chunk 的 ACL 列（现状这些列已建但写入端未计算/落值，需在 WP6 新增实现）；检索 SQL 谓词下推 `visibility='space' OR acl_read && subjects`（扩展部门/公司列）；`acl_truncated=true` 的候选取回后逐文档 `check`（fail closed）。
4. **禁止先取后滤**：先检索再过滤会导致返回条数不稳定且浪费算力，任何路径（含计数/聚合）都不得例外。

### 4.4 双写一致性与对账

- **权威顺序**：单事务写 PG（passages/chunks/chunk_vectors/evidence）+ Outbox（`passage.created` / `index.switched` / `passage.invalidated`）→ 投影消费者写 ES。
- **幂等**：ES 文档 id 用 `chunk_id`（或 `namespace:chunk_id`），`create/update` 幂等；版本切换/失效时按 document/version 删除旧文档。
- **失败重试**：投影失败进 jobs 重试（指数退避，达到上限告警 + dead letter）；不阻塞文档状态置 `indexed`。
- **巡检对账**：定时任务比对 PG 当前版本 chunk 数与 ES 文档数/摘要哈希（可按 namespace 抽样），差异修复并记录指标；对账结果暴露到可观测/健康检查。
- **降级**：ES 不可用时检索关键词路回退 PG（标注 `es_unavailable`）；ES 恢复后追平。

---

## 5. 对外接口交付清单

### 5.1 REST（对外统一 `/api/*`）

| 方法 | 路径 | 说明 | V3 能力映射 |
|---|---|---|---|
| POST | `/api/forest` | 建库，写归属信息与可见范围 | 复用 namespaces 服务（新增 `/api` 门面与归属字段） |
| GET | `/api/forest` | 列库，按调用方可见范围过滤 | 列表 + 权限过滤（`visible`） |
| PATCH | `/api/forest/:id` | 改名、改可见范围、改状态 | namespace 更新/归档 |
| DELETE | `/api/forest/:id` | 归档，不物理删除，保留审计 | namespace 归档（status=archived）+ 审计 |
| POST | `/api/forest/:id/file` | 上传文档，支持批量，返回任务号 | documents create + 解析入队（复用 `DocumentService`） |
| GET | `/api/file/:id` | 查解析状态、页数、块数、错误信息 | document + document_version（补统计字段） |
| DELETE | `/api/file/:id` | 删除文档，级联清理块与向量 | document 删除（级联 chunk/vector/ES/evidence 失效） |
| POST | `/api/file/:id/reparse` | 重新解析（换切块规则后重跑） | 复用 addVersion/重新入队 + 内部重建索引 |
| GET | `/api/file/:id/chunk` | 分页查看块，供人工核验切块质量 | chunks + passages 分页（返回序号、文本、标题路径、页码） |
| POST | `/api/search` | 检索（库、查询、条数、模式） | retrieval（新增 semantic/exact + 加权融合 + ES） |
| POST | `/api/grant` | 授权（主体人员/部门，资源库/文件） | resource_acl 扩展主体类型 + 继承 |

> 返回结构（public_id / forest_id 形态、错误码、分页游标）在 N3 补字段级定义；如上层已有旧 forest/file 接口，通过 `id_mappings` 兼容旧数字 id（D2）。

### 5.2 MCP（最小 5 工具，共用内部服务）

| MCP 工具 | 入参 | 返回 | 映射 |
|---|---|---|---|
| `kb_list_forest` | 无 | 调用方可见的库列表 | 列 namespace（权限过滤） |
| `kb_upload` | `forest_id`、文件 | 任务号与文档号 | 上传 + 入队 |
| `kb_search` | `forest_id`、`query`、`top_k`、`mode` | 片段数组，含**页码与标题路径** | `/api/search` |
| `kb_read_chunk` | `chunk_id` | 片段全文与相邻片段 | chunk 查询（按 passage 序号取前后 chunk） |
| `kb_locate` | `chunk_id` | 原始文件地址与页码 | chunk → passage → document_version → 对象存储预览地址 + 页码 |

- 只注册以上 5 个工具用于对外 MCP 端点；现有 26 个工具不对外暴露（会话/图谱/上下文等不属于本次对外口径）。
- 上传工具如走 MCP 需要考虑文件传输形态（base64/URL/多段），N3 定契约。

---

## 6. 数据模型与迁移

### 6.1 表映射（对齐稿表 → V3 现有）

| 对齐稿表 | 存什么 | V3 现有 | 本次处置 |
|---|---|---|---|
| Forest | 知识库本体、归属、状态 | `namespaces`（id/public_id/org_id/name/description/status/created_by/public_scope） | 复用；补 `dept_id`（归属部门）；`public_scope` 已有；库级授权走 `resource_acl` |
| File | 文档元信息、地址、解析状态 | `documents` + `document_versions` | 复用；补 `document_versions.page_count`、`chunk_count`、`index_duration_ms`；`content_hash` 已有 → 增加按命名空间的查重索引与复用逻辑；`documents` 补 `dept_id` |
| Chunk | 片段文本、序号 | `passages`（heading_path/page/block_refs）+ `chunks`（content/sequence/content_tsv/ACL 列） | 复用；检索/接口输出补 `heading_path` 与页码；`chunks` 增加部门/公司级 ACL 列（§6.2），并在索引时计算写入（现状写入端未计算，全部默认 `visibility='space'`） |
| Vector | 片段向量、模型名、维度 | `chunk_vectors(chunk_id, profile_id, embedding vector(1024))` + `model_profiles` | 复用；可加 `model_name`/`dimensions` 快照列；检索校验 profile 一致 |
| Task | 入库任务、状态、认领人、租约 | `jobs`（public_id/queue/job_type/payload/status/attempts/idempotency_key/locked_by/lease_expires_at/last_error…） | 复用，不建新表；通过 API/CLI 暴露任务状态；补齐 `parsing` 状态与失败重试 |
| Grant | 主体 × 资源 × 权限 | `resource_acl`（+ `role_bindings`/`policy_rules`） | 复用；扩展主体类型 `department` / `company`；chunk 不建表 |
| Audit | 操作流水（三维归属） | `audit_logs`（org_id/namespace_id/actor_id/action/resource/before/after/decision/trace_id） | 复用；补 `dept_id`；关键写操作与业务同事务落审计 |

### 6.2 迁移脚本清单（延续 `database/migrations/`，最新为 `v3.2_0004`）

> 规则遵循 `docs/contributing/migration-spec.md`：forward-only、只增不改、Expand → Migrate → Contract；脚本编号在实施前按顺序落定。

| 建议文件 | 内容 |
|---|---|
| `v3.2_0005__add_kb_attribution.sql` | `namespaces` 加 `dept_id bigint`（nullable → 回填 → 收紧策略）；`documents` 加 `dept_id`；`document_versions` 加 `page_count int`、`chunk_count int`、`index_duration_ms int`（建议 nullable 或 `DEFAULT 0`）；`audit_logs` 加 `dept_id`；建 `idx_document_versions_ns_hash(namespace_id, content_hash)` 支撑查重 |
| `v3.2_0006__expand_acl_subjects.sql` | `resource_acl` / `role_bindings` 的 `subject_type` CHECK 追加 `'department'`、`'company'`（枚举只追加，约束名为 `ck_resource_acl_subject_type`、`ck_role_bindings_subject_type`）；**chunk ACL 列拆分**：`chunks` 增 `acl_dept_read bigint[] DEFAULT '{}'`、`acl_org boolean DEFAULT false`（避免 user/dept/org id 在同一数组内冲突）；建相应索引；写入端在索引时计算 ACL（WP6 新增） |
| `v3.2_0007__add_vector_metadata.sql`（可选） | `chunk_vectors` 加 `model_name varchar(128)`、`dimensions int` 快照列；回填后新写入带值 |
| `v3.2_0008__...`（可选） | **初始不建表**：ES 投影重试复用 `jobs`，对账先出指标/健康检查；确需断点表时再新增（须带 `org_id`/`namespace_id`/`public_id` 与 `(namespace_id, status)` 索引） |

> N2 核对补充（2026-12-17）：
> - **迁移编号顺序**：迁移执行器按文件名排序、按文件名记录 checksum。应一次性落定 `v3.2_0005`–`v3.2_0008`，再把插件迁移 `v3.3_0001` 排在其后；不要先应用 `v3.3_0001` 再补 `v3.2_000x`，否则编号倒挂、顺序失控。
> - **并发索引口径**：`docs/contributing/migration-spec.md` 要求大表 `CREATE INDEX CONCURRENTLY` 且"单独事务"，但 `packages/framework/src/db/migrate.ts` 每个脚本在单个事务内执行（PG 不支持事务内 `CONCURRENTLY`）。T1.1 前须二选一：沿用现有脚本做法（脚本内普通 `CREATE INDEX`，当前数据量可接受）并同步修订规范，或改造执行器支持 `CONCURRENTLY`；不得直接写 `CONCURRENTLY` 导致启动失败。
> - **chunk ACL 写入**：现有 `chunks.acl_read/visibility/acl_truncated` 列与检索谓词已存在，但写入端从未计算/落值（默认 `visibility='space'`、`acl_read='{}'`）；WP6 需补齐索引时 ACL 计算写入及回归用例。

### 6.3 ES 索引映射（新）

- 索引命名：`{prefix}_chunks_v1`（前缀按公共集群申请，需独立前缀）；按组织/命名空间字段过滤，不按租户分索引。
- 文档字段：`chunk_id`、`passage_id`、`document_id`、`document_version_id`、`namespace_id`、`org_id`、`dept_id`、`status`、`content`（全文）、`heading_path`（keyword/文本）、`page_start`、`page_end`、`content_type`、`visibility`、`acl_users`、`acl_depts`、`acl_org`、`chunker_version`、`embedding_profile_id`、`updated_at`。
- 映射版本化：字段变更通过新索引 + 别名切换，代码内维护 mapping 版本号；不原地改字段类型。
- 检索请求必须带 org/namespace/current_version 状态与 ACL 过滤条件（与 PG 同源规则），禁止先取后滤。

---

## 7. 代码改造工作包（WBS）

> 文件位置为现状参考；实施时按 `AGENTS.md` 分层与模块边界落点，不新增目录层级。

| 工作包 | 内容 | 主要落点 | 验收 |
|---|---|---|---|
| **WP1** 解析格式扩展 | parser-router 新增 docx/pptx/pdf/图片（图/表）/视频/音频/HTML(web) 路由；Python worker 分支：Office→doc-parser、文本/HTML→doc-reader、视频关键帧（可参考 `V2/apps/pipeline/corekg_analyser/video/video_process.py` 的 phash 方案）、音频→ASR（待确认服务）；多模态描述回填 IR `figure`/`chart` 块 | `packages/modules/processing`、`backend/workers/pipeline`、`packages/contracts/src/ir`、`packages/integrations`（多模态） | 各格式样例文件全链路入 IR；不支持格式明确报错；失败可重试 |
| **WP2** 切块 v2 + 向量化调整 | 标题硬边界、表格整块、公式单列、段落按句对齐；`CHUNKER_VERSION='v2'`；embedding 批大小 10–20 可配；token 估算可保留字符估算（N3 决定是否引 tokenizer）；重解析触发重建 | `packages/modules/passage`（`chunker.ts`、`passage-service.ts`、`domain/passage.ts`） | 规则单测；同文档重切稳定；重解析后检索可用 |
| **WP3** ES 适配器与投影 | ES 客户端（版本/认证/索引前缀配置）；`PassageSearchPort` 关键词实现切换为 ES（PG 版保留降级）；Outbox 消费者写/删 ES；投影重试 job；对账巡检与指标；``es_unavailable`` 降级标记 | `packages/integrations`（ES）、`packages/modules/passage`、`packages/framework`/`retrieval` | PG 写成功 ES 故障不丢数据；恢复后追平；对账报告；降级检索正常 |
| **WP4** 媒体与多模态入库 | 图片 OCR/多模态描述、视频抽帧+关键帧描述、图表描述；结果作为 IR 块参与切块；音频转写文本入库（M2/M3） | `backend/workers/pipeline`、`packages/modules/processing`、`model-gateway`/integrations | 图片/视频/音频样例可检索且来源可定位 |
| **WP5** 检索增强 | 新增 `semantic`/`exact` 模式与加权 RRF（0.7/0.3 可对调、k 可配）；向量相似度阈值过滤（仅候选阶段）；两路各取 50；rerank 保持前 50→topK；结果补 `headingPath`、页码；保留现有降级与权限下推 | `packages/modules/retrieval`、`packages/modules/passage`（`postgres-passage-search.ts`、`search-port.ts`） | 参数单测；模式切换权重生效；阈值不改融合/重排；评测集对比报告 |
| **WP6** 权限、归属与统一过滤 | `resource_acl` 主体扩展 department/company；主体继承展开（用户→部门链→公司）；文件级继承库级默认、单独收权才落记录；chunk ACL 计算与 SQL 下推（含新列；现状列已建但写入端未计算，需新增索引时计算写入）；`acl_truncated` 回退；命名空间/文档/审计补 `dept_id`；数据访问层统一租户/归属过滤封装；越权查询自动化回归用例 | `packages/modules/permission`、`packages/modules/tenancy`、`packages/framework/db`、`packages/modules/document`、`passage`、`evidence` | 越权用例全红改绿；检索/计数/聚合都带过滤；三方主体授权/撤销/继承验证 |
| **WP7** 任务状态机与文档生命周期 | claim 写 `parse_status='parsing'`；解析失败 <3 次可重新认领；`reparse` 路径；`page_count`/`chunk_count`/耗时落库；批量上传返回任务号；删除级联清理 chunk/vector/ES/evidence | `packages/modules/processing`、`document`、`passage`、`pipeline`、`workers` | 状态机单测/集成测试；杀进程后租约回收可接管；重复上传指纹命中 |
| **WP8** `/api/*` 门面与 MCP 最小集 | 新增 `/api/forest`、`/api/file`、`/api/search`、`/api/grant` 路由组（鉴权、校验、public_id 转换、错误映射）；对外 API Key 网关（配额/限流/调用日志）；MCP 新增 `kb_*` 5 工具（Streamable HTTP），只暴露最小集；关闭 chat/graph/旧工具对外暴露 | `backend/corekg/src/modules.ts`、新增接口层文件、`packages/contracts/sdk`、`backend/corekg/src/mcp` | 接口契约测试；MCP 5 工具联调；未授权调用拒绝；旧聊天/图谱端点不对外 |
| **WP9** 审计与导出 | 关键操作（建库/删除/上传/删除/重解析/授权/检索敏感访问）审计落库含公司/部门/人员与 trace_id；审计查询/导出（若管理界面需要） | `packages/framework/src/audit`、各模块写路径 | 审计行与业务事务一致性；三维归属齐全 |
| **WP10** 管理界面与联调（M3） | 若交付范围包含"管理界面"：最小运维/管理页（库/文件/任务/切块核验/授权/审计），否则只提供接口文档与调试页——**N4 确认范围**；整体联调、压测、部署文档 | `frontend/web/src`（按需）、`deployment/` | 联调验收清单全过 |
| **WP11** 插件契约与 Namespace 门控 | `key + kinds[]` manifest 与校验；`PluginCatalog`（清单）/`PluginRegistry`（handler）分离，注册键 `key@version`；`namespace_plugins` 表、`plugin` 模块与 `GET/PUT /v3/namespaces/{id}/plugins`；`NamespacePluginGate` 注入写路径（停用返回 `409 plugin_disabled`、已有数据只读）；内置插件清单挂载（本期：既有 3 个阶段 manifest + 新增 transform 插件，其余 capability/source manifest 见 §7.2.3 N2 注，由 N4 定）；manifest 迁移后既有 3 个插件回归。口径见 §7.2 | `packages/framework/src/plugins`（`types`/`validate`/`catalog`）、新增 `packages/modules/plugin`、`database/migrations`、`backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts`、`packages/modules/pipeline/src/domain/profile.ts` | manifest 校验单测；停用后写路径 409 且读路径可用；依赖已停用插件的 profile 不可保存/运行；既有 3 个 manifest 回归通过 |

### 7.1 明确的门控/下线动作

- 对外不注册（或前置网关拒绝）：`/v3/chat/*`、`/v3/chat/completions`、`/v3/excel/ask`（表格问答不属于底座口径）、`/v3/context/*`（除非上层需要，按 D2 待决）。
- 不部署/不暴露：`backend/insgraph`、`/v3/graph*` 等图谱接口、图谱 MCP 工具 `query_graph`/`query_facts`、`/v3/mcp` 旧全量工具。
- 不启用：`PIPELINE_ENABLED`、`/v3/processing-profiles`、`/v3/pipeline-runs` 的对外暴露。（2026-12-25 已取代：开关删除，pipeline 唯一入库链路；profile/run 接口对内常驻，是否对外暴露仍按本稿门控口径另行决定。）
- 保留内部兼容：`/v3/keapi.*` 可按上层需要配置关闭（`LEGACY_ENDPOINTS=none`）。
- 插件配置面不进对外口径：`/v3/namespaces/{id}/plugins` 仅管理端与 Namespace `write` 权限可用，不并入 `/api/*`、不对外文档化；插件启停不改变对外接口集合。

### 7.2 插件与卡槽（扩展点）落地口径

客户"多方位需求"里只有一部分该由插件承载：权限、检索模式、双写降级都在内核 Port，做成插件反而会把稳定底座交到可停用开关上。本节先分卡槽类别，再给需求映射、插件清单与插法，避免两类错误——用插件解决插件管不了的事；在 `PIPELINE_ENABLED=false` 下等一个不会执行的阶段插件。（2026-12-25 已取代：开关删除，阶段插件必然执行，Handler 缺失明确失败 `handler_unavailable`。）

#### 7.2.1 卡槽分三类

| 类别 | 承载 | 可按 Namespace 启停 | 扩展方式 | 典型对象 |
|---|---|---|---|---|
| 插件卡槽 | `PluginManifest.kinds` | 是（`namespace_plugins`） | 新增 manifest + handler | source / parser / transform / index / publisher / capability |
| 内核卡槽 | 框架与模块 Port | 否，跨 Namespace 共享 | 换适配器或注入实现，业务模块不改 | `SearchPort`、`ObjectStoragePort`、`JobQueue`、模型 profile、`Authorizer`、`NamespacePluginGate` |
| 接口卡槽 | 路由与工具注册 | 否 | 新增门面或工具，不新造服务 | `/api/*` 门面、MCP `kb_*` 5 工具 |

插件不得自建 ACL、任务队列、事件总线、连接池，也不得绕过权限过滤——违反即拒收。`chunks` ACL 下推、RRF 权重、ES 降级属内核口径，不开放给插件配置。

#### 7.2.2 需求 → 功能 → 卡槽

| 客户需求 | 本期要实现的功能 | 卡槽 | 承载 | 工作包 |
|---|---|---|---|---|
| 格式全覆盖 | PDF/Word/PPT/Excel/图片/视频/音频/HTML 入 IR；图片与图表描述回填；音频转写 | 插件（parser/transform） | `parser-router` 扩展路由 + `transform.multimodal` + `transform.asr`（2026-12-25 更新：多模态/ASR 由 parser 内部实现，两个 transform 空壳 manifest 已删除） | WP1、WP4 |
| 来源全覆盖 | 六种来源与同步 | 插件（source） | 复用内置 6 个来源插件，打通 web/database 配置面 | WP1、§3.1 |
| 权限多方位 | 公司/部门/人员三维归属；库/文件级授权与继承；chunk ACL 下推 | 内核 | `Authorizer` + ACL 列，非插件 | WP6 |
| 检索多模式 | `semantic`/`exact`、加权 RRF、向量阈值、rerank、页码与标题路径 | 内核 | `SearchPort`、`rrf.ts`、模型 profile | WP3、WP5 |
| 多出口 | REST 11 接口、MCP 5 工具、API Key 配额与限流 | 接口 | `/api/*` 门面、MCP 注册集 | WP8 |
| 可核验可追溯 | `parsing` 状态、失败重试、页数块数耗时、切块核验、三维审计、ES 对账 | 接口 + 内核 | 审计内核 + 查询接口 | WP7、WP9 |
| 故障可用 | ES→PG 关键词、rerank→融合序、向量→纯关键词、全挂 503 | 内核 | 适配器内降级 | WP3、WP5 |

#### 7.2.3 插件清单（内置 + 本期新增）

| 插件 key | kinds | 职责 | 归属模块 | 本期动作 |
|---|---|---|---|---|
| `source.file` / `source.manual` / `source.web` / `source.api` / `source.business_record` | source | 文件、手工、网页、接口、业务记录来源 | `source` | 连接器能力已有（`integrations/source-connectors`）；**尚无 PluginManifest**，WP11 需补 manifest 后才能进插件目录（纳入范围由 N4 确认） |
| `source.database` | source, capability | 数据库连接资源 `db_connection` 与受控只读查询 | `source` | 连接器已有（`database.ts`）；**尚无 PluginManifest**，配置面按 §4.3.2 边界，manifest 范围由 N4 确认 |
| `parser-router` | parser | PDF/Word/PPT/图片/视频/音频/HTML 路由到对应解析分支 | `processing` | 已有 manifest `parser-router@1.0.0`；**扩展路由，不拆多插件** |
| `transform.multimodal` | transform | 图片/图表描述回填 IR `figure`/`chart` 块 | `processing` + `integrations` | **新增**（2026-12-25 已取代：空壳 manifest 删除，能力由 parser 内部实现，独立 Handler 属后续阶段 F） |
| `transform.asr` | transform | 音频转写文本入 IR | `processing` | **新增**，依赖 D7 资源确认（2026-12-25 已取代：同上） |
| `passage.index` / `passage.publish` | index / publisher | 切块索引与版本发布 | `passage` | 已有 manifest `passage.index@1.0.0` / `passage.publish@1.0.0`；不变（2026-12-25 更新：另拆出 `excel.publish@1.0.0`，index 写 staged、publish 原子发布） |
| `document.tags` / `document.qa` / `document.excel` | capability | 标签、QA 对、表格资源 | `document` | 模块功能与路由已有；**尚无 PluginManifest**，WP11 按 N4 范围补 manifest 后按客户需求启停 |
| `retrieval.lexicon` | capability | 词表资源 | `retrieval` | 模块功能已有；**尚无 PluginManifest**，WP11 按 N4 范围补 manifest，检索改写按启用词表生效 |
| `processing.workflow` | capability | 处理工作流入口（`processing_profile`） | `pipeline` | 模块功能已有（`PIPELINE_ENABLED=false` 时不注册路由）；**尚无 PluginManifest**，对外不暴露（§7.1）（2026-12-25 已取代：该能力插件与门控删除，Workflows 入口常驻） |
| `semantic.graph` | capability | 图谱资源 | `semantic`/`extraction`/`curation` | 功能模块已有；不启用（§7.1），本期不补 manifest |

> N2 核对（2026-12-17）：仓库**现仅有 3 个 PluginManifest**——`parser-router@1.0.0`、`passage.index@1.0.0`、`passage.publish@1.0.0`；上表标"功能已有/连接器已有"的条目均不是 manifest（`source.*` 是 `packages/integrations/src/source-connectors/` 连接器，`document.*`/`retrieval.lexicon`/`processing.workflow`/`semantic.graph` 是普通模块功能与路由）。T1.9/WP11 本期范围先迁移这 3 个既有 manifest，并随 WP1/WP4 新增 `transform.multimodal`/`transform.asr`；其余 capability/source manifest 是否纳入本期由 N4 决定（默认不纳入、不阻塞 M1）。

`parser-router` 保持单插件的理由：各解析器共用同一签名、IR 校验、`parse` 队列与租约；拆成多个 manifest 会把"parser 首、index 最多一个"的阶段约束变成多解析器互斥校验，改动面大于收益。等出现"按格式独立配置解析参数"的真实需求再拆。

#### 7.2.4 不放进插件目录的两项

- **ES 投影**：无按库启停语义，走 Outbox 消费者（`ConsumerRegistry`），只在 `packages/integrations` 新增客户端与映射。做成插件等于"停用即关掉关键词路"，与 §4.4 的"ES 故障降级回 PG"口径冲突。
- **切块 v2**：`CHUNKER_VERSION` 版本化算法，靠并存 + 重解析切换。做成插件会让同一 Namespace 并存多种切块器，`passages (document_version_id, chunker_version, section_no)` 唯一键失去收敛口径。

#### 7.2.5 插法

1. **定 kind**：能否按库停用、有无 per-Namespace 配置，决定走插件还是 Port。
2. **写 manifest**：`key`、`version`、`kinds`、`configSchema`（strict object）、`inputs`、`outputs`；workflow 类必填 `supports`，capability/source 必填 `resourceTypes`，入口标识写 `ui.entry`，密钥只允许 `SOURCE_*` 引用。
3. **实现 handler**：放 `packages/modules/<context>/src/plugins/`，只依赖 Port，不查其他模块的表、不建连接池。
4. **注册**：Worker 用 `PluginRegistry` 注册真实 handler；API 进程只建 `PluginCatalog`，不再注册空 handler；注册键 `key@version`。
5. **挂 profile**：处理链插件在 `ProcessingProfile.stages` 写 `key@version`，校验用 `manifest.kinds.includes(stage.kind)`，顺序仍为 parser 首、publisher 尾、index 最多一个。
6. **按库启停**：`namespace_plugins` 无行按 `defaultEnabled`（缺省 true），历史 Namespace 不批量补行；停用后入口隐藏、写路径与新任务返回 `409 plugin_disabled`，已有数据可读，依赖它的 profile 不可保存/运行。
7. **同步三件事**：新资源表带 `org_id`、`namespace_id`、`public_id` 与 `(namespace_id, status)` 索引；`namespace.plugin.enabled/disabled/configured` 事件登记 registry 并与业务写同事务进 outbox；前端入口按 `ui.entry` 挂到 Namespace「能力与插件」。

#### 7.2.6 现状阻断点与实施顺序

| 现状 | 需要的改动 | 落点 |
|---|---|---|
| `PluginManifest` 单值 `kind`、无 `capability` | 改 `key + kinds[]`，补 `resourceTypes`/`ui`/`defaultEnabled` 校验 | `packages/framework/src/plugins/types.ts`、新增 `validate.ts` |
| manifest 与 handler 混在 `PluginRegistry`，API 进程注册空 handler | 拆分 `PluginCatalog` 与 `PluginRegistry`，注册键 `key@version` | 新增 `plugins/catalog.ts`、`backend/corekg/src/modules.ts` |
| 无 `namespace_plugins` 表与 `plugin` 模块 | 新增迁移与模块、列表/启停/配置接口，权限复用 Namespace `read/write` | `database/migrations/v3.3_0001__create_namespace_plugins.sql`、新增 `packages/modules/plugin` |
| 无门控 | `NamespacePluginGate` Port 注入写路径 | `packages/framework`、各模块写路径 |
| `profile.ts` 阶段校验写死单值 `kind` | 改为 `manifest.kinds.includes(stage.kind)`，顺序约束不变 | `packages/modules/pipeline/src/domain/profile.ts` |
| `PIPELINE_ENABLED=false` | 阶段插件只注册不编排；主链路仍走事件驱动，清单用于声明、配置校验与能力启停 | 不改执行路径（2026-12-25 已取代：开关删除，pipeline 唯一入库链路，阶段插件必然执行） |

实施顺序：契约与 catalog/registry 拆分 → 迁移与 `plugin` 模块 → 门控接入写路径 → 内置插件清单挂载 → 新 transform 插件随 WP1/WP4 接入 → 前端能力入口（仅当 M3 含管理界面）。

#### 7.2.7 与门控、基线的关系

- 本节落地的是资源与阶段挂载契约，不等于工作流编排：对外仍不开放 `/v3/processing-profiles`、`/v3/pipeline-runs`，`PIPELINE_ENABLED` 保持 `false`。（2026-12-25 已取代：开关删除，pipeline 唯一入库链路并支持自由阶段编排；对外暴露口径仍按 §7.1 另行决定。）
- 插件启停不改变对外接口集合：`/api/*` 与 MCP `kb_*` 固定，停用只影响资源可用性与写路径。
- 若 N4 决定只做代码内注册（不落 `namespace_plugins`），WP11 缩为"契约迁移 + catalog 拆分"，删去门控与前端入口；代价是后续要支持按库启停需再迁移一次，且 `plugin_disabled` 语义缺席。

---

## 8. 部署、配置与资源申请

### 8.1 中间件与资源

- PostgreSQL：`pgvector/pgvector:pg16`，`vector` + `pg_trgm` 扩展权限确认；独立 database `corekg_v3`。
- Elasticsearch：公共集群版本、账号、索引前缀申请（独立前缀，如 `kb_<env>_`）、映射权限与模板权限。
- 对象存储：密函 SDK 形态与 Go/TS/Python 各端可达性；若 S3 兼容直接用现有 `S3` 适配器，否则新增适配器。
- 模型服务：embedding（1024 维）、rerank、多模态描述、音频 ASR（**11 服务清单未列 ASR，需 N3 确认**）——申请地址、密钥、批量/并发上限、超时阈值。
- NATS：若采用（D3），申请 JetStream 流/主题与账号；否则不申请。
- 内网依赖源：npm registry（V3 TS）与 PyPI（Python worker）、Docker 镜像仓库；Go module 仅在 D1 选 Go 时需要。
- 网络策略：API/worker 到 PG、ES、S3/密函、模型服务的出网/入网。

### 8.2 配置项（新增/关注）

| 变量 | 用途 |
|---|---|
| `ES_URL` / `ES_USERNAME` / `ES_PASSWORD`（或凭据引用） | ES 连接 |
| `ES_INDEX_PREFIX` / `ES_INDEX_VERSION` | 索引前缀与映射版本 |
| `EMBED_BATCH_SIZE` | embedding 批大小，默认 16（10–20 可调） |
| `VECTOR_SIMILARITY_THRESHOLD` | 向量候选阈值（M2 验收校准） |
| `RETRIEVAL_MODE_DEFAULT` / `RRF_K` / `RRF_SEMANTIC_WEIGHT` / `RRF_KEYWORD_WEIGHT` | 检索模式与融合权重/常数 |
| `MULTIMODAL_*` / `ASR_*` | 多模态与音频服务配置（走统一网关/密钥引用约束） |
| `KB_API_ENABLED_ROUTES` / `CHAT_PUBLIC_ENABLED=false` | 对外口径门控（关闭 chat/图谱/旧全量 MCP） |
| 现有：`INTERNAL_API_TOKEN`、`MODEL_*`、`SOURCE_*`、`JOB_QUEUES`、`JOB_CONCURRENCY`、`PARSE_LEASE_MS`、`UPLOAD_MAX_BYTES` | 沿用 |

---

## 9. 风险与应对

| 风险 | 表现 | 应对 |
|---|---|---|
| 基线决策反复（Go vs TS） | 方案返回重做 | **N2/N4 强制拍板 D1**；本方案默认 V3 TS，所有任务包按 TS 估值 |
| 双写一致性 | PG 成功 ES 失败 → 语义能搜、关键词搜不到 | 以 PG 为权威 + Outbox 投影 + 幂等 + 失败重试 + 巡检对账 + 降级回 PG；默认最终一致窗口秒级 |
| 权限漏写（逻辑隔离固有风险） | 漏一个条件即越权 | 数据访问层统一封装过滤；禁止业务手写；自动化越权查询回归用例纳入 CI；检索/计数/聚合全覆盖 |
| 切块规则变更的回归 | 检索效果波动 | `chunker_version` 并存与重解析重建；固定评测集对比 v1/v2 |
| 长任务/大文件超时 | 租约过期被抢占、重复解析 | 心跳续租、分片/分段解析策略、租约上限与回收告警；超限明确失败 |
| ES 映射漂移 | 线上索引与代码不一致 | 映射版本化 + 新索引别名切换；启动时检查映射版本，不匹配告警 |
| 换 embedding 模型 | 向量混算、召回崩坏 | profile_id 绑定 + 主 profile 唯一 + 维度校验 1024 + 迁新 profile 全量重嵌后再切主 |
| 音频 ASR 服务缺位 | M3 无法交付音频 | N3 前确认 ASR 公共资源或备选方案（开源本地模型/外部服务）；音频不阻塞主链路 |
| 春节假期（2027-02-06）影响 M2/M3 | 联调窗口压缩 | M2 验收尽量提前到 2/4 前；M3 首周留缓冲；N4 评审时确认是否顺延 |
| 与仓库插件化计划并行 | 改动冲突/口径不一 | N4 按 D14（§7.2 C 方案）敲定：契约与门控本期落地、只挂内置插件；冲突面集中在 `packages/framework/src/plugins` 与 `pipeline/src/domain/profile.ts`，先合契约再并行，不双改同一文件 |
| 插件契约迁移半途 | `kind` 与 `kinds[]` 并存、catalog/registry 混用，启动校验与阶段校验口径不一致 | 契约、catalog 拆分、3 个现有 manifest 与 pipeline 阶段校验合并在 T1.9 一个任务内完成，不拆批；CI 加 manifest 校验与 `plugin_disabled` 用例 |
| 内网依赖源不可达 | 构建失败 | 准备期验证 npm/PyPI 镜像与镜像仓库，提前申请 |

---

## 10. 项目开发节点

### 10.1 方案阶段（已有日期沿用对齐稿）

| 节点 | 日期 | 产出物 | 状态/说明 |
|---|---|---|---|
| N1 | 12/16 周三 | V0.1 对齐稿：范围、九步入库流程、11 服务、表框架、接口清单 | ✅ 已完成（对齐稿） |
| N2 | 12/17 周四 | CoreKG 仓库核对基线，出**差异清单**：能沿用/要改/补表 | 底稿见本文 §1.3/§6/§11；评审前把 D1–D14 决策项逐项确认 |
| N3 | 12/18 周五 | 补全流程时序图、**服务清单定稿**、接口字段级定义、风险与应对 | 输出：时序图（入库/检索/授权）、`/api/*` 与 MCP 字段定义、服务/资源申请清单 |
| N4 | 12/22 周二 | 方案评审，正式敲定 | 必须敲定：D1 技术栈、D2 接口 ID 形态、D8 管理界面/范围门控、D9 阈值权重默认值、D14 插件口径（§7.2）、是否顺延假期 |
| N5 | 12/23 周三 | 定稿，同步把 11 个服务清单报运维申请资源 | 资源申请单：ES 前缀/账号、PG 扩展权限、密函/S3、模型服务（embedding/rerank/多模态/ASR）、NATS（可选）、内网源 |

### 10.2 准备期（12/24–12/31）

- [ ] 基线冻结与分支策略（以当前 V3 为基线；确定发布分支、CI 门禁含迁移 lint、边界检查）
- [ ] 环境连通性验证：密函 SDK / S3、pgvector 扩展与建扩展权限、ES 索引权限、模型服务连通与批量/并发/超时、内网 npm & PyPI 镜像
- [ ] 准备测试语料与样例文件（PDF 扫描件/文字版、Word、PPT、Excel、图片、视频、音频、HTML/网页）
- [ ] 权限回归用例基线（越权查询用例集）与检索评测集 v0（问题 + 相关片段标注）
- [ ] 配置开关与环境变量样例更新（`config.example.yaml`、`deployment/env/env.example`）
- [ ] 迁移脚本评审（按 `migration-spec.md` 走 Expand 阶段）

### 10.3 开发阶段（2027-01-01 启动）

> 日期为自然周参考：第 1 周 01-01（周五）起算，节假日后按实际调休微调。

#### M1 · 第 1–3 周（2027-01-01 ~ 01-21）：数据模型、任务、解析与切块打通

| 任务 | 对应 WP | 交付/验收 |
|---|---|---|
| T1.1 迁移：归属字段、ACL 主体扩展与 chunk ACL 列、文档统计列、去重索引 | WP6/§6.2 | 迁移可在空库/存量库前滚；迁移 lint 通过；索引并发口径已按 §6.2 N2 注确定（普通索引并修规范，或执行器支持 CONCURRENTLY） |
| T1.2 权限模型扩展：部门/公司主体 + 继承展开 + 文件级默认继承；统一过滤封装雏形 | WP6 | 越权回归用例基线通过；授权/撤销/继承单测 |
| T1.3 解析接入：Word/PPT → doc-parser；HTML/Web → doc-reader；IR 校验与块回传 | WP1 | 样例文档解析出 IR 并入对象存储 |
| T1.4 切块 v2：标题硬边界、表格整块、公式单列、段落按句对齐 | WP2 | 规则单测；同一文档重切结果稳定 |
| T1.5 Embedding：批大小 10–20 可配、维度 1024 校验、索引状态/页数/块数/耗时落库 | WP2/WP7 | 向量写入 `chunk_vectors`；失败可追踪 |
| T1.6 任务状态机与重解析：claim 置 `parsing`、失败 <3 次可重认领、租约回收、reparse | WP7 | 杀进程后任务可被接管；失败重试符合口径 |
| T1.7 内容指纹查重 | WP7 | 同文件重复上传命中已有记录/版本，不重复解析 |
| T1.8 命令行 E2E | WP7 | **命令行跑通一条文档从上传到可检索**（M1 验收门槛） |
| T1.9 插件契约与门控：`key + kinds[]`、catalog/registry 拆分、`namespace_plugins` 与 `plugin` 模块、`NamespacePluginGate` 接入写路径 | WP11/§7.2 | manifest 校验单测；停用插件后写路径 409 `plugin_disabled`、读路径可用；既有 3 个 manifest 回归通过；本期只挂既有 3 个阶段 manifest + 新增 transform 插件，其余 capability/source manifest 范围由 N4 定（§7.2.3 N2 注） |

**M1 验收**：`pnpm lint/typecheck/test/build` 全过；迁移、权限、切块、任务状态、插件门控单测+集成测试通过；命令行演示：上传 PDF/Word/Excel → 解析 → 切块 → 向量 → 状态可检索；无卡死任务；停用任一 capability 插件后其写路径返回 `409`、已有数据仍可读。

#### M2 · 第 4–6 周（2027-01-22 ~ 02-11）：双路检索、融合、权限、REST 接口

| 任务 | 对应 WP | 交付/验收 |
|---|---|---|
| T2.1 ES 适配器与投影：索引映射、Outbox 消费写/删、失败重试、巡检对账、PG 关键词降级 | WP3 | ES 故障不丢数据、恢复追平；对账报告可看 |
| T2.2 检索增强：`semantic`/`exact` 模式、加权 RRF（0.7/0.3 可对调）、向量阈值（仅候选）、两路各 50、rerank 取 topK、返回标题路径与页码 | WP5 | 参数单测；模式切换生效；评测集对比报告 |
| T2.3 REST `/api/*` 11 接口（建库/列库/改/归档/上传/查/删/重解析/块列表/检索/授权）+ API Key 鉴权与限流/调用日志 | WP8 | 契约测试；批量上传返回任务号；分页正确 |
| T2.4 图片/视频解析 + 多模态描述回填（含图表） | WP4 | 图片/视频样例可检索、来源可定位 |
| T2.5 权限端到端：库级/文件级授权与继承、先算可见集再过滤、检索/计数/聚合全覆盖 | WP6 | 越权回归全套通过；无先取后滤 |
| T2.6 检索效果验收：评测集、指标（召回/MRR、P95 延迟）、阈值与权重校准 | WP5 | 出效果验收报告：PG-only vs ES+PG+加权融合+rerank |
| T2.7 音频分支启动（ASR 服务确认后接入，见 D7，不阻塞主链路） | WP4 | 音频样例进入处理队列（若资源就绪） |

**M2 验收**：双路检索与融合生效、ES 故障降级可用、权限过滤全部下推、REST 11 接口完成并通过测试；检索效果验收报告通过评审；春节（2/6）前完成主要验收项。

#### M3 · 第 7–9 周（2027-02-12 ~ 03-04）：MCP、审计、音频、管理界面与联调

| 任务 | 对应 WP | 交付/验收 |
|---|---|---|
| T3.1 MCP 最小 5 工具：`kb_list_forest` / `kb_upload` / `kb_search` / `kb_read_chunk` / `kb_locate`（返回页码+标题路径+原文位置） | WP8 | MCP 契约测试；旧全量工具不对外 |
| T3.2 审计落库：三维归属 + before/after/decision/trace，关键操作全覆盖；审计查询/导出 | WP9 | 审计行与业务同事务；三维齐全 |
| T3.3 音频解析分支收尾（ASR→文本→切块→可检索） | WP4 | 音频样例全链路通过 |
| T3.4 管理界面（按 N4 确认范围；最小版：库/文档/任务/切块核验/授权/审计）或仅接口+调试页 | WP10 | 页面与接口联调通过 |
| T3.5 下线/门控验收：Chat、图谱、流水线配置面对外关闭 | WP8/§7.1 | 安全检查：无未授权暴露端点 |
| T3.6 双写对账巡检、性能压测（并发检索/大文件入库）、部署与运维交付文档 | WP3/§4.4 | 压测报告；对账指标可见；交付文档齐 |
| T3.7 整体联调与验收 | 全部 | 验收清单全过，缺陷收敛 |

**M3 验收**：MCP 5 工具、审计、音频、管理界面（若在范围）完成；整体联调通过；交付文档（接口、部署、运维、运维对账手册）齐全。

### 10.4 里程碑总览与关键路径

```mermaid
gantt
  title 知识库底座二开节点（2026-12 ~ 2027-03）
  dateFormat  YYYY-MM-DD
  section 方案
  N1-N5 方案阶段（12/16-12/23）        :done, n1, 2026-12-16, 2026-12-23
  section 准备
  准备期（环境/资源/评测集）            :prep, 2026-12-24, 2026-12-31
  section 开发
  M1 数据模型/任务/解析切块/CLI E2E     :m1, 2027-01-01, 2027-01-21
  M2 双路检索/融合/权限/REST/效果验收    :m2, 2027-01-22, 2027-02-11
  M3 MCP/审计/音频/界面/联调            :m3, 2027-02-12, 2027-03-04
```

**关键路径**：D1 基线决策（N2/N4）→ 迁移与权限模型（T1.1/T1.2）→ 解析切块与索引（T1.3–T1.6）→ ES 适配器与检索增强（T2.1/T2.2）→ 权限端到端（T2.5）→ REST 验收（T2.3/T2.6）→ MCP/审计/联调（T3.1/T3.2/T3.7）。

**依赖关系**：T1.1 → T1.2/T1.5/T1.6；T1.3/T1.4 → T1.5 → T2.1/T2.2；T2.1/T2.2 → T2.6；T1.2 → T2.5；T2.2/T2.3 → T3.1；T2.4 可与 T2.1–T2.3 并行；T2.7/T3.3 依赖 ASR 资源确认；T1.9 的门控接入依赖 T1.2 的 `Authorizer` 口径，其迁移 `v3.3_0001` 排在 T1.1 的 `v3.2_0005–0008` 之后；`transform.multimodal`/`transform.asr` 注册依赖 T1.9 的 catalog/registry 拆分。

### 10.5 质量门禁（每个里程碑必须通过）

- `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 四项全过。
- 迁移必须 forward-only 且通过迁移 lint；新增索引按规范处理。
- 权限越权回归用例全绿（CI 阻断）。
- 检索评测集报告：每个里程碑更新，M2 起纳入验收。
- 任何"完成"声明必须贴实际命令输出（仓库 `AGENTS.md` 要求）。

---

## 11. 待决策事项清单

| 编号 | 事项 | 建议默认值 | 需确认时间 |
|---|---|---|---|
| D1 | 二开基线：V3 TypeScript 还是 V2 Go fork | V3 TypeScript | N2 提出，N4 拍板 |
| D2 | 对外 `forest_id` / `file_id` / `chunk_id` 的 ID 形态（public_id 还是旧数字 id 映射）与是否保留 `/v3/keapi.*` 兼容 | 对外用稳定字符串 ID；旧数字 id 走 `id_mappings`，兼容端点默认关 | N3 |
| D3 | NATS 是否引入、引入方式（仅唤醒信号 vs 集成事件） | 任务表+租约为权威；NATS 可选后续接入 | N3 |
| D4 | ES 公共集群版本、索引前缀、账号权限 | 申请独立前缀 `kb_<env>_` | N5 前运维确认 |
| D5 | 密函对象存储 SDK 形态与可达性（是否 S3 兼容） | 兼容则复用 S3 适配器，否则新增适配器 | N2 验证 |
| D6 | embedding/rerank/多模态服务的批量、并发、超时与密钥形态 | 批 16；超时 30s；密钥用 `MODEL_*` 引用 | N3 |
| D7 | **音频 ASR 服务不在 11 服务清单**，来源与部署方式待定 | 优先接入公共 ASR 服务；否则 M3 以本地小模型兜底；不阻塞主链路 | N3 |
| D8 | 管理界面交付范围（对齐稿"底座不面向最终用户" vs M3"管理界面"） | 最小管理页（库/文档/任务/切块/授权/审计）或仅接口+调试页 | N4 |
| D9 | 向量相似度阈值、RRF k 与权重默认值；是否启用 `exact` 模式对外默认 | 阈值 M2 用评测集校准；默认 `semantic`（0.7/0.3），k=60 | N4 / M2 验收 |
| D10 | 对外门控口径：Chat/图谱/上下文/表格问答/旧 MCP 工具全部不对外暴露；`PIPELINE_ENABLED=false` | 全部不对外；`/v3/context` 是否保留按上层需要另定 | N4（2026-12-25 更新：`PIPELINE_ENABLED` 已删除，pipeline 唯一入库链路；其余对外门控口径不变） |
| D11 | Excel 处理口径：按表格解析进入切块（用于检索），还是沿用现有 `excel_sheets` 动态表（表格问答） | 检索口径优先：表格解析为 chunk、保留原表头；表格问答不对外 | N3 |
| D12 | 文档级摘要是否在本次范围 | 不在对外接口强制；如上层需要则列为可选任务 | N3 |
| D13 | 切块 token 估算是否引入真实 tokenizer | M1 沿用字符估算，N3 可评估替换（与 embedding 模型 tokenizer 对齐） | N3 |
| D14 | 与仓库 2026-12-15 插件化计划的并行关系 | **按 §7.2 C 方案**：`key + kinds[]` 契约、`PluginCatalog`/`PluginRegistry` 分离、`namespace_plugins` 与门控本期落地（WP11/T1.9）；只挂内置插件（现状仅 3 个阶段 manifest + 本期新增 transform 插件，其余 capability/source manifest 范围见 §7.2.3 N2 注、N4 定），不做市场/动态加载/沙箱；对外仍不开放 profile/run 与插件配置面；`PIPELINE_ENABLED` 保持 `false` | N4（2026-12-25 已取代：开关删除、处理链门控移除、transform 空壳 manifest 删除，见顶部变更注） |

---

## 12. 附：对齐稿与 V3 现状速查（N2 核对用）

- **领域对象**：Forest → `namespaces`；File → `documents` + `document_versions`；Chunk → `passages` + `chunks`；Vector → `chunk_vectors`；Task → `jobs`；Grant → `resource_acl`（+ `role_bindings`/`policy_rules`）；Audit → `audit_logs`。
- **已有能力可直接复用**：对象存储与文档版本、解析回调与 IR、pgvector + tsvector/pg_trgm 检索与权限下推、`jobs` 认领/租约/幂等/重试、Outbox、证据表、模型网关（OpenAI 兼容 chat/embedding/rerank）、REST/MCP 骨架、API Key 网关、审计表。
- **需要新增/改造**：ES 适配器与投影对账、部门/公司主体授权与继承、三维归属与统一过滤封装、Office/图片/视频/音频/HTML 解析与多模态回填、切块 v2、加权 RRF 与检索模式/阈值、`/api/*` 门面与 MCP 最小 5 工具、插件契约与 Namespace 门控（`key + kinds[]`、catalog/registry 分离、`namespace_plugins`，§7.2）、Chat/图谱/流水线配置面门控、文档统计列与内容指纹全局查重、`parsing` 状态与失败重试。
- **需要运维申请**：ES（前缀/账号/权限）、pgvector/pg_trgm 扩展权限、密函/S3 凭证、embedding/rerank/多模态/ASR 服务地址与密钥、NATS（若采用）、内网 npm/PyPI 镜像与 Docker 镜像仓库。
