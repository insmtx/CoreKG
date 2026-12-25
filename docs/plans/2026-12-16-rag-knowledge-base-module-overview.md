# RAG 知识库模块技术选型与代码导览

- 状态：参考文档（二次开发入门）
- 日期：2026-12-16（2026-12-25 同步入库链路：pipeline 唯一化，§3.1/§3.2 已按现行实现改写，设计见 `docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`；其余章节为 2026-12-16 快照，部分"未完成项"后续已落地）
- 依据：当前仓库 V3 代码（`backend/`、`packages/`、`database/`）与 `docs/design/V3_*` 设计文档
- 范围：CoreKG V3 的 RAG 知识库模块（文档接入 → 解析 → 切块 → 索引 → 检索 → 问答），不含语义图谱与前端逐页说明

---

## 0. 先搞清楚仓库现状（最重要）

这个仓库里有**两代实现**，要改的是新的那套：

| 目录 | 身份 | 说明 |
|---|---|---|
| `V2/` | 旧 Go 实现 | **2026-12-02 冻结，只读参考**，不要改 |
| `backend/` `packages/` `frontend/` `database/` | V3 活跃代码 | TypeScript + Singer Framework，**所有新开发在这里** |

V3 的 RAG 相关包（`packages/modules/<context>`）：

```
document   文档/版本/目录/标签/QA对/上传
source     数据源（file/web/database/business_record/api/manual）与同步
processing 解析路由 + Excel/CSV 解析 + Python worker 回调 + IR 校验
pipeline   处理流水线（Processing Profile / Run / Step / 插件编排）
passage    分节切块、Passage/Chunk、Embedding、检索索引 SQL
retrieval  查询改写、混合召回、RRF、rerank、降级
context    上下文拼装（模板、token 预算）+ 表格问答（NL→SQL）
chat       会话/消息/SSE/OpenAI 兼容/5 种问答模式
evidence   证据（可溯源引用）
model-gateway  模型网关（chat / embedding / rerank / extraction）
permission / tenancy / gateway  权限下推 / 租户 / 调用网关
```

外部服务：`backend/corekg`（API 主服务，装配所有模块）、`backend/workers/ts`（TS Worker：Excel 解析、索引、来源同步）、`backend/workers/pipeline`（Python Worker：PDF/txt/md 解析）、`backend/insgraph`（图谱服务）。

开工前建议顺手读的文档（按顺序）：

1. 根 `AGENTS.md`（硬约束、命令）
2. `docs/V3_技术栈.md`、`docs/design/V3_0_模块索引.md`
3. `docs/design/V3_2.2_文档.md` ～ `V3_2.6_上下文与问答.md`、`V3_1.7_模型网关.md`
4. `docs/decisions/2026-12-04-v3-baseline.md`

---

## 1. 技术选型总览（及背后理由）

### 1.1 基础栈

| 能力 | 选型 | 说明 |
|---|---|---|
| 语言/运行时 | TypeScript（strict）+ Node LTS | 前后端统一 TS |
| Monorepo | pnpm + Turborepo | |
| HTTP | Fastify | 路由直接注册在 `/v3/*`、`/internal/v3/*` |
| 校验 | Zod | 请求体、事件、Document IR 全用 Zod |
| DB 访问 | Kysely + `pg` | SQL 优先，无 ORM |
| Schema | SQL 迁移 `database/migrations/` | **SQL 是唯一权威**，只增不改，启动时自动执行 |
| 对象存储 | 外置 S3；本地 MinIO | 原文 + IR JSON 存对象存储，不塞 DB |
| 测试 | Vitest / Playwright | |
| 日志/可观测 | Pino / OpenTelemetry | |

### 1.2 RAG 核心选型：**v1 全部用 PostgreSQL 实现**

这是整个项目最重要的架构决策：**所有基础设施先落 PG，专用库作为"下一阶段的适配器"**，模块只依赖 Port 接口。

