# M3 语段、索引与检索 — 任务级实施计划

> **2026-12-25 取代注**：pipeline 已成为唯一入库链路，索引由 `passage.index` 阶段推进触发（staged 产物 + `passage.publish` 原子发布），旧 `document.parsed → passage-index` 消费者与 `PIPELINE_ENABLED` 开关已删除。本文的索引触发描述为历史快照，现行口径见 `docs/design/V3_2.4_语段与索引.md` 2026-12-25 回写与 `docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`。

- 状态：执行中
- 上游计划：`docs/plans/2026-12-04-v3-v2-parity.md` 第七节
- 设计出处：`docs/design/V3_2.4_语段与索引.md`、`docs/design/V3_2.5_检索.md`
- 依赖：M2（文档版本、IR、证据、model-gateway embed/rerank）
- 技术栈：TypeScript + Singer；PG + pgvector + pg_trgm，本期不做 ES

## 目标与边界

上传/解析后的文本版本经 Passage/Chunk 切分、Embedding 写入 PG，再由 Fast 混合检索（向量 + 关键词 → RRF → rerank）返回带版本与证据的结果。仅 PG 即可完成索引与检索；pgvector、rerank、部分检索器不可用时降级并标注。

本期做：

- `passages`、`chunks`、条件式 `chunk_vectors` 表与索引。
- TS 切块（IR section → Passage → chunk），同输入结果稳定。
- 索引服务：调 `document.parsed` → 建 Passage/Chunk → Embedding → 切换当前版本。
- Fast 检索：Vector + Keyword、RRF(k=60)、rerank 前 50、按 Passage 聚合、证据装配、权限下推。
- 内部 `/internal/retrieval/query`、对外 `/v3/retrieval/query`。
- 降级标记与 `/healthz` 的 `retrieval.vector` / `reason`。
- `reembed` 内部任务，补齐 `lexical/failed` chunk。

本期不做：ES 后端、多向量、Query Analyzer/Planner/Evaluator、Agentic/Adaptive 的真实多轮、chunk 级 ACL 增量更新、非 1024 维、Text2SQL、检索日志表。

## 关键裁决（写代码前已定）

1. **Passage 是检索单位，Chunk 是向量载体**。同一 Passage 多 chunk 只保留最高分。
2. **Embedding Profile 复用 `model_profiles(scene='embedding', is_primary)`**，不新建表。`ModelGatewayService` 增加公开的 `primaryProfile(orgId, scene)`；passage 通过注入的 gateway 实例读取。
3. **无 Embedding Profile 或 pgvector 时仍可索引**：chunk 写入但 `profile_id IS NULL`、`status='lexical'`，关键词可检索；`chunk_vectors` 表只在扩展可用时由迁移创建。
4. **只支持 `vector(1024)`**。Profile 维度不是 1024 时索引失败并给出明确原因，不写向量。
5. **版本切换由 document 模块负责**：新增内部方法 `switchCurrentVersion`，同一事务翻转 `current_version_id`、旧版本置 `superseded`、发 `index.switched`。`index.switched.embedding_profile_id` 改为可空（Excel/手工切换没有 embedding profile）。
6. **检索 SQL 放在 passage 包，retrieval 只做编排**：`@corekg/passage` 导出 `PassageSearchPort` 与 `PostgresPassageSearch`；retrieval 通过端口调用，不直接读 passage 表。
7. **权限**：retrieval 对每个请求空间调用 permission `check`（同时覆盖 API Key scope 与 RBAC）；显式 deny 的 document id 作为 `deniedDocumentIds` 下推到 SQL；`acl_truncated=true` 的候选取回后逐文档调用 `check` 回退，失败即丢弃（fail closed）。
8. **索引触发**：worker 消费 `document.parsed(kind='text')`，提交 `document.index` job（幂等键 `index:{versionId}:v1`），job handler 执行建索引。Excel 事件忽略。
9. **当前版本指针参与检索过滤**：`documents.current_version_id = document_versions.id`，且 `version.status='active'`、`passages.status='active'`、`chunks.status IN ('embedded','lexical')`、`documents.status='active'`。
10. **降级不静默**：`degraded[]` + `/healthz` + 启动 WARN。全部检索器失败返回 503，不返回空结果冒充没找到。

## 数据模型（`database/migrations/v3.0_0009__create_passages.sql`）

`passages`