| 能力 | Port | v1 实现 | 未来可替换为 |
|---|---|---|---|
| 检索 | `SearchPort`（`modules/retrieval`） | PG `tsvector` + `pgvector` + `pg_trgm` | Elasticsearch |
| 向量 | `pgvector`（`vector(1024)`，HNSW + 余弦距离） | `chunk_vectors` 表 | — |
| 关键词 | `to_tsvector('simple')` 生成列 + GIN；`pg_trgm` `gin_trgm_ops` | `chunks` 表 | — |
| 任务队列 | `JobQueue`（framework） | `jobs` 表 + `FOR UPDATE SKIP LOCKED` + 租约 | NATS JetStream |
| 事件总线 | `outbox_events` + `inbox` + 进程内 `ConsumerRegistry` | 轮询投递 | NATS |
| 缓存 | `CachePort` | PG `cache_entries`（基本未用） | Redis |
| 图查询 | `GraphQueryPort` | 递归 CTE | AGE / Neo4j / Nebula |

部署矩阵（`deployment/env/docker-compose.yml`）：PG 镜像是 `pgvector/pgvector:pg16`（必须带 pgvector + pg_trgm），MinIO 作 S3，另有 Redis/NATS/ES 容器但**默认不启动**，缺失时照常走 PG。

**为什么这样选（设计意图）**：

- 单机/私有化部署简单，一个 PG 搞定全部；
- 所有派生数据（向量、索引）都能从权威表重建；
- 升级路径预留：换 ES/NATS 只需新增 `packages/integrations/` 适配器，业务模块不动；
- 代价：中文分词没有（`simple` 配置 + trigram/ILIKE 兜底）、向量维度硬编码 1024、性能上限有限。

### 1.3 模型接入

- 只有一个驱动：`OpenAiCompatibleDriver`（`packages/integrations/src/model-gateway/openai-compatible.ts`）
  - Chat：`POST {baseUrl}/chat/completions`（含 SSE 流）
  - Embedding：`POST {baseUrl}/embeddings`
  - Rerank：`POST {baseUrl}/rerank`（兼容 Cohere/Jina 的 `results[].index/score`）
- 所以 **OpenAI / DeepSeek / 通义兼容模式 / vLLM / Ollama `/v1`** 都能接，只要 base_url 兼容。
- 通过管理 API（`/v3/models/providers`、`/v3/models/profiles`）配置 `provider` + `profile`；`profile.scene ∈ {qa, embedding, rerank, extraction}`，每个 `(org, scene)` 有唯一 `is_primary`。
- **没有独立的 `embedding_profiles` 表**——所谓 embedding profile 就是 `model_profiles(scene='embedding', is_primary)` 那一行。当前版本**要求维度 = 1024**，否则索引失败（`embedding_dimension_unsupported`）。
- 网关能力：chat 有 fallback profile（流式只在首 token 前可切换）、月度 token/费用配额、进程内 RPM 限流、用量统计、密钥 `secret_ref`（只能读 `MODEL_*` 环境变量）或 AES-GCM 加密存储、`MODEL_PROVIDER_HOST_ALLOWLIST` 防 SSRF。**embedding / rerank 没有 fallback**。

### 1.4 解析链路为什么有 Python Worker

PDF/扫描件依赖 MinerU（OCR/版面分析），属于 Python 生态，所以保留独立 Python 计算服务，不迁 TS。TS 与 Python 之间是 **纯内部 HTTP + JSON**（`x-internal-token`），Python 不碰 DB 和对象存储：轮询 `POST /internal/v3/pipeline/tasks/claim` → `GET .../source` 下载原文 → `POST .../complete` 回传 Document IR JSON。

---

## 2. 领域模型与数据表

### 2.1 核心对象链

```
Source → Document → DocumentVersion → IR（对象存储 JSON）
                              │
                              ├─(文本)─→ Passage → Chunk → ChunkVector
                              │              └─→ Evidence（evidence_type='document_passage'）
                              └─(Excel)→ excel_sheets + 动态表 excel_data_<sheetId>
```

- **IR（Document IR）**：解析统一产物，`blocks` 数组（heading/paragraph/table/figure/formula/list/header/footer），每块带 `id=b1..bn`、`order`、`page`、`bbox`。契约在 `packages/contracts/src/ir/document-ir.ts`。
- **Document / DocumentVersion**：文档是身份，版本是内容；同名文档再上传自动变成新版本；`documents.current_version_id` 指向当前生效版本。
- **Passage**：**检索身份单位**，按 heading 路径分节，一个 section 一个 Passage；保留 `heading_path`、`page_start/page_end`、`block_refs`、`content_type`、`token_count`。
- **Chunk**：**向量/词法检索单元**，一个 Passage 切成 1..N 个 chunk；检索命中 chunk 后按 `passage_id` 聚合取最高分。
- **Evidence**：证据行，问答引用和溯源都指向它。

### 2.2 关键表（`database/migrations/`）

| 表 | 迁移 | 要点 |
|---|---|---|
| `documents` / `document_versions` / `document_nodes` | `v3.0_0006`（+`0010`,`0012`..`0014`, `v3.2_0003/0004`） | 版本状态 `parse_status: uploaded/parsed/failed`、`index_status: pending/indexing/indexed/failed`、`version.status: active/superseded/invalid`、`content_kind: text/excel` |
| `passages` | `v3.0_0009` | `(document_version_id, chunker_version, section_no)` 唯一 |
| `chunks` | `v3.0_0009` | `content_tsv` 生成列 + GIN；`content` GIN trgm；`visibility/acl_read/acl_truncated` 权限下推列 |
| `chunk_vectors` | `v3.0_0009` | **仅当 pgvector 扩展可用时创建**；`embedding vector(1024)`，HNSW `vector_cosine_ops (m=16, ef_construction=64)`，唯一 `(chunk_id, profile_id)` |
| `evidences` | `v3.0_0006` | locator 幂等：`(namespace_id, document_version_id, block_id, evidence_type)` |
| `jobs` / `outbox_events` / `event_consumer_inbox` | `v3.0_0004` | 幂等键 `(queue, idempotency_key)` 部分唯一 |
| `model_providers` / `model_profiles` / `model_calls` / `model_usage` / `model_quotas` | `v3.0_0005` | profile 主唯一约束 |
| `chat_sessions` / `chat_messages` / `chat_feedback` / `chat_favorites` / `chat_projects` | `v3.0_0011`,`0015` | 消息的 `citations jsonb` 存引用快照 |
| `qa_pairs` / `tags` / `uploads` / `lexicon_*` / `excel_sheets` | `v3.0_0008`,`0013`,`0016`~`0018` | |
| `sources` / `source_versions` / `sync_records` | `v3.0_0007` | |
| `processing_profiles` / `pipeline_runs` / `pipeline_steps` | `v3.2_0001`,`0002` | 流水线模式 |
| 语义图谱 `v3.1_0001`~`0007` | | 不在 RAG 主链路 |

> 注意：2026-12-15 已完成 **M1 命名空间底座**——旧的 `workspace` / `space` 概念已删除，统一为 `Organization → Namespace`，隔离列 `namespace_id`（表里原来的 `space_id` 已改名）。很多设计文档里还写 `space`，以 `docs/design/V3_0_命名空间与插件架构.md` 为准。

---

## 3. 入库链路（写路径）

### 3.1 全流程（2026-12-25 单一 pipeline 链路）

```
POST /v3/documents (multipart)
  │  写对象存储 → 事务：documents + document_versions(v1, uploaded/pending)
  │                   + document_nodes + 审计 + outbox(document.uploaded)
  ▼
PipelineStarter.start({origin:"initial"}) —— 幂等键 initial，固化 plan_snapshot
  │  创建 pipeline_runs + pipeline_steps，outbox(pipeline.run.started / pipeline.step.requested)
  ▼
parser-router 阶段 → ParseService.enqueue（payload 带 runId/stepId/stepNo/attemptNo/chain）
  ├─ pdf / txt / md / 图片 / 视频 / 音频 → job: queue=parse        → Python worker
  ├─ docx / pptx / html / doc / ppt     → job: queue=parse_document → TS worker
  └─ xlsx / csv / xls                   → job: queue=parse_excel    → TS worker
  │
  ▼ 解析完成（POST /internal/.../complete，回传并校验 IR，写对象存储 ir.json）
document_versions.parse_status = 'parsed'，outbox(document.parsed)（仅表示解析完成）
  + pipeline.step.completed（同一事务，附 ir artifact 与 attempt_no）
  ▼
orchestrator 校验 Artifact 契约 → 推进 passage.index 阶段
job: queue=index, document.index → PassageService.buildVersion（staged）
  1. 读 IR → 分节 → Passage → Chunk（status='staged'，run_id 隔离，检索不可见）
  2. 若 pgvector + embedding profile 可用：调网关 embed → 写 chunk_vectors
     否则 chunk.status='lexical'（仅关键词可检索）
  ▼
passage.publish 阶段：校验 fencing（run.fence_token = pipeline_generation）后单事务
  原子激活本 run passages、写证据、切换当前版本
  → 旧版本/同版本其他 run 产物失效
  ▼
outbox(document.published / passage.created / index.switched) → 下游（如图谱抽取）
```