| 列 | 类型 | 约束 |
| --- | --- | --- |
| id / public_id | bigserial / varchar(16) | uk_public_id |
| org_id / space_id / document_id / document_version_id | bigint | 后两者 FK `ON DELETE CASCADE` |
| section_no | int | ≥1 |
| heading_path | text[] | default '{}' |
| content | text | not null |
| content_type | varchar(16) | `text/table/figure/mixed` |
| token_count | int | ≥0 |
| page_start / page_end | int | nullable |
| block_refs | text[] | default '{}' |
| chunker_version | varchar(16) | default 'v1' |
| status | varchar(16) | `active/invalid` |
| created_at / updated_at | timestamptz | |

- `uk_passages_section(document_version_id, chunker_version, section_no)`
- `idx_passages_space_status(space_id, status)`、`idx_passages_version(document_version_id)`

`chunks`

| 列 | 类型 | 约束 |
| --- | --- | --- |
| id / public_id | bigserial / varchar(16) | uk_public_id |
| org_id / space_id / document_id / document_version_id | bigint | 隔离列 |
| passage_id | bigint | FK passages `ON DELETE CASCADE` |
| profile_id | bigint | **nullable**；NULL = lexical |
| chunker_version | varchar(16) | default 'v1' |
| sequence | int | ≥0 |
| content | text | not null |
| content_tsv | tsvector | generated `to_tsvector('simple', content)` stored |
| token_count | int | ≥0 |
| visibility | varchar(16) | `space/restricted`，default `space` |
| acl_read | bigint[] | default '{}' |
| acl_truncated | boolean | default false |
| status | varchar(16) | `pending/embedded/lexical/failed/invalid` |
| created_at / updated_at | timestamptz | |

- `uk_chunks_seq(passage_id, profile_id, sequence) NULLS NOT DISTINCT`
- `idx_chunks_space_status(space_id, status)`
- `idx_chunks_tsv USING gin(content_tsv)`
- `idx_chunks_trgm USING gin(content gin_trgm_ops)`

`chunk_vectors`（只在 `pg_extension` 有 `vector` 时创建）

| 列 | 类型 |
| --- | --- |
| chunk_id | bigint FK chunks `ON DELETE CASCADE` |
| profile_id | bigint not null |
| embedding | vector(1024) not null |
| updated_at | timestamptz |

- `uk_chunk_vectors(chunk_id, profile_id)`
- `idx_chunk_vectors_hnsw USING hnsw (embedding vector_cosine_ops) WITH (m=16, ef_construction=64)`

迁移内先 `CREATE EXTENSION IF NOT EXISTS pg_trgm`（contrib 标准件，缺失即失败）；vector 用 `pg_available_extensions` 探测后 `CREATE EXTENSION IF NOT EXISTS vector`，再在 `DO $$ ... $$` 中条件建表与 HNSW。

## 任务

### 3.1 Schema 与迁移

**文件**

- 新增 `database/migrations/v3.0_0009__create_passages.sql`
- 新增 `packages/modules/passage/package.json`、`tsconfig.json`、`tsconfig.build.json`
- 新增 `packages/modules/passage/tests/schema.integration.test.ts`

**测试**

- 建临时 schema，跑全部迁移，断言三张表/关键列/唯一索引存在。
- 插入 org/space/document/version/model_profile/passage/chunk，验证：
  - 同 `(version, chunker_version, section_no)` 重复插入失败。
  - 同 `(passage, profile_id=NULL, sequence)` 重复插入失败（NULLS NOT DISTINCT）。
  - `content_tsv` 由 content 自动生成，`plainto_tsquery('simple', ...)` 可命中英文。
  - `content % '报销'` 走 trigram（`pg_trgm` 已装）。
  - `chunk_vectors` 存在时 `embedding vector(1024)` 写入/读取成功；不存在时跳过该断言。
  - 删除 `document_versions` 行级联删除 passages/chunks/chunk_vectors。

**命令**

```bash
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/passage test -- tests/schema.integration.test.ts
```

**Expected**：schema 用例通过；pgvector 可用时 `chunk_vectors` 用例通过。无 pgvector 环境记为 skip，并在进度账本登记。

**提交**：`feat(passage): add passage and chunk schema`

### 3.2 切块（domain）

**文件**

- `packages/modules/passage/src/domain/passage.ts`：`CHUNKER_VERSION = "v1"`、`MAX_CHUNK_TOKENS = 512`、`EMBED_DIMENSIONS = 1024`、`PassageDraft`、`ChunkDraft`。
- `packages/modules/passage/src/application/chunker.ts`：`buildPassages(ir: DocumentIr): PassageDraft[]`（domain 不能 import contracts，所以纯函数放 application）。
- `packages/modules/passage/src/domain/estimate.ts`：`estimateTokens(text)`（`ceil(chars / 2)`，注释 `shortcut:`）。
- `packages/modules/passage/tests/chunker.test.ts`

**规则**

- 按 `order` 遍历 IR；`header/footer` 丢弃。
- 每个 `heading` 开新 section；维护 heading 栈生成 `heading_path`。
- 首个 heading 之前的 block 进 section 0（heading_path `[]`）。
- `table` 渲染为按行 ` | ` 连接、行间 `\n`；`figure` 用 caption，空 caption 用 `[figure]`。
- Section content 以 heading_path 行 + block 文本组成；`content_type` 为 `text/table/figure/mixed`。
- chunk 按 block 边界累积到 ≤512 估算 token；`table/figure` 不与其他 block 混在同一 chunk；超长表格按行拆分，超长文本按换行/句号再硬切。
- 输出只依赖 IR，不读时间/随机；重复调用深度相等。
- section_no 从 1 连续递增；chunk sequence 在 Passage 内从 0 连续递增。

**测试**

- 丢弃 header/footer。
- 两级 heading 的 heading_path 正确；heading 后新 passage。
- 表格、图片各自独占 chunk。
- 长段落切分且每 chunk 估算 ≤512；超长表格拆多 chunk。
- 同一 IR 调两次 `toEqual`。
- 只有 header/footer 的 IR 返回空数组。

**命令**

```bash
pnpm --filter @corekg/passage test -- tests/chunker.test.ts
```

**提交**：`feat(passage): chunk IR by heading and block boundaries`

### 3.3 Passage 仓储与索引服务

**文件**

- `packages/modules/passage/src/application/ports.ts`
- `packages/modules/passage/src/application/passage-service.ts`
- `packages/modules/passage/src/infrastructure/postgres-passage.repository.ts`
- `packages/modules/passage/tests/passage-service.test.ts`（DB）

**签名**

```ts
export interface PassageVersionContext {
  versionId: number; documentId: number; orgId: number; spaceId: number;
  versionNo: number; documentPublicId: string; versionPublicId: string;
  irUri: string; contentKind: "text" | "excel"; parseStatus: string;
  versionStatus: "active" | "superseded" | "invalid";
  indexStatus: "pending" | "indexing" | "indexed" | "failed";
}

export interface DocumentIndexPort {
  setIndexStatus(input: {
    versionId: number;
    status: "indexing" | "indexed" | "failed";
    error?: string;
  }): Promise<void>;
  switchCurrentVersion(input: {
    orgId: number; spaceId: number; documentId: number; versionId: number;
    actorId: number; embeddingProfileId: number | null;
  }): Promise<{ previousVersionId: number | null }>;
}

export interface PassageEvidence {
  orgId: number; spaceId: number; documentId: number; documentVersionId: number;
  passageId: number; blockId: string; page: number | null; bbox: unknown;
  content: string;
}
export interface EvidenceWriter { writePassages(items: PassageEvidence[]): Promise<void>; }

export interface PassageServiceDeps {
  db: Db;
  storage: ObjectStoragePort;
  repository: PassageRepository;
  outbox: OutboxWriter;
  documents: DocumentIndexPort;
  gateway: ModelGatewayService;
  evidence: EvidenceWriter;
  now?: () => Date;
}

export class PassageService {
  buildVersion(input: { versionId: number; actorId?: number }): Promise<{
    passageCount: number; chunkCount: number;
    embeddedCount: number; failedCount: number; profileId: number | null;
  }>;
  reembed(input: { orgId: number; profileId: number; batchSize?: number }): Promise<{
    embedded: number; failed: number;
  }>;
  invalidateVersion(input: { versionId: number }): Promise<number>;
}
```

**`buildVersion` 流程**

1. 读版本上下文；非 `text`、非 `parsed`、非 `active` 直接返回 0（Excel 不索引）。
2. 从 storage 读 `irUri` → JSON → `documentIrSchema.parse`，校验 `document_version_id`。
3. 解析主 embedding profile：`gateway.primaryProfile(orgId, "embedding")`；维度非 1024 → `setIndexStatus(failed, "embedding_dimension_unsupported")` 后返回/抛错。
4. `setIndexStatus(indexing)`。
5. `buildPassages(ir)`；事务内逐 Passage upsert（保留 id），逐 chunk upsert，删除该 Passage 超出的旧 sequence，写 chunk 字段（`profile_id = profile?.id ?? null`，初始 `pending`，有 profile 时先不置 lexical），发 `passage.created`。
6. 有 profile 且 pgvector 可用：按 64 条一批 `gateway.embed`，成功行 `chunk_vectors` upsert + chunk `embedded`，失败行 `failed`；无 profile 或 vector 不可用：chunk 置 `lexical`。
7. 事务内 `setIndexStatus(indexed)`；调 `documents.switchCurrentVersion(..., embeddingProfileId: profile?.id ?? null)`；发 `passage.created` 已在上一步完成。
8. 若 `previousVersionId` 非空，`invalidateVersion(previousVersionId)`（passages/chunks 置 invalid、删向量、发 `passage.invalidated`）。
9. 证据：为每个 Passage 写 `document_passage` 证据（`blockId = block_refs[0]`、page=page_start、bbox=首块 bbox、content=passage.content）。重跑幂等由证据 locator 唯一索引保证。
10. 任何异常：`setIndexStatus(failed, message)` 后抛出，让 job 重试。