Excel 版本不经 index：默认模板 `parser-router → excel.publish`，由 `excel.publish` 消费 `ir` 直接发布。重解析（`POST /api/file/:id/reparse`）以 `origin="reparse"` 新建 run（幂等键取请求或自动生成），历史 run 保留；失败步骤可 `POST /v3/pipeline-runs/:id/retry` 同 run 重试。

### 3.2 单一编排路径

`PIPELINE_ENABLED` 开关与旧事件驱动固定链路（`document.parsed → passage-index` 消费者）已于 2026-12-25 删除，pipeline 是唯一入库链路：

| 项 | 现状 |
|---|---|
| 触发 | 上传/新版本/source 同步统一 `PipelineStarter.start({origin:"initial"})`；重解析 `origin:"reparse"` 每次新建 run（`idempotency_key` 幂等） |
| 步骤推进 | `orchestrator` 按 `processing_profiles.stages` 线性推进，profile 带 `purpose` 终态校验与 Artifact 类型契约：文本默认 `parser-router → passage.index → passage.publish`，Excel 默认 `parser-router → excel.publish` |
| 插件清单 | 阶段插件 `parser-router@1.0.0`、`passage.index@1.0.0`、`passage.publish@1.0.0`、`excel.publish@1.0.0`（`stage: true`）；`parser.*` 保留用于解析路由与配置校验（非阶段）；处理链不受 Namespace 插件启停门控，Handler 缺失明确失败 `handler_unavailable` |
| 代码 | `packages/modules/pipeline/src/application/orchestrator.ts`、`dispatcher.ts`；`passage` 仅保留删除/投影类消费者 |

### 3.3 解析器矩阵

| 格式 | 解析器 | 执行端 | 产出 |
|---|---|---|---|
| PDF | `mineru` | Python worker → HTTP 调外部 MinerU 服务（`MINERU_ENDPOINT`，空则不支持 PDF） | IR（含 heading/table/figure/bbox） |
| txt / md | `plaintext` | Python worker（空行分段） | IR（全 paragraph，page=1） |
| xlsx / csv | `excel` | **TS worker**（`processing/infrastructure/excel-parser.ts`） | `excel_sheets` + 动态表 `excel_data_<id>`，**不切 passage** |
| 其他（docx/pptx/图片/HTML/OFD…） | 不支持 | 直接标 `parse_status='failed'` | |

解析路由：`packages/modules/processing/src/domain/parser-router.ts`。
Excel 限制：50 sheet / 1,000,000 单元格，表头取首个非空行。

### 3.4 切块策略（`packages/modules/passage/src/application/chunker.ts`）

确定性算法（同输入必同输出）：

1. **分节**：按 `heading` 块维护标题栈，生成 `heading_path`；丢弃页眉页脚；标题前内容单独成节。
2. **Passage**：section 内所有可渲染块拼接，内容前拼 `标题 / 子标题` 路径；表格按行 `" | "` 渲染；记录页码范围和 `block_refs`。
3. **Chunk**：预算 `MAX_CHUNK_TOKENS = 512`（**token 用 `ceil(字符数/2)` 估算**，非真实 tokenizer，见 `domain/estimate.ts`）：
   - 表格块独占成 chunk，超长按行拆且**每片保留表头**；
   - figure 独占一块；
   - 超长文本按中文句末标点/换行切句再聚合，仍超则按字符硬切（≤1024 字符）。
4. 位置定位在 **Passage + Evidence** 级（chunk 表没有页码/bbox）。
5. `CHUNKER_VERSION='v1'`；重跑按 section upsert、`chunks` 全删重建。

### 3.5 Embedding 生成

- `PassageService.embedChunks`（`passage-service.ts:257`）→ `ModelGatewayService.embed`：
  - 每批最多 64 条；批失败降级逐条重试；仍失败返回 `null` → 该 chunk `status='failed'`（其余照常，版本仍 `indexed`，可关键词检索）。
  - 返回向量长度必须等于 `profile.dimensions`（当前必须 1024）。
- 补嵌：内部接口 `POST /internal/v3/index/reembed` → job `index.reembed` → `PassageService.reembed`，每批 64 条把 `lexical/failed` chunk 补齐为 `embedded`，最多 20 轮。
- 多向量空间隔离：`chunks.profile_id` + `chunk_vectors.profile_id`，检索时按 profile 过滤。

### 3.6 两条额外入库入口

- **数据源同步**：`POST /v3/sources/:id/sync` → job `source.sync`（TS worker）→ `SyncService.run` 分页拉取 → 内容 sha256 去重 → 复用 `documents.create/addVersion` → 全量同步时软删缺失文档。目前**只有手动触发**，`schedule_cron` 字段没用起来。
- **QA 对**：`/v3/qa-pairs` 直接写 `qa_pairs` 表（含 Excel/CSV 导入），**不走解析/向量/事件**，检索时由 `postgres-qa-search.ts` 单独按关键词召回。

---

## 4. 检索链路（读路径）

入口：`POST /v3/retrieval/query`（对外，public_id）；内部 `/internal/v3/retrieval/query`。
核心：`packages/modules/retrieval/src/application/retrieval-service.ts`。

```
1. 参数校验 → (单 namespace 时) 词表改写：同义词替换 + 行业名词追加描述（确定性替换，不调用模型）
2. 权限：permission 算可达 namespace，拒绝的进 skipped_spaces；显式 deny 的 document 进 denied_document_ids
3. Query embedding（主 embedding profile；无 pgvector/profile/失败 → vector_unavailable）
4. 并发召回（Promise.allSettled，任一失败不拖垮整体）：
   - 关键词 SQL：content_tsv @@ plainto_tsquery('simple', q)
                 OR content % q (pg_trgm) OR content ILIKE '%q%'
                 score = greatest(ts_rank_cd, similarity)
   - 向量 SQL：embedding <=> q 余弦距离，HNSW 候选 over-fetch 500~1000，
                强制 enable_seqscan=off 走索引
   - QA 对 SQL：qa_pairs.question 同上关键词打分
   三者都强制过滤：org_id、namespace_id ∈ 允许集、documents.current_version_id = v.id、
   status='active'、chunk.status IN ('embedded','lexical')、ACL 列下推
5. RRF 融合（k=60，score = Σ 1/(60+rank)），按 passage_id 聚合取最高分
   QA 结果不走 RRF，直接置顶（分数 1 + rawScore）
6. acl_truncated=true 的候选取回后逐文档 check 回退校验（fail closed）
7. Rerank：前 50 条送主 rerank profile；无 profile / 失败 → rerank_unavailable 保留 RRF 顺序
8. 装配 evidence（一条 SQL 批量查 evidences）→ 输出 items + degraded[] + tookMs
```

关键参数与点（都在 `retrieval-service.ts`）：`topK` 默认 10（1~100），每路候选 `clamp(topK*4, 50, 200)`，`RRF_K=60`，`RERANK_CANDIDATES=50`；所有 SQL 内设 `statement_timeout=2000ms`。

**降级标记**（不会静默失败）：`rerank_unavailable | vector_unavailable | timeout_partial | all_retrievers_failed | skipped_spaces | mode_fast_fallback | qa_unavailable`。全部检索器失败 → 503。

**检索模式**：只实现了 `fast`；请求 `adaptive`/`agentic` 会降级为 `fast` 并标记 `mode_fast_fallback`。

**权限下推**（硬约束，任何返回知识的接口都必须遵守）：

- namespace 级：请求入口逐个 `authorizer.check(read, space)`；
- 文档级 deny 列表 `deniedDocumentIds` 下推到 SQL；
- chunk 级：`acl_truncated OR visibility='space' OR acl_read && subjectIds`；
- 禁止"先取后滤"。

---

## 5. 问答链路（Context → Chat）

### 5.1 Context 组装

`POST /v3/context/resolve` → `packages/modules/context/src/application/context-service.ts`