**`reembed`**：取 `profile_id IS NULL AND status IN ('lexical','failed')` 或同 profile `status='failed'` 的 chunk，按 64 批 embed；成功写向量、置 `profile_id`/`embedded`，失败保持 `failed`；无 pgvector 抛 409。

**测试**

- 构造真实 document/version + IR JSON 写 local storage，无 profile → `passages/chunks` 写入、chunk `lexical`、版本 `indexed`、`current_version_id` 指向该版本。
- 有 profile（fake gateway embed 返回 1024 维）→ chunk `embedded`、`chunk_vectors` 有行、`index.switched` payload profile id 正确。
- 重复 `buildVersion`：passage id 不变、chunk 数量不增、证据不重复。
- embed 返回 null 的行 → status `failed`，其余 `embedded`。
- 维度非 1024 → 版本 `failed`、无向量。
- 第二个版本索引后，旧版本 `superseded`、旧 Passage 失效、检索侧（后续任务）不命中。
- `reembed` 把 lexical chunk 补成 embedded。
- Excel 版本调用返回 0 且不改状态。

**命令**

```bash
pnpm --filter @corekg/passage build
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/passage test
```

**提交**：`feat(passage): index parsed IR into passages and vectors`

### 3.4 Document 切版本端口、事件与 worker 接线

**文件**

- 改 `packages/modules/document/src/application/document-service.ts`
- 改 `packages/modules/document/src/application/ports.ts`
- 改 `packages/modules/document/src/infrastructure/postgres-document.repository.ts`
- 改 `packages/modules/document/src/document-ingest.ts`、`src/index.ts`
- 改 `packages/contracts/src/events/registry.ts`（`index.switched.embedding_profile_id` nullable）
- 新增 `packages/modules/passage/src/application/index-enqueuer.ts`
- 新增 `packages/modules/passage/src/module.ts`、`src/index.ts`
- 新增 `packages/modules/passage/src/interfaces/index.routes.ts`（internal token）
- 改 `backend/workers/ts/src/handlers.ts`、`handlers/document-index.ts`、`main.ts`
- 改 `backend/corekg/src/modules.ts`
- 改 `deployment/env/env.example`（`JOB_QUEUES` 加 `index`）

**Document 变更**

```ts
// DocumentRepository
findVersionById(id: number): Promise<DocumentVersion | undefined>;

// DocumentService
setIndexStatus(input: { versionId: number; status: "indexing" | "indexed" | "failed"; error?: string }): Promise<void>;
switchCurrentVersion(input: {
  orgId: number; spaceId: number; actorId: number; documentId: number;
  versionId: number; embeddingProfileId: number | null;
}): Promise<{ previousVersionId: number | null }>;
```

`switchCurrentVersion` 校验版本属于该 document/space、`canSwitchCurrent`，事务内 `setCurrentVersion` + 审计 `version.switch` + 发 `index.switched`；现有 `switchCurrent` 改为解析版本后复用该方法，profile 传 null。

`DocumentIngest` 增加 `setIndexStatus`、`switchCurrentVersion` 两个转发方法。

**触发链**

- `PassageIndexEnqueuer.submit(versionId)`：向 `jobs` 提交 `queue='index'`、`job_type='document.index'`、`idempotency_key='index:{versionId}:v1'`、payload `{versionId}`。
- worker 注册消费者：
  - `document.parsed` → `kind==='text'` 时 `submit(payload.version_id)`，excel 忽略。
  - `document.deleted` → `PassageService.invalidateVersion`（清理，读路径已按 `documents.status` 过滤）。
- worker handler `document.index` → `PassageService.buildVersion({versionId, actorId:0})`；`index.reembed` → `PassageService.reembed`。
- 内部路由（`x-internal-token`）：
  - `POST /internal/v3/index/versions/:versionId` → 同步 build（运维/回填）。
  - `POST /internal/v3/index/reembed` body `{org_id, profile_id}` → 提交 reembed job。

**测试**

- document：`switchCurrentVersion` 翻转指针、旧版本 `superseded`、发 `index.switched`；未 indexed 抛 409；跨 document 版本抛 404/409。
- passage enqueuer：重复提交同 version 返回同一 job（幂等键）。
- 消费者：插入一条 `document.parsed` outbox，跑一次 publisher，断言提交了 `document.index` job；excel 事件不提交。
- 内部路由：无 token 401；有 token 触发 build。

**命令**

```bash
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/document test
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/passage test
pnpm --filter @corekg/contracts typecheck
```

**提交**：`feat(passage): enqueue indexing from parsed events`

### 3.5 检索引擎与 Passage 搜索 SQL

**文件**

- 新增 `packages/modules/retrieval/package.json`、`tsconfig*.json`
- `packages/modules/retrieval/src/domain/rrf.ts`、`src/domain/retrieval.ts`
- `packages/modules/retrieval/src/application/ports.ts`、`src/application/retrieval-service.ts`
- `packages/modules/passage/src/application/search-port.ts`
- `packages/modules/passage/src/infrastructure/postgres-passage-search.ts`
- `packages/modules/passage/tests/passage-search.test.ts`（DB）
- `packages/modules/retrieval/tests/rrf.test.ts`、`tests/retrieval-service.test.ts`、`tests/retrieval.integration.test.ts`（DB）

**Passage 搜索端口**

```ts
export interface PassageSearchFilter {
  orgId: number; spaceIds: number[]; deniedDocumentIds: number[];
  subjectIds: number[]; query: string; limit: number; profileId: number | null;
}
export interface PassageHit {
  chunkId: number; passageId: number; passagePublicId: string;
  documentId: number; documentPublicId: string;
  documentVersionId: number; documentVersionPublicId: string;
  spaceId: number; content: string; content_type: string;
  pageStart: number | null; pageEnd: number | null;
  blockRefs: string[]; aclTruncated: boolean; score: number;
}
export interface PassageSearchPort {
  keyword(filter: PassageSearchFilter): Promise<PassageHit[]>;
  vector(filter: PassageSearchFilter, embedding: number[]): Promise<PassageHit[]>;
  vectorAvailable(): Promise<{ enabled: boolean; reason: string }>;
}
```

SQL 公共过滤：

```sql
join passages p on p.id = c.passage_id
join document_versions v on v.id = c.document_version_id
join documents d on d.id = c.document_id
where c.org_id = :org and c.space_id = any(:spaces)
  and d.current_version_id = v.id and d.status = 'active' and v.status = 'active'
  and p.status = 'active' and c.status in ('embedded','lexical')
  and not (d.id = any(:denied))
  and (c.acl_truncated or c.visibility = 'space' or c.acl_read && :subjectIds)
```

- keyword：`c.content_tsv @@ plainto_tsquery('simple', :q) OR c.content % :q OR c.content ILIKE '%' || :q || '%'`，score = `greatest(ts_rank_cd(...), similarity(c.content, :q))`，`order by score desc, c.id limit :limit`。
- vector：`order by cve.embedding <=> :vector::vector limit :limit`，命中 `chunks.status='embedded'`；向量以 JSON 字符串参数化。
- 两条查询都在只读事务内 `SET LOCAL statement_timeout = '1500ms'`。
- `ORDER BY ... LIMIT` 强制使用 HNSW/GIN；测试用 `SET LOCAL enable_seqscan=off` + `EXPLAIN (FORMAT JSON)` 断言计划含 `idx_chunk_vectors_hnsw` / `idx_chunks_trgm` / `idx_chunks_tsv`。

**RRF**

`fuseRankings(rankings: number[][], k=60)`：返回 `Map<chunkId,{score,bestRank}>`，`score=Σ1/(k+rank)`；相同分按 bestRank、chunkId 排序，保证确定性。

**RetrievalService**

```ts
export interface RetrievalQuery {
  orgId: number; spaceIds: number[]; query: string;
  mode?: "fast" | "adaptive" | "agentic";
  topK: number; includeEvidence: boolean;
  aclSubject: { type: "user" | "api_key"; id: number };
}
export interface RetrievalDeps {
  search: PassageSearchPort;
  acl: RetrievalAclPort;
  rerank: RerankPort;
  evidence: EvidenceLookupPort;
  now?: () => Date; budgetMs?: number;
}
```

流程：