- 模板**写死在代码里**（`domain/templates.ts`）：只有 `qa`、`after_sales` 两种 `task.type`。
- 用 `subjects[].name + 模板关键词` 调 `retrieval.query(mode=fast, topK=50)`；
- 按模板打分（`qa`: 0.6×检索分 + 0.4×时效衰减；`after_sales`: 0.8×检索分 + 0.2×主语命中）；
- 按 `passagePublicId` 去重，按 token 预算（默认 8000，上限 32000）**整条丢弃、不截断**，返回 `droppedItems` 和带 `evidence` 的 items。不持久化。

### 5.2 Chat 模式（`packages/modules/chat/src/domain/mode.ts`）

| 模式 | 实现 | 说明 |
|---|---|---|
| `forest` | `AnswerService.prepareForest` | 默认 RAG：`context.resolve(qa)` → 资料拼 `[n] content` → 系统提示要求只依据资料并在句末标 `[n]` → 调 LLM；引用来自 `evidence[0]`，非模型生成 |
| `direct` | `prepareDirect` | 不检索，直接调 LLM |
| `forest_agent` | `AgentAnswer` | 最多 3 轮模型决策：模型输出 JSON `{"action":"search"\|"answer"}`，最多 2 轮补充检索 |
| `excel` | `ExcelQaService` | 表格问答，见 §6 |
| `graph` / `agent` | 501 `capability_unavailable` | 未开放 |

**注意**：`prepareForest/prepareDirect` 的 prompt **只包含当前问题，没拼会话历史**——多轮对话上下文未实现。

### 5.3 会话、SSE 与引用

- `chat_sessions.namespace_ids bigint[]` 可跨多个 namespace；每轮检索时现算权限，不缓存。
- 先落库再输出：收到问题即写 `role=user(status=completed)` 和 `role=assistant(status=streaming)`，完成置 `completed`、错置 `failed`、断开置 `aborted`。
- SSE（`chat.routes.ts:555-635`）：`reply.hijack()` 手写 `text/event-stream`；事件序列 `message → delta* → references → done`，错误发 `error`；`request.raw.on("close")` 触发 `AbortController` 取消上游模型流。首字节前出错（429/501/503）仍返回普通 JSON。
- `forest`/`direct` 流式真增量；`excel`/`forest_agent` 是算完后一次性发单个 delta。
- 消息的 `citations jsonb` 存引用快照（public_id 列表），生成后不再重算。
- OpenAI 兼容 `POST /v3/chat/completions`：不落库、不存历史，只取 `messages` 最后一条 user；`namespace_ids` 为空强制 `direct`；非流式返回标准外壳 + 顶层 `references/degraded/usage/trace_id`；流式末尾带 `finish_reason`、`references`、`[DONE]`。
- 其他路由：会话 CRUD/项目/消息列表游标/反馈/收藏。

---

## 6. 表格问答（Excel/CSV）

实现是 **NL → LLM 生成 SQL → 只读执行 → LLM 总结**（`context/src/application/excel-qa-service.ts`）：

1. 导入时每张 sheet 建真实 PG 表 `excel_data_<sheetId>(row_no bigint, c1 text, c2 text, ...)`，`excel_sheets.columns` 保存表头→物理列名映射。
2. 第一轮 LLM（scene=qa）：提示给出每张表的 DDL、列映射和问题，要求只输出一条 PostgreSQL `SELECT/WITH`。
3. 多重守卫：`extractSelect` 去围栏；`readOnlySelectError` 检查单语句、禁写关键字、表白名单；执行包在 `select * from (<sql>) limit 200`，事务内 `set transaction read only` + `statement_timeout 30s`。
4. 0 行直接答"没有找到结果"；否则第二轮 LLM 根据最多 200 行 JSON 结果用中文作答。
5. 入口：`POST /v3/excel/ask`、chat 的 `excel` 模式、`/v3/chat/completions` 的 `mode: "excel" + sheet_public_ids`；均校验 namespace 归属和 sheet 所属文档的 read 权限。

---

## 7. 入口速查（二次开发最常碰的）

### 7.1 HTTP（都在 `backend/corekg` 装配，无统一前缀）