1. `mode !== 'fast'` → 按 fast 执行并标 `mode_fast_fallback`。
2. `acl.filterSpaces`：逐空间 `check(read, space)`；不允许的丢弃并标 `skipped_spaces`；返回允许空间与 denied document ids。
3. `search.vectorAvailable()`；不可用 → 跳过向量并标 `vector_unavailable`。
4. 并发 keyword + vector（各自已带 statement_timeout）；`Promise.allSettled` 记录失败；一路超时但另一路成功标 `timeout_partial`；两路都失败 → `AppError('retrievers_unavailable', 503, 'all_retrievers_failed')`。
5. RRF → 按 passageId 保留最高分 chunk → 前 50 送入 rerank（有 profile 时；超时/异常标 `rerank_unavailable` 并保留 RRF 顺序）。
6. `acl_truncated` 候选：收集 documentId，调 `acl.canReadDocuments`，不可读的丢弃。
7. topK；`includeEvidence` 时一次批量取证据；返回 `{mode, degraded, tookMs, items}`。
8. `scores = {recall, rerank, final}`。

**测试**

- RRF 单元：两路排名融合、k=60、同分稳定。
- Service 单元（fake）：rerank 抛错 → 顺序不变 + 标记；无向量 → 只关键词 + 标记；两路失败 → 503；adaptive → `mode_fast_fallback`；truncated 文档不可读 → 被丢弃；证据只批量查一次。
- DB 集成：索引两篇文档后关键词/向量均命中；软删文档不命中；旧版本不命中；`deniedDocumentIds` 文档不命中；`acl_truncated` 走回退；EXPLAIN 使用索引。
- 权限：别的 org 的 space 不命中；API Key 无 scope 的 space 被跳过。

**命令**

```bash
pnpm --filter @corekg/passage build
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/passage test
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/retrieval test
```

**提交**：`feat(retrieval): add fast hybrid retrieval`

### 3.6 契约、路由与健康检查

**文件**

- 新增 `packages/contracts/src/api/retrieval.ts`；`src/index.ts` 导出
- 新增 `packages/modules/retrieval/src/interfaces/retrieval.routes.ts`、`src/module.ts`、`src/index.ts`
- 改 `packages/framework/src/http/server.ts`（健康检查注册）
- 改 `packages/modules/evidence/src/application/evidence-service.ts`、`ports.ts`、`infrastructure/postgres-evidence.repository.ts`（批量按 passage 取证据）
- 改 `backend/corekg/src/modules.ts`
- 新增 `packages/modules/retrieval/tests/retrieval-api.test.ts`、`tests/health.test.ts`
- 新增 `packages/modules/evidence/tests/evidence-service.test.ts` 用例

**契约**

```ts
export const retrievalQuerySchema = z.object({
  space_public_ids: z.array(z.string().min(1)).min(1).max(50),
  query: z.string().trim().min(1).max(2000),
  mode: z.enum(["fast", "adaptive", "agentic"]).optional(),
  top_k: z.number().int().min(1).max(100).optional(),
  include_evidence: z.boolean().optional(),
});
export const internalRetrievalQuerySchema = z.object({
  org_id: z.number().int().positive(),
  space_ids: z.array(z.number().int().positive()).min(1).max(50),
  subject_type: z.enum(["user", "api_key"]),
  subject_id: z.number().int().positive(),
  query: z.string().trim().min(1).max(2000),
  mode: z.enum(["fast", "adaptive", "agentic"]).optional(),
  top_k: z.number().int().min(1).max(100).optional(),
  include_evidence: z.boolean().optional(),
});
export interface RetrievalItemResponse { ... } // 见设计 2.5 响应
export interface RetrievalQueryResponse { ... }
```

**路由**

- `POST /internal/v3/retrieval/query`：`x-internal-token` 鉴权；内部 id 出入参；`subject_type/subject_id` 用于 ACL。
- `POST /v3/retrieval/query`：tenancy authenticator；`space_public_ids` 经 `SpaceDirectory.resolve(orgId, ...)`；principal 作为 ACL subject；输出只用 `public_id`，响应零自增主键。
- 证据 DTO：`{public_id, type, page, block_id}`；`include_evidence=false` 时 `evidence: []`。
- 取不到证据时返回空数组，不报错。

**健康检查**

- `createServer` 用 Fastify decorate 暴露 `healthChecks: Array<() => Promise<Record<string, unknown>>>`；`/healthz` 依次执行并浅合并结果，异常记 `{status:"error", reason}`，HTTP 仍 200。
- retrieval 模块注册：`{retrieval:{vector: enabled, reason}}`；向量不可用时启动打 WARN `retrieval degraded to lexical-only: <reason>`。

**测试**

- 内部路由：无 token 401；body 校验 400；返回内部 id。
- 对外路由：无 Bearer 401；跨 org public id 404；响应递归无数字主键（只允许 scores/top_k 等数值）；`trace_id` 与 `X-Trace-Id` 一致。
- `/healthz`：有 vector 时 `retrieval.vector=true`；模拟探测失败时 `false` + reason。
- evidence 批量：一次查询返回多个 passage 的证据；`status='invalid'` 不返回。

**命令**

```bash
pnpm --filter @corekg/contracts typecheck
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/retrieval test
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/evidence test
```

**提交**：`feat(retrieval): expose query APIs and health status`

### 3.7 Reembed、失效与装配收尾

**文件**

- 改 `packages/modules/passage/src/application/passage-service.ts`（reembed/invalidate 完整实现）
- 改 `backend/workers/ts/src/handlers.ts`、`main.ts`（`index.reembed`、`document.deleted`）
- 改 `backend/corekg/src/modules.ts`（passage/retrieval 模块装配，共享 gateway）
- 改 `deployment/env/env.example`、`deployment/README.md`（如需）
- 新增 `packages/modules/passage/tests/reembed.integration.test.ts`

**行为**

- `POST /internal/v3/index/reembed` 校验参数后提交 `index.reembed` job（幂等键 `reembed:{orgId}:{profileId}:{day}`，避免重复堆积）。
- worker handler 循环 `reembed` 直到没有候选或达到批次上限；可重入。
- `invalidateVersion`：`passages.status='invalid'`、`chunks.status='invalid'`、删 `chunk_vectors`、发 `passage.invalidated`；重复调用幂等。
- 装配：backend 与 worker 都由 `createModelGatewayServices` 创建 gateway，worker 启动/关闭 usage；passage 的 EvidenceWriter 适配 `EvidenceService.createBatch`；DocumentIndexPort 适配 `createDocumentIngest`。

**测试**

- 无 profile 索引 → lexical；创建 profile 后 reembed → embedded + 向量；再跑 reembed 不重复处理。
- reembed 无 pgvector → 409。
- invalidate 后检索不命中，重复 invalidate 返回 0。
- `document.deleted` 消费者调用 invalidate。

**命令**

```bash
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/passage test
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/retrieval test
```

**提交**：`feat(passage): add reembed and invalidation`

### 3.8 验收、EXPLAIN 与文档回写

**动作**

- 跑 M3 验收矩阵（见下），把实际命令/输出写进本文件“验收记录”。
- 回写 `docs/design/V3_2.4_语段与索引.md`、`V3_2.5_检索.md` 中与实现不一致之处（profile_id 可空、索引触发、健康检查、权限回退实现）。
- 更新 `docs/plans/2026-12-04-v3-v2-parity.md` M3 勾选。
- 记录外部阻塞：无真实 Embedding/Rerank 凭据时，真实模型调用未验证；pgvector 缺失路径无法在本机模拟（扩展可用），在账本登记。

**命令**

```bash
pnpm lint
pnpm typecheck
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm test --force
pnpm build
```

**Expected**：全绿；DB 用例在 `TEST_DATABASE_URL` 下通过；普通 `pnpm test` 按仓库约定跳过 DB 用例。

**提交**：`docs(m3): record passage and retrieval acceptance`

## 验收矩阵

| 验收项 | 证明 |
| --- | --- |
| 仅 PG 完成向量 + 关键词召回 | 无 ES 的集成测试；EXPLAIN 命中 HNSW/GIN |
| 每条结果带 `document_version_id` 与证据 | API 测试断言字段；证据批量查询 |
| 软删文档搜不到 | 软删后检索为空 |
| 旧版本切换后不命中 | 两版本索引/切换测试 |
| 无权限主体搜不到 | denied document + API Key scope 用例 |
| `acl_truncated` 回退 | 合成 truncated chunk + deny，断言被丢弃 |
| rerank 不可用降级 | 标记 `rerank_unavailable`，顺序为 RRF |
| 无 pgvector 降级 | `vector_unavailable` + 关键词可用 + chunk lexical（本机扩展可用，路径以代码/单测覆盖，运行验证登记风险） |
| 维度不匹配拒绝 | 版本 failed，无向量 |
| 同 IR 两次切块一致 | chunker 单测 `toEqual` |
| 换 profile 身份不变 | 同 version 重新索引 passage id 不变 |
| reembed 补齐 lexical | reembed 集成测试 |
| adaptive/agentic 回退 | `mode_fast_fallback` |

## 风险与已知限制