- 文档：`POST/GET /v3/documents`、`/v3/documents/:id/versions`、`POST .../versions/:vid/current`、`GET .../passages`、`/v3/documents/tree`、`/v3/nodes`
- 检索：`POST /v3/retrieval/query`、`/v3/context/resolve`、`/v3/lexicon/*`
- 问答：`/v3/chat/sessions*`、`POST /v3/chat/completions`、`/v3/excel/ask`
- 模型：`/v3/models/providers|profiles|quotas|usage`、`/v3/embeddings`、`/v3/rerank`
- 证据：`GET /v3/evidences/:public_id`
- 内部（`x-internal-token`，`INTERNAL_API_TOKEN` 空则不注册）：`POST /internal/v3/pipeline/tasks/claim|:id/complete|:id/fail`、`GET .../source`、`POST /internal/v3/retrieval/query`、`POST /internal/v3/index/versions/:vid`、`POST /internal/v3/index/reembed`
- 兼容/MCP：`POST /v3/keapi.*`（`Search/ListFile/UploadFile/CreateChat`，可用 `LEGACY_ENDPOINTS` 关）、`POST /v3/mcp`（工具定义在 `packages/contracts/sdk/src/mcp.ts`：`search`、`retrieve`、`resolve_context`、`get_evidence`、`create_chat*`…）

### 7.2 Job 队列（`jobs` 表）

| queue | job_type | 谁消费 |
|---|---|---|
| `parse` | `document.parse` | Python worker |
| `parse_excel` | `document.parse_excel` | TS worker |
| `index` | `document.index` / `index.reembed` | TS worker |
| `source_sync` | `source.sync` | TS worker |
| `extract` | 图谱抽取 | TS worker / insgraph |

### 7.3 Outbox 事件

`document.uploaded / version_created / parsed / parsed_failed / deleted`、`passage.created / invalidated`、`index.switched`、`pipeline.step.requested / completed / failed`、`pipeline.run.completed / failed`、`source.synced`。

### 7.4 进程分工

API 进程（`backend/corekg`）不消费 job/outbox；`backend/workers/ts` 的 `main.ts` 跑 `JobRuntime` + `OutboxPublisher`，订阅 `JOB_QUEUES`（默认 `parse_excel,source_sync,index,extract`），并发 `JOB_CONCURRENCY=2`。

---

## 8. 二次开发指南

### 8.1 改某块功能去哪找

| 要改的东西 | 代码位置 |
|---|---|
| 上传/版本/目录/删除/切换当前版本 | `packages/modules/document` |
| 解析路由、新增解析器、IR 校验 | `packages/modules/processing`；Python 解析器在 `backend/workers/pipeline` |
| 切块算法、token 估算、Passage/Chunk 入库 | `packages/modules/passage`（`chunker.ts`、`passage-service.ts`） |
| 检索召回 SQL / 新召回器 | `passage/src/infrastructure/postgres-passage-search.ts`（SQL）；`retrieval`（编排/融合/降级） |
| RRF、rerank、topK 等参数 | `packages/modules/retrieval/src/domain/rrf.ts`、`application/retrieval-service.ts` |
| 上下文模板/预算、Excel 问答 | `packages/modules/context` |
| 问答模式、prompt、SSE、OpenAI 兼容 | `packages/modules/chat`（`answer-service.ts`、`prompt.ts`、`interfaces/`） |
| 模型供应商/路由/配额/降级 | `packages/modules/model-gateway`；协议适配 `packages/integrations/src/model-gateway` |
| 新增表 | `database/migrations/`（新增 `v3.x_xxxx__name.sql`，只增不改）+ 重新生成 Kysely 类型 |
| 装配/依赖注入 | `backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts` |
| 前端 | `frontend/web/src`（`api/v3`、`pages`、`stores`） |

### 8.2 必须遵守的约定（AGENTS.md 硬约束）

- **分层**：`interfaces → application → domain`；`infrastructure → domain/application ports`；禁止反向依赖。业务只在 `packages/modules/<context>/src/{domain,application,infrastructure,interfaces}`；`backend/*` 只做组装。
- **模块边界**：外部只从 `@corekg/<module>` 包名导入（`src/index.ts`），不能深层导入；跨模块走 Port 注入或事件，不跨库 join。
- **ID**：内部一律 `bigint` `id`；对外用 `public_id`（12 位 base62，框架统一生成）；接口层把 public_id 解析成内部 id 再调域服务；域服务签名不接受 public_id。
- **隔离**：新表必须带 `org_id`、`namespace_id`（或可推导外键），建 `(namespace_id, status)` 索引。
- **权限**：任何返回知识的接口（含计数/聚合/联想词）都必须带权限过滤，且下推到 SQL。
- **事务**：边界在 application 层；跨 PG 与外部存储用 Outbox + 异步，不做分布式事务。
- **单一基础设施**：连接池/日志/事件/配置/模型网关复用 `packages/framework` 与 `packages/integrations`；DB 连接和事务走框架，不另起。
- **配置**：密钥不进库，只提交 `*.example`；生成文件（OpenAPI、客户端、DB 类型）不手改。
- **完成标准**：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`（或 `make check`）四项全过；测试连真实中间件时用 env 守卫，缺环境 skip。
- ESLint Boundaries 会拦截越界依赖；TypeScript strict，禁止用 `any` 绕过。

### 8.3 近期进行中的架构变化（务必知道）

`docs/plans/2026-12-15-plugin-database-implementation.md`（2026-12-16 确认）正在把一切**能力插件化**：标签、词表、表格、QA、图谱、`source.database`、处理阶段等都改成 `PluginManifest` 声明 + `namespace_plugins` 安装/启停/配置 + 运行期 `NamespacePluginGate` 门控。模块边界不变（插件由对应 module 提供），但如果你要新增的是"namespace 级能力/来源/处理阶段"，**应该按插件契约接入而不是直接加路由**。新增插件前先读 `docs/design/V3_0_命名空间与插件架构.md` 与该 plan。

另外注意：文档里叫 `space` 的地方，代码里现在都是 `namespace`。

### 8.4 本地跑起来

```bash
pnpm install
# 只起中间件（PG + MinIO）：
podman-compose -f deployment/env/docker-compose.yml up -d postgres minio   # 或 docker compose
cp deployment/env/env.example deployment/env/.env   # 填 BOOTSTRAP_* 与 MODEL_ENCRYPTION_KEY
make up            # 全栈：PG/MinIO/corekg/worker/pipeline/web
make demo          # 离线假模型演示全链路
```

启动后通过管理 API 注册 provider/profile（必须有一个 `scene=embedding`、`dimensions=1024` 的主 profile，以及 `qa`、可选 `rerank`），否则只能走 `direct` 和纯词法检索。

---

## 9. 已知短板 / 高价值二次开发切入点

按性价比排序，这些是代码里明确的未完成项（很多是注释标注的 shortcut）：

1. **多轮对话上下文未拼入 prompt**（`answer-service.ts`、`openai.routes.ts`）——会话有历史表但模型看不到。
2. **Adaptive / Agentic 检索未实现**——只有 Fast；无 Query Analyzer/Planner/Evaluator、无图/事实检索器、无检索日志表。
3. **embedding / rerank 无 fallback**；流式无 idle timeout；RPM 限流是进程内（多副本不共享）；流式 prompt tokens 记为 0。
4. **嵌入维度硬编码 1024**（`vector(1024)` + 校验），换非 1024 维模型就必须改迁移/领域常量与索引。
5. **`reembed` 未按 profile_id 过滤**（`postgres-passage.repository.ts:184`），多 embedding profile 并存时可能张冠李戴。
6. **中文全文检索质量**：`simple` 配置不做中文分词，靠 pg_trgm + ILIKE，长文档召回和排序一般；可按 `SearchPort` 接 ES（`docs/V3_技术栈.md` 已列为下一阶段适配器）。
7. **解析失败不重试**（`ParseService.fail` 直接终态），无"重新解析"接口；`parse_status='parsing'` 从未写入；Office（docx/pptx）/OCR/HTML/JSON 解析器未实现。
8. **非流水线模式下 Excel 版本不会发布为当前版本**（`passage-index` 消费者跳过非 text，也没有别的消费者收尾）。（2026-12-25 已解决：非流水线模式删除，Excel 经 `excel.publish` 阶段发布。）
9. **流式引用编号与 references 可能错位**：`prepareForest` 按全部 item 编号 `[n]`，但只有有 `evidence[0]` 的才 push 引用。
10. **定时同步未实现**（`sources.schedule_cron` 只存不调度）；Excel 旧版本物理表被直接 drop，不支持版本回切。
11. `graph`/`agent` 会话模式 501；`evaluation` 模块后置；QA 对没有版本/索引状态。