- 本机已有 pgvector 0.8.2，无法真实模拟“未安装扩展”的迁移与启动路径；用代码分支 + 单测覆盖，运行验证记为 skip。
- 真实 Embedding/Rerank 需要 `MODEL_*` 凭据；无凭据时用 fake gateway 验证流程，真实上游调用未验证。
- `content_tsv` 用 `simple`，中文关键词主要依赖 trigram；召回质量需 M7 评估集校准。
- `acl_truncated` 回退逐文档 `check`，只在 truncated 候选上发生；v1 不产生 truncated chunk，用例为合成数据。
- HNSW 带 space 过滤时可能召回不足；本期只记录 `timeout_partial`/结果不足，不自动调 `ef_search`。
- 每个 Passage/Chunk 逐条 upsert；大文档索引较慢，后续按批优化（不在本期）。
- 全量 `pnpm test` 普通模式跳过 DB 用例；M3 验收以 `TEST_DATABASE_URL` 单独跑的结果为准。

## 验收记录

执行时间：2026-12-04。测试库 `TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3`（PG + pgvector 0.8.2、pg_trgm 1.6）。

### 命令与结果

| 命令 | 结果 |
| --- | --- |
| `pnpm lint` | exit 0 |
| `pnpm typecheck` | exit 0（22/22 tasks） |
| `pnpm build` | exit 0（22/22 tasks） |
| `TEST_DATABASE_URL=... pnpm test --force` | exit 0，28/28 tasks |
| `... pnpm --filter @corekg/passage test` | 6 files / 33 tests 通过 |
| `... pnpm --filter @corekg/retrieval test` | 5 files / 27 tests 通过 |
| `... pnpm --filter @corekg/semantic test` | 11 files / 52 tests 通过 |

### 矩阵对应用例

| 验收项 | 用例 |
| --- | --- |
| 仅 PG 完成向量 + 关键词召回 | `passage-search.test.ts`：`finds keyword hits...`、`ranks vector hits by cosine distance`、`uses the tsv/trigram and HNSW indexes`（EXPLAIN 断言 `idx_chunks_tsv`/`idx_chunks_trgm` 与 HNSW 计划） |
| 每条结果带 `document_version_id` 与证据 | `retrieval.integration.test.ts`：`finds an indexed passage with hybrid recall and evidence`；`retrieval-api.test.ts`：`returns internal ids for internal callers` |
| 软删文档搜不到 | `retrieval.integration.test.ts`：`does not return documents that are no longer active` |
| 旧版本切换后不命中 | `retrieval.integration.test.ts`：`does not return invalidated previous versions`；`passage-search.test.ts`：`only searches the current active version...` |
| 无权限主体搜不到 | `passage-search.test.ts`：`applies visibility and acl_read inside SQL`；`retrieval.integration.test.ts`：`honours denied documents and skipped spaces` |
| `acl_truncated` 回退 | `retrieval-service.test.ts`：`drops truncated passages whose document the caller cannot read`；`passage-search.test.ts`：`keeps acl_truncated rows...` |
| rerank 不可用降级 | `retrieval-service.test.ts`：`keeps RRF order and marks rerank_unavailable when rerank fails` |
| 无 pgvector 降级 | `retrieval-service.test.ts`：`skips the vector retriever when pgvector is unavailable`；`passage-search.test.ts`：`reports vector availability`；运行时路径无法本机验证（扩展可用），登记为风险 |
| 维度不匹配拒绝 | `passage-service.integration.test.ts`：`fails the version when the embedding profile is not 1024 dimensions` |
| 同 IR 两次切块一致 | `chunker.test.ts`：`is deterministic for the same IR` |
| 换 profile 身份不变 | `passage-service.integration.test.ts`：`indexes lexically without a profile, then reembeds idempotently`（重建后 passage id 不变）、`switches to the new version...` |
| reembed 补齐 lexical | 同上：lexical → reembed 全量 embedded，第二次 reembed 返回 0 |
| adaptive/agentic 回退 | `retrieval-service.test.ts`：`falls back to fast for adaptive and agentic modes` |

### 未验证 / 外部阻塞

- 真实 Embedding / Rerank 上游：无 `MODEL_*` 凭据，仅以 fake gateway 验证流程，真实调用未验证。
- pgvector 缺失的迁移与启动路径：本机扩展可用，无法模拟；只覆盖代码分支与单测。
- MinIO / MinerU：与本任务无关，仍为 M2 遗留阻塞。
- 中文召回质量：`content_tsv` 用 `simple`，依赖 trigram；需 M7 评估集校准，不是 M3 验收项。

### 顺带修复

- `packages/modules/semantic/tests/support/db.ts` 原先直连 public schema，多个测试文件并行执行迁移会互相冲突（`relation "organizations" already exists`）并污染 public；改为每个文件随机 schema、结束后 drop，和其余模块一致。这是全量 `TEST_DATABASE_URL` 测试能稳定跑通的前提。
