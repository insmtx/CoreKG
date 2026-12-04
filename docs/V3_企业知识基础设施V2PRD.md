# CoreKG + InsGraph V2：企业知识基础设施重构架构设计与技术实施 PRD

> 状态：**目标态设计，不是当前排期**。v1 范围以 `docs/plans/2026-12-04-v3-implementation.md` 为准；跨文档决策见 `docs/decisions/2026-12-04-v3-baseline.md`。文中历史迁移与旧模块划分章节只作背景，现行目录、包、迁移规则以 `V3_仓库目录划分.md`、`V3_0_模块索引.md`、`docs/contributing/migration-spec.md` 为准。

- 架构方案 V1.0
- 技术栈：TypeScript + Singer Framework
- 2026-12

> 技术栈：TypeScript + Singer Framework。文中 `apps/`、`.go`、`go test` 等仅指 V2 旧实现，作为行为参考。

这份方案以已经确定的七项架构决策为基础，目标不是分别做一个 CoreKG V2 和 InsGraph V2，而是建设一套可以长期支撑企业 AI 产品、行业解决方案和 Agent 应用的统一知识基础设施。

先明确一个核心判断：

**两个独立产品，共享一套 Knowledge Core；CoreKG 管理内容与检索，InsGraph 管理语义与关系，Knowledge Core 负责统一身份、知识标识、权限、证据、任务和治理规范。**

这意味着：

- 不建设一个庞大的统一知识库单体。
- 不把 CoreKG 和 InsGraph 合并成一个产品。
- 不让两个系统各自重复建设基础设施。
- 不要求所有知识都进入知识图谱。
- 不让 Agent 直接依赖 ES、向量数据库或者图数据库。
- 不因为重构而一次性推翻原有代码和业务功能。

另外，V2（旧 Go 实现）冻结为行为参考与回滚点；V3 在 `backend/` 与 `packages/` 重建，不另起一套产品，但必须建立模块边界、旧接口兼容层与 Schema 演进机制。**历史业务数据不搬迁**。

# 第一部分：总体架构设计

## 1.1 产品定位与职责边界

首先明确三个产品/系统的定位。

| 系统           | 产品定位                    | 核心职责                                |
| -------------- | --------------------------- | --------------------------------------- |
| Knowledge Core | 共享基础能力                | 身份、空间、权限、证据、任务、模型、治理 |
| CoreKG         | Enterprise Knowledge Engine | 文档、多模态理解、知识抽取、索引、检索、上下文 |
| InsGraph       | Enterprise Semantic Engine  | 实体、关系、事实、事件、本体、图谱查询   |

三个系统的关系：

```text
Knowledge Core
共享领域规范与基础设施

Tenant & Identity
Workspace & Space
Permission Engine
Evidence & Provenance
Job & Event
Model Gateway
Knowledge Governance
Audit & Observability

CoreKG
Knowledge Engine

Source / Document / IR / Passage / Parsing / Extraction / Indexing / Retrieval / Context

InsGraph
Semantic Engine

Entity / Relation / Fact / Event / Ontology / Resolution / Graph Projection / Reasoning

Knowledge Integration API
统一关联标识、证据协议、知识检索协议

Lework / Chat2DB / Industry Agents / External Applications
```

这里有一个需要特别强调的架构约束：

**共享 Knowledge Core 不等于 CoreKG 和 InsGraph 共用所有业务表，也不等于它们必须部署在同一个进程。**

建议：

- 两个系统独立发布、独立部署。
- 共享领域规范、SDK、权限协议和平台基础服务。
- 两个系统各自管理自己的业务数据。
- PostgreSQL 可以共享基础设施集群，但通过独立 Schema 或数据库隔离数据所有权。
- 跨系统交互只能通过稳定 API、事件或共享 SDK，不能直接操作对方业务表。

## 1.2 部署架构

建议第一阶段采用以下部署形态：

```text
统一入口 / API Gateway
        │
        ├── CoreKG Cluster
        │     ├── CoreKG API
        │     ├── CoreKG Worker
        │     └── Retrieval Runtime
        │
        ├── InsGraph Cluster
        │     ├── InsGraph API
        │     ├── InsGraph Worker
        │     └── Graph Projection Worker
        │
        ├── Shared Knowledge Core Services
        │     └── Identity / Permission / Model Gateway / Job / Event / Audit
        │
        └── Infrastructure Cluster
              └── PostgreSQL · Elasticsearch · Object Storage · Graph DB · NATS
```

建议的实际部署策略：

| 组件            | 部署方式                          |
| --------------- | --------------------------------- |
| CoreKG API      | 独立 Deployment                   |
| CoreKG Worker   | 独立 Deployment，可按任务类型扩容  |
| InsGraph API    | 独立 Deployment                   |
| InsGraph Worker | 独立 Deployment                   |
| Knowledge Core  | 不是独立服务；拆为 `packages/modules` 下的 `tenancy`、`permission`、`evidence`、`audit`、`model-gateway` 等包 |
| PostgreSQL      | 统一实例，V3 使用独立 database `corekg_v3` |
| Elasticsearch   | 后置适配器；v1 检索在 PG |
| Graph DB        | 后置适配器；v1 图查询在 PG（AGE / 递归 CTE） |
| Object Storage  | 外部 S3；本地用 MinIO |
| NATS            | 后置适配器；v1 消息走 PG outbox / jobs |

不建议一开始就将 Knowledge Core 拆成十几个微服务。

早期采用：

- `packages/modules/<context>`：按 bounded context 拆包，清单见 `docs/design/V3_0_模块索引.md`。
- `backend/corekg`、`backend/insgraph`：独立业务 API；`backend/workers/ts`：异步任务。
- 不建 `knowledge-core`、`knowledge-platform` 包或服务。

# 第二部分：统一领域模型设计

这是整个项目最重要的设计内容。

建议建立一套统一的 Knowledge Domain Model，并把它作为两个系统的共同契约。

## 2.1 核心领域对象

将整个领域划分成八个子域：

| 子域         | 核心对象                                          | 归属     |
| ------------ | ------------------------------------------------- | -------- |
| Organization | Organization、Member                              | Shared   |
| Workspace    | Workspace、Space、Membership                      | Shared   |
| Source       | Source、SourceVersion、SyncRecord                 | CoreKG   |
| Content      | Document、Section、Page、Passage、Table、Figure   | CoreKG   |
| Evidence     | Evidence、EvidenceLink、Provenance                | Shared   |
| Semantic     | Entity、Relation、Fact、Event                     | InsGraph |
| Ontology     | Ontology、Class、Property、Rule                   | InsGraph |
| Retrieval    | Query、Plan、RetrievalRun、ContextPackage         | CoreKG   |

需要注意：Knowledge Core 统一的是这些对象之间的标识、关联、权限和治理规范，不意味着所有对象必须放在同一张数据库表中。

## 2.2 组织与空间模型

已确定：

```text
Organization
  └── Workspace
        └── Knowledge Space
```

建议增加成员关系、资源授权和跨空间引用。

**Organization**

企业租户、数据隔离边界。

**Workspace**

部门、项目、业务团队的协作边界。

```text
Knowledge Space A   项目知识
Knowledge Space B   产品知识
Knowledge Space C   部门知识
Knowledge Space D   行业知识
```

三个层次的职责：

**Organization**

- 租户隔离。
- 组织成员。
- 企业级配置。
- 模型和资源配额。
- 企业级安全策略。

**Workspace**

- 团队、部门、项目协作。
- 工作空间成员。
- 默认权限策略。
- 资源使用范围。

**Knowledge Space**

- 知识组织。
- 数据来源。
- 文档集合。
- 知识图谱范围。
- 检索范围。
- 知识空间级权限。

建议支持 Space 之间的授权引用，但 V1 不建议做物理知识复制。

例如：

```text
Workspace A
  ├── Space A1
  └── Space A2

Workspace B
  └── Space B1

Space B1
  └── Authorized Reference → Space A1
```

用户在 B1 中检索 A1 的内容时，必须同时满足访问者权限和目标知识空间的授权策略。

## 2.3 统一 ID 规范

所有系统必须采用统一的资源标识规范。

主键保留自增 `bigint`（与 V2 旧 Go 实现的 `gorm.Model` 一致），内部外键、事件、服务间调用一律用它；每个对外资源额外带 `public_id`，由统一生成器产出（V2 为 `yg-go/random.String(12)`，V3 为 `packages/framework` 内同规格的 base62 生成器：12 位，约 62^12 空间，冲突由唯一索引 + 重试兜底）。只在对外 API 与 URL 出现 `public_id`。

```text
org_id
workspace_id
space_id

source_id
document_id
document_version_id
passage_id
evidence_id

entity_id
relation_id
fact_id
event_id
ontology_id

retrieval_run_id
context_id
job_id
```

上表是资源命名空间：库里存 `xxx_id`（自增，供外键），对外返回 `xxx_public_id`（12 位 base62）。

每个业务资源都需要明确：

- `id`（自增主键，内部）
- `public_id`（对外 ID）
- `org_id`
- `workspace_id`
- `space_id`（适用时）
- `created_at`
- `updated_at`
- `created_by`
- `status`

不需要每个对象都重复保存完整的组织层级信息，但重要业务查询路径应有明确、可索引的租户和空间归属字段。

# 第三部分：核心数据模型与数据库设计

## 3.1 Source 与 Document

建议将数据来源和文档本身分离。

一个 Source 可以包含多个 Document，一个 Document 可以存在多个版本。

```text
Source
  ├── SourceVersion
  └── Document
        ├── DocumentVersion 1
        ├── DocumentVersion 2
        └── DocumentVersion N
```

例如：

一个网站 Source 可以有：

- 首页。
- 产品列表。
- 产品详情页。
- 使用说明页。

一个文件 Source 通常对应一个原始文件。

建议主要字段：

**sources**

| 字段         | 类型    | 说明                         |
| ------------ | ------- | ---------------------------- |
| id           | UUID    | 主键                         |
| org_id       | UUID    | 租户                         |
| workspace_id | UUID    | 工作空间                     |
| space_id     | UUID    | 知识空间                     |
| source_type  | VARCHAR | file/web/database/api/manual |
| name         | VARCHAR | 来源名称                     |
| config       | JSONB   | 来源配置                     |
| sync_status  | VARCHAR | 同步状态                     |

**documents**

| 字段               | 类型    | 说明     |
| ------------------ | ------- | -------- |
| id                 | UUID    | 主键     |
| source_id          | UUID    | 来源     |
| title              | VARCHAR | 标题     |
| mime_type          | VARCHAR | 文件类型 |
| current_version_id | UUID    | 当前版本 |
| status             | VARCHAR | 状态     |
| metadata           | JSONB   | 元数据   |

**document_versions**

| 字段           | 类型    | 说明             |
| -------------- | ------- | ---------------- |
| id             | UUID    | 版本 ID          |
| document_id    | UUID    | 文档 ID          |
| version_no     | INTEGER | 版本序号         |
| content_hash   | VARCHAR | 内容 Hash        |
| storage_uri    | TEXT    | 原始文件地址     |
| ir_uri         | TEXT    | Document IR 地址 |
| parser_version | VARCHAR | 解析器版本       |
| status         | VARCHAR | 处理状态         |

原始文件和大型 IR 建议放对象存储，不要把大块 JSON 直接堆进 PostgreSQL。

## 3.2 Document IR 设计

这是本次重构必须优先确定的技术规范。

Document IR 必须独立于解析器。

不论使用 Docling、MinerU、PaddleOCR，还是未来更换 VLM，最终都必须转换成统一的 IR。

建议采用以下结构：

```json
{
  "ir_version": "1.0",
  "document_id": "uuid",
  "document_version_id": "uuid",
  "metadata": {
    "title": "产品技术手册",
    "language": "zh-CN",
    "page_count": 20
  },
  "blocks": [
    {
      "id": "block_001",
      "type": "heading",
      "text": "产品技术参数",
      "level": 1,
      "location": {
        "page": 1,
        "bbox": [10, 20, 500, 60]
      },
      "parent_id": null,
      "order": 1
    },
    {
      "id": "block_002",
      "type": "table",
      "table": {
        "headers": ["参数", "数值"],
        "rows": [
          ["额定电压", "220V"],
          ["最大功率", "1500W"]
        ]
      },
      "location": {
        "page": 1,
        "bbox": [10, 70, 500, 300]
      },
      "parent_id": "block_001",
      "order": 2
    }
  ]
}
```

IR 的核心要求：

1. 保留文档原始顺序。
2. 保留页面、坐标和层级。
3. 支持文本、表格、图片、图表、公式等 Block。
4. 保留解析器来源和版本。
5. 支持原始 Block 回溯。
6. 支持 Schema 版本升级。
7. 支持增量重新解析。
8. 不能依赖某一种解析器的私有数据结构。

建议定义统一 Block 类型：

| 类型          | 用途     |
| ------------- | -------- |
| heading       | 标题     |
| paragraph     | 段落     |
| list          | 列表     |
| table         | 表格     |
| figure        | 图片     |
| chart         | 图表     |
| formula       | 公式     |
| code          | 代码     |
| caption       | 图注     |
| header/footer | 页眉页脚 |
| unknown       | 未识别内容 |

对于复杂图表和图片，保留原始图像引用，后续可以附加 VLM 生成的语义描述，但不能用描述替换原图。

## 3.3 Passage 模型

Passage 是检索的基本内容单元。

不要让 Chunker 直接操作 Document 文件。

建议：

```text
Document Version
  └── Document IR
        └── Section
              └── Passage
```

Passage 的核心字段：

| 字段                | 说明              |
| ------------------- | ----------------- |
| id                  | 唯一标识          |
| document_version_id | 文档版本          |
| section_id          | 所属章节          |
| content             | 文本内容          |
| content_type        | text/table/figure |
| token_count         | Token 数          |
| page_start          | 起始页            |
| page_end            | 结束页            |
| block_refs          | IR Block 引用     |
| metadata            | 业务元数据        |

需要区分：

- Passage：语义内容单元。
- Chunk：检索索引构建时使用的切分结果。
- Embedding：某个 Passage 或 Chunk 在特定 Embedding Profile 下生成的向量。

三者不应混为一谈。

例如，一个 Passage 可以因为不同检索模型或不同上下文窗口产生不同索引 Chunk，但它本身的身份不应该因此改变。

## 3.4 Evidence 模型

这是 CoreKG 与 InsGraph 共享的关键数据模型。

建议：

```text
Evidence
  ├── source_id
  ├── document_version_id
  ├── passage_id
  ├── block_id
  ├── page
  ├── bbox
  ├── evidence_type
  └── provenance
```

Evidence 不只是引用文本，而是可验证的来源定位信息。

例如：

```json
{
  "id": "evidence_001",
  "type": "document_passage",
  "source_id": "source_001",
  "document_version_id": "version_002",
  "passage_id": "passage_008",
  "location": {
    "page": 5,
    "block_id": "block_019",
    "bbox": [20, 100, 500, 300]
  },
  "content_hash": "sha256:...",
  "provenance": {
    "method": "document_extraction",
    "model": "model-version"
  }
}
```

一个 Fact 可以关联多个 Evidence。

一个 Entity 也可以被多个 Evidence 支持。

这样就能支持：

- 知识来源追踪。
- 冲突事实判断。
- 知识版本回溯。
- 引用定位。
- 人工审核。

## 3.5 InsGraph 语义模型

建议采用五类核心对象：

**Entity**

企业中的对象：产品、客户、人员、设备。

**Relation**

实体间关系。

**Fact**

可验证的事实。

**Event**

业务事件。

**Ontology**

语义规则和约束。

**Evidence**

为所有知识对象提供来源依据。

### Entity

```text
Entity
  id
  org_id
  space_id
  ontology_class_id
  canonical_name
  aliases
  properties
  status
```

注意：实体的 `properties` 可以保存辅助属性，但不建议把所有业务事实都塞进 JSONB。

高频查询和需要时间管理的属性应进入 Fact。

### Relation

```text
Relation
  id
  space_id
  subject_entity_id
  predicate
  object_entity_id
  properties
  confidence
  status
```

### Fact

```text
Fact
  id
  space_id
  subject_id
  predicate
  object_type
  object_value
  valid_from
  valid_to
  recorded_at
  confidence
  status
```

Fact 需要支持：

- 字符串事实。
- 数值事实。
- 时间事实。
- 布尔事实。
- 实体引用事实。

建议 `object_value` 使用结构化字段或类型化值表，不要完全依赖 JSON 字符串。

### Event

```text
Event
  id
  space_id
  event_type
  subject_id
  occurred_at
  properties
  confidence
  status
```

Event 必须区分发生时间和系统记录时间。

### Ontology

Ontology 应该是一个独立领域，不应该只是 EntityType 的另一个名称。

至少包含：

- Class。
- Property。
- RelationType。
- Constraint。
- Rule。
- Vocabulary。
- Inheritance。

# 第四部分：知识抽取与发布机制

已选择：

**按置信度自动发布和人工审核。**

建议采用一个统一的 Knowledge Publishing Pipeline，而不是让抽取 Worker 直接向正式图谱写数据。

## 4.1 知识抽取流程

```text
Document IR / Business Data
        ↓
Extraction Pipeline
        ↓
Entity Extraction
        ↓
Relation Extraction
        ↓
Fact Extraction
        ↓
Event Extraction
        ↓
Entity Resolution + Ontology Validation
        ↓
Confidence Evaluation + Evidence Validation
        ↓
    ┌───────────────┬───────────────┬──────────────────┐
    ↓               ↓               ↓
自动发布          人工审核         拒绝 / 重试
高置信度          中置信度          低置信度
    ↓               ↓
    └───────────────┴───────────────┘
        ↓
PostgreSQL Canonical Knowledge
        ↓
Graph DB Projection + Search Index
```

## 4.2 置信度策略

建议初始采用以下策略：

| 置信度    | 默认策略                | 状态           |
| --------- | ----------------------- | -------------- |
| ≥ 0.90    | 自动发布                | Published      |
| 0.70～0.90 | 人工审核                | Pending Review |
| 0.50～0.70 | 低优先级审核或重新抽取  | Proposed       |
| ＜ 0.50    | 拒绝或重新处理          | Rejected       |

注意：这些数值只是初始工程阈值，不代表模型的 0.9 就具有 90% 的真实正确率。

需要通过不同类型的标注测试集，对模型置信度进行校准。

而且，不能仅凭一个综合置信度决定是否发布。

建议把置信度拆为：

```text
extraction_confidence
entity_resolution_confidence
evidence_confidence
ontology_validation
```

最终发布决策：

```text
publish_decision =
    confidence_policy
  + evidence_validation
  + ontology_validation
  + conflict_detection
  + governance_policy
```

例如：

一条 Fact 的抽取置信度是 0.98，但它与已有的正式事实发生冲突，那么也不应该自动覆盖旧事实。

另外，对于一些敏感知识，例如：

- 合同金额。
- 客户隐私。
- 企业核心制度。
- 财务数据。
- 安全生产规则。

应该允许管理员配置强制人工审核策略，不能仅凭高置信度自动发布。

## 4.3 知识审核系统

建议 InsGraph 提供统一的 Knowledge Review 工作台。

审核对象包括：

- 新实体。
- 实体合并。
- 新关系。
- 新事实。
- 新事件。
- 冲突事实。
- 本体变更。

审核操作：

| 操作       | 说明      |
| ---------- | --------- |
| Approve    | 通过      |
| Reject     | 拒绝      |
| Modify     | 修改后通过 |
| Merge      | 合并实体  |
| Split      | 拆分实体  |
| Defer      | 暂缓审核  |
| Re-extract | 重新抽取  |

必须记录：

- 原始模型输出。
- 修改前内容。
- 修改后内容。
- 审核人。
- 审核时间。
- 审核原因。
- 最终发布版本。

特别是 Entity Resolution，需要支持人工合并和拆分。实体合并不能简单地删除一个 Entity，而应保留原始 ID 到 Canonical Entity 的映射，以便追溯和兼容历史引用。

## 4.4 PostgreSQL 与 Graph DB 的一致性机制

已确定 PostgreSQL 是权威存储，Graph DB 是查询投影。

这是正确的方向，但需要明确一套机制。

建议：

```text
Knowledge Command
       ↓
PostgreSQL Transaction
       ├── Update Entity / Relation / Fact
       └── Insert Outbox Event
                    ↓
                NATS
                    ↓
             Graph Projection
                    ↓
                Graph DB
```

核心原则：

1. 所有知识写入首先进入 PostgreSQL。
2. 业务数据和 Outbox Event 在同一事务内提交。
3. Worker 消费事件。
4. Graph DB 根据事件更新投影。
5. 投影失败可以重试。
6. 事件重复消费不能产生重复数据。
7. 定期执行投影一致性检查。
8. 支持从 PostgreSQL 完整重建 Graph DB。

建议事件：

```text
entity.created
entity.updated
entity.merged
entity.deleted

relation.created
relation.updated
relation.deleted

fact.published
fact.deprecated

event.published

ontology.updated
```

所有事件必须携带：

```json
{
  "event_id": "uuid",
  "event_type": "entity.created",
  "aggregate_id": "uuid",
  "aggregate_version": 1,
  "org_id": "uuid",
  "space_id": "uuid",
  "occurred_at": "2026-12-02T10:00:00Z",
  "payload": {}
}
```

建议使用 NATS JetStream，而不是单纯的 Core NATS 消息投递。

因为这里需要持久化事件、消费者重试和投影重建。

另外，Graph DB 的数据不能直接返回给用户作为最终事实来源。图查询结果应当回到 PostgreSQL 进行必要的状态、权限和版本校验。

# 第五部分：统一 Retrieval Engine 设计

这是 CoreKG V2 的核心。

建议不要把检索设计成若干互不相关的 API，而是建立一个统一的 Retrieval Engine。

## 5.1 三级检索模式

已确定采用 Fast / Adaptive / Agentic，这个设计是合理的。

**Fast Retrieval**

低延迟。

固定策略、确定性执行、低成本。

```text
Query → Hybrid Search → Rerank → Evidence
```

典型场景：普通文档问答、精确内容搜索。

**Adaptive Retrieval**

动态路由。

根据问题类型选择不同检索工具。

```text
Query Analysis → Route Selection → Multi-source Retrieval → Fusion
```

典型场景：多条件查询、图谱与文档联合检索。

**Agentic Retrieval**

复杂推理。

任务规划、多轮查询、补充检索、证据验证。

```text
Planner → Execute → Evaluate → Replan → Synthesize
```

典型场景：跨文档、多实体、多条件的复杂业务问题。

## 5.2 Retrieval Engine 内部模块

建议拆成：

| 模块                 | 职责                      |
| -------------------- | ------------------------- |
| Query Analyzer       | 意图识别、实体识别、查询改写 |
| Query Planner        | 生成检索计划              |
| Retrieval Router     | 选择检索数据源和执行方式    |
| Retrieval Executor   | 执行具体检索              |
| Reranker             | 相关性排序                |
| Evidence Evaluator   | 证据充分性与可信度判断      |
| Retrieval Controller | 决定是否继续检索          |
| Result Fusion        | 结果合并、去重和排序        |
| Context Builder      | 生成统一上下文            |

建议 Query Planner 的输出是一个可执行的结构化计划，而不是直接生成任意代码。

例如：

```json
{
  "mode": "adaptive",
  "steps": [
    {
      "id": "step_1",
      "type": "entity_lookup",
      "input": {
        "name": "ABC-100",
        "entity_type": "Product"
      }
    },
    {
      "id": "step_2",
      "type": "fact_lookup",
      "depends_on": ["step_1"],
      "input": {
        "predicate": "rated_voltage"
      }
    },
    {
      "id": "step_3",
      "type": "document_search",
      "input": {
        "query": "ABC-100 额定电压"
      }
    }
  ]
}
```

执行器只允许使用系统注册的工具和参数 Schema。

这样可以避免 Agentic Retrieval 变成不可控的自由执行系统。

## 5.3 统一检索数据源

建议第一阶段支持以下六种检索器：

| Retriever          | 数据来源       | 典型用途     |
| ------------------ | -------------- | ------------ |
| Vector Retriever   | ES / Vector DB | 语义检索     |
| Keyword Retriever  | ES BM25        | 精确关键词   |
| Metadata Retriever | PostgreSQL     | 元数据过滤   |
| Entity Retriever   | InsGraph       | 实体查找     |
| Graph Retriever    | Graph DB       | 多跳关系查询 |
| Fact Retriever     | PostgreSQL     | 事实查询     |

SQL 查询可以作为后续独立 Retriever，通过 Chat2DB 提供的受控接口接入。

不要在 CoreKG 内部重新实现一套 Text2SQL。

## 5.4 检索 API 设计

统一入口：

`POST /api/v1/retrieval/query`

请求：

```json
{
  "space_ids": ["uuid"],
  "query": "ABC-100的额定电压是多少？",
  "mode": "auto",
  "filters": {
    "document_types": ["pdf"],
    "date_range": null
  },
  "options": {
    "top_k": 10,
    "rerank": true,
    "include_evidence": true
  }
}
```

`mode` 支持：

```text
fast
adaptive
agentic
auto
```

其中 auto 根据问题复杂度和系统策略决定。

返回：

```json
{
  "retrieval_run_id": "uuid",
  "mode": "fast",
  "items": [
    {
      "type": "fact",
      "content": "额定电压为220V",
      "score": 0.95,
      "evidence": [
        {
          "evidence_id": "uuid",
          "document_id": "uuid",
          "page": 5,
          "passage_id": "uuid"
        }
      ]
    }
  ],
  "metadata": {
    "latency_ms": 320,
    "retrievers": ["fact", "vector", "keyword"]
  }
}
```

分数需要区分原始检索分数、Reranker 分数和校准后的置信度，不能把不同算法的 Score 直接当成同一个概率。

## 5.5 Fast、Adaptive、Agentic 的技术控制

建议为三级检索建立独立预算：

| 维度         | Fast    | Adaptive | Agentic         |
| ------------ | ------- | -------- | --------------- |
| LLM Planner  | 不需要  | 可选     | 必须或等效规划器 |
| 检索轮数     | 1       | 1～3     | 1～5            |
| 数据源       | 固定    | 动态选择 | 动态组合        |
| Reranker     | 可选    | 建议     | 建议            |
| 证据验证     | 轻量    | 完整     | 完整            |
| 超时预算     | 1～2 秒 | 3～8 秒  | 10～30 秒       |
| Token 预算   | 极低    | 中等     | 可配置          |

以上是目标工程预算，不是现有系统已经达到的性能承诺。

另外，必须有降级机制：

- Agentic 超时，允许返回已有证据。
- LLM Planner 不可用，降级到 Adaptive。
- Graph DB 不可用，允许回退到 PostgreSQL 支持的能力，但不能假装多跳查询已经完成。
- Reranker 不可用，返回基础检索排序结果并标注降级状态。

# 第六部分：Context Engine 与 Lework 集成

这一层建议独立设计，不要简单地将 Retrieval API 改名为 Context API。

## 6.1 Context Engine 的职责

它负责：

1. 理解 Agent 当前任务。
2. 获取任务关联对象。
3. 根据任务模板确定上下文需求。
4. 调用 CoreKG 和 InsGraph。
5. 执行权限过滤。
6. 整合文档、实体、事实和事件。
7. 控制上下文大小。
8. 返回可追溯的 Context Package。

## 6.2 Context API

`POST /api/v1/context/resolve`

请求：

```json
{
  "workspace_id": "uuid",
  "space_ids": ["uuid"],
  "task": {
    "type": "after_sales",
    "description": "处理设备故障"
  },
  "subjects": [
    {
      "type": "Product",
      "id": "uuid"
    }
  ],
  "requirements": [
    "product_manual",
    "troubleshooting_guide",
    "related_cases"
  ],
  "options": {
    "max_tokens": 8000,
    "include_evidence": true
  }
}
```

返回：

```json
{
  "context_id": "uuid",
  "items": [
    {
      "type": "document",
      "content": "故障代码E102表示...",
      "source_id": "uuid",
      "evidence_ids": ["uuid"]
    },
    {
      "type": "entity",
      "entity_id": "uuid",
      "name": "设备ABC-100"
    },
    {
      "type": "fact",
      "predicate": "warranty_status",
      "value": "active",
      "evidence_ids": ["uuid"]
    }
  ],
  "metadata": {
    "total_tokens": 3500,
    "sources_count": 4
  }
}
```

## 6.3 Context 的重要设计约束

Context Package 应该是一个有生命周期的快照。

它需要记录：

- 使用了哪些文档版本。
- 使用了哪些事实版本。
- 使用了哪些实体。
- 使用了哪些检索策略。
- 生成时间。
- 使用者身份。
- 权限决策。
- 过期策略。

这样 Lework 的任务执行记录就可以回溯当时 Agent 使用了什么知识。

对于长期任务，不能默认一直复用旧 Context。应支持重新解析和失效刷新。

# 第七部分：权限、治理和数据安全

这部分建议放在整个系统的基础层，而不是后期功能。

## 7.1 权限模型

建议采用：

**RBAC + ABAC + Resource ACL。**

RBAC 负责角色。

ABAC 负责属性条件。

Resource ACL 负责具体资源授权。

例如：

```text
用户：
  user_id
  org_id
  workspace_ids
  roles
  attributes

资源：
  resource_id
  org_id
  workspace_id
  space_id
  classification
  owner_id

策略：
  subject
  action
  resource
  environment
```

权限检查必须覆盖：

| 环节            | 是否校验 |
| --------------- | -------- |
| 文件下载        | 必须     |
| 文档读取        | 必须     |
| Passage 检索    | 必须     |
| Vector Search   | 必须     |
| Graph Traversal | 必须     |
| Entity 查询     | 必须     |
| Fact 查询       | 必须     |
| Context 组装    | 必须     |
| Evidence 返回   | 必须     |

尤其注意：检索时的权限过滤必须尽可能下推到检索层，不能先把所有结果取出来，再简单地在 LLM 前过滤。

Graph DB 是投影，权限以权威存储和统一授权策略为准。对于跨空间关系遍历，必须校验每个返回节点和关系的可见性。

## 7.2 知识治理

每一个知识对象建议具备以下治理维度：

| 字段           | 用途         |
| -------------- | ------------ |
| source_id      | 来源         |
| source_version | 来源版本     |
| confidence     | 置信度       |
| status         | 生命周期状态 |
| valid_from     | 业务有效开始 |
| valid_to       | 业务有效结束 |
| recorded_at    | 系统记录时间 |
| created_by     | 创建人       |
| reviewed_by    | 审核人       |
| classification | 数据分级     |

还需要特别注意删除。

用户删除一份文档时，不能只删除文件。

需要建立级联失效流程：

```text
Document Deleted
  ↓
Passage Invalidated
  ↓
Embedding Invalidated
  ↓
Evidence Invalidated
  ↓
Extracted Knowledge Re-evaluated
  ↓
Graph Projection Updated
```

这里不建议无条件删除关联 Entity。

因为一个实体可能同时被多份文档支持。

正确做法是撤销对应证据，再重新评估该实体、关系或事实是否仍然成立。

# 第八部分：直接在原代码上重构的实施方案

这是七项决策中，对工程实施影响最大的一项。

这里支持渐进替换，但不建议采用传统意义上的“大爆炸式重写”。

这里的理解是：

- V2（旧 Go 实现）保留为行为参考与回滚点，不再新增功能。
- 保持现有业务入口、API 路径和数据表不变。
- 在 `backend/`、`packages/modules/` 内建立新的 Domain / Application / Port 边界。
- 逐模块替换旧实现。
- 在迁移过程中保证旧 API 仍然可用。
- 最终删除旧实现和兼容代码。

也就是：

**Strangler Refactoring：按模块替换，旧系统继续服务直到切换完成，而不是大爆炸重写。**

## 8.1 代码重构策略

建议先建立三个边界。

**Legacy Layer**

V2（旧 Go 实现）的 Handler、Service、DAO、旧业务模型。

逐步退出。

**Compatibility / Anti-Corruption Layer**

旧 API 适配、新旧模型转换、旧数据兼容、旧调用路由。

**New Domain Layer**

新领域模型、业务服务、Repository 接口、事件协议。

最终目标。

**Infrastructure Adapters**

PostgreSQL / ES / Vector DB / Graph DB / NATS / Object Storage。

这里有个原则：

旧代码不能继续成为新模块的依赖。

正确方向：

```text
Legacy API
    ↓
Compatibility Adapter
    ↓
New Domain Service
    ↓
New Repository
```

不应该变成：

```text
New Domain Service
    ↓
Legacy Service
    ↓
Legacy DAO
```

否则只是换了目录，没有真正重构。

## 8.2 代码目录建议

> 以下为历史建议，不是当前目录；现行布局与包清单分别以 `docs/V3_仓库目录划分.md`、`docs/design/V3_0_模块索引.md` 为准。

统一 pnpm workspace：`backend/` 只做组装，业务模块只进 `packages/modules/<domain>/`。

CoreKG：

```text
packages/modules/
├── source/
├── document/
├── processing/
├── extraction/
├── retrieval/
└── context/

（每个模块内部固定 domain / application / infrastructure / interfaces）

backend/corekg/
├── src/
│   ├── main.ts
│   ├── modules.ts          # 模块注册
│   └── workers/            # ingestion / parsing / extraction / indexing / retrieval
└── package.json

migrations/
packages/contracts/openapi/
tests/                      # integration / e2e / evaluation / fixtures
```

InsGraph：

```text
packages/modules/
├── entity/
├── relation/
├── fact/
├── event/
├── ontology/
├── evidence/
└── graph/

backend/insgraph/
├── src/
│   ├── main.ts
│   ├── modules.ts
│   └── workers/            # extraction / resolution / publishing / projection
└── package.json

migrations/
packages/contracts/
tests/
```

### Shared Knowledge Core 仓库怎么处理？

这里建议不要一开始就建立第三个独立部署的业务系统。

可以先建立独立 TS 模块（pnpm workspace 包，不是独立服务）：

```text
packages/modules/knowledge-core/
├── src/
│   ├── identity/
│   ├── tenant/
│   ├── workspace/
│   ├── space/
│   ├── permission/
│   ├── evidence/
│   ├── provenance/
│   ├── event/
│   ├── job/
│   ├── model/
│   ├── protocol/
│   └── sdk/
```

`backend/corekg`、`backend/insgraph` 通过包名引入。

但要注意，`knowledge-core` 只存放稳定的共享领域规范和基础设施抽象。

不要把 CoreKG 的 Document Service 或 InsGraph 的 Entity Service 塞进来。

否则最终会演变成一个无法维护的 Common 巨型模块。

## 8.3 数据库迁移策略

建议分四步：

| 阶段 | 操作                | 风险控制     |
| ---- | ------------------- | ------------ |
| 1    | 新表、新字段、新索引 | 不影响旧表   |
| 2    | 旧数据映射到新模型   | 保留原始 ID  |
| 3    | 新旧读对比           | 不影响线上写入 |
| 4    | 新模型成为权威写入路径 | 旧 API 走兼容层 |

对于 PostgreSQL：

- 采用 Expand / Migrate / Contract。
- 新字段先允许兼容旧数据。
- 大表回填分批执行。
- 避免长事务和大范围锁表。
- 使用索引并发创建。
- 数据迁移必须可重复执行。
- 保留旧字段的回滚窗口。

对于 Elasticsearch：

- 新旧 Index 并存。
- 新索引使用版本化 Mapping。
- 全量回填后进行增量同步。
- 使用 Alias 切换。
- 保留旧索引一段时间。

对于 Graph DB：

- 直接从 PostgreSQL 重建新投影。
- 不要把旧图谱数据库当作新图谱的权威数据源。
- 对比节点、边、属性和关系数量。
- 验证重点查询。
- 最终切换新投影。

**特别注意：新旧系统切换期间，不建议对同一业务对象同时开放两套独立写入路径。**

双写很容易产生数据冲突。优先采用单一权威写入 + Outbox 事件 + 异步投影。

## 8.4 原有 API 兼容策略

例如原来：

`POST /api/knowledge/search`

新接口：

`POST /api/v1/retrieval/query`

旧接口可以继续存在：

```text
Legacy API
   ↓
Compatibility Adapter
   ↓
New Retrieval Service
```

所有旧 API 都应该建立映射表：

| 旧接口     | 新接口                 | 处理方式 |
| ---------- | ---------------------- | -------- |
| 旧知识库搜索 | retrieval/query        | 适配     |
| 旧文档上传   | sources / documents    | 适配     |
| 旧知识库问答 | retrieval + generation | 适配     |
| 旧图谱查询   | graph/query            | 适配     |
| 旧实体管理   | entities               | 适配     |

建议旧 API 增加弃用标识、迁移日志和调用统计。

不要因为内部重构就要求 Lework、Chat2DB 或现有客户系统同步大规模修改。

# 第九部分：技术实施 PRD

下面把上述架构转化成实际研发任务。

## 9.1 项目目标

项目名称：Enterprise Knowledge Infrastructure V2

包含：

- CoreKG V2。
- InsGraph V2。
- Shared Knowledge Core。
- Knowledge Integration API。

### 建设目标

| 编号 | 目标         | 验收标准                                  |
| ---- | ------------ | ----------------------------------------- |
| G01  | 统一组织空间 | Organization / Workspace / Space 完整可用 |
| G02  | 统一知识模型 | Document、Passage、Evidence 等可关联      |
| G03  | 统一文档处理 | 不同 Parser 输出统一 IR                   |
| G04  | 多模态知识处理 | 文本、表格、图片、图表可管理              |
| G05  | 统一知识抽取 | Entity、Relation、Fact、Event             |
| G06  | 统一知识发布 | 置信度策略与人工审核                      |
| G07  | 统一检索     | Fast / Adaptive / Agentic                 |
| G08  | 图谱投影     | PostgreSQL 到 Graph DB 异步同步           |
| G09  | Agent Context | 提供统一 Context API                     |
| G10  | 知识治理     | 权限、来源、版本、有效期                  |
| G11  | 旧系统兼容   | 现有主要功能可继续使用                    |
| G12  | 可观测和评估 | 检索、解析、抽取有评估体系                |

## 9.2 功能需求

### A. Knowledge Core

P0 必须实现。

| 模块         | 功能                  | 优先级 |
| ------------ | --------------------- | ------ |
| Organization | 租户管理              | P0     |
| Workspace    | 工作空间管理          | P0     |
| Space        | 知识空间管理          | P0     |
| Identity     | 统一用户身份          | P0     |
| Membership   | 成员管理              | P0     |
| Permission   | RBAC + Resource ACL   | P0     |
| Provenance   | 知识来源追踪          | P0     |
| Evidence     | 证据统一管理          | P0     |
| Job          | 异步任务管理          | P0     |
| Event        | 事件发布与消费        | P0     |
| Model Gateway | 统一模型接入         | P0     |
| Audit        | 操作审计              | P0     |

### B. CoreKG

P0 必须实现。

| 模块               | 功能              | 优先级 |
| ------------------ | ----------------- | ------ |
| Source             | 文件、网页、数据库等数据源 | P0 |
| Document           | 文档管理与版本管理 | P0    |
| Parser             | 解析器路由        | P0     |
| Document IR        | 统一中间表示      | P0     |
| Passage            | 语义内容管理      | P0     |
| Chunker            | 多策略切分        | P0     |
| Embedding          | 多模型向量管理    | P0     |
| Indexing           | 全文、向量索引    | P0     |
| Hybrid Search      | 混合检索          | P0     |
| Reranker           | 结果重排          | P0     |
| Fast Retrieval     | 快速检索          | P0     |
| Adaptive Retrieval | 动态检索          | P1     |
| Agentic Retrieval  | 多轮规划检索      | P1     |
| Context Engine     | 上下文组装        | P1     |
| Knowledge QA       | 知识问答          | P0     |
| Extraction         | 知识抽取任务编排  | P0     |

### C. InsGraph

P0 必须实现。

| 模块              | 功能       | 优先级 |
| ----------------- | ---------- | ------ |
| Entity            | 实体管理   | P0     |
| Entity Resolution | 实体消歧   | P0     |
| Relation          | 关系管理   | P0     |
| Fact              | 事实管理   | P0     |
| Event             | 事件管理   | P1     |
| Ontology          | 本体管理   | P1     |
| Evidence Linking  | 证据关联   | P0     |
| Confidence Policy | 置信度策略 | P0     |
| Review Center     | 人工审核   | P0     |
| Publishing        | 知识发布   | P0     |
| Graph Projection  | 图数据库投影 | P0   |
| Graph Query       | 图谱查询   | P0     |
| Graph Traversal   | 多跳查询   | P1     |
| Reasoning         | 图谱推理   | P2     |

这里的 P0/P1/P2 是功能交付优先级，不代表所有功能都要在第一个版本一次性实现。

### D. Knowledge Integration

| 模块          | 功能          | 优先级 |
| ------------- | ------------- | ------ |
| Knowledge API | 统一知识访问入口 | P0  |
| Search API    | 统一搜索      | P0     |
| Retrieve API  | 智能检索      | P0     |
| Graph API     | 图谱查询      | P0     |
| Fact API      | 事实查询      | P0     |
| Context API   | 任务上下文    | P1     |
| MCP Server    | Agent 工具接入 | P1    |
| TS SDK       | TS 应用集成   | P0     |

# 第十部分：技术选型与工程规范

## 10.1 推荐技术栈

基于现有 PostgreSQL、Elasticsearch、NATS、SeaweedFS 的技术基础，V3 后端统一用 TypeScript + Singer Framework，基础设施尽量复用。

| 领域            | 推荐方案                     | 说明             |
| --------------- | ---------------------------- | ---------------- |
| Backend         | TypeScript / Node.js LTS     | 业务核心         |
| Framework       | Singer Framework（自研）     | 模块结构、显式 DI |
| API             | Fastify + Zod + OpenAPI      | 外部接口与校验   |
| Internal RPC    | 模块公开 Port / HTTP         | 不引入第二套 RPC |
| Database        | PostgreSQL                   | 权威数据         |
| ORM / SQL       | Kysely + pg                  | 复杂查询写显式 SQL |
| Test            | Vitest / Playwright          | 单测、集成、E2E  |
| Full-text Search | Elasticsearch               | 全文、BM25       |
| Vector Search   | Elasticsearch kNN / pgvector | 按现有规模选择   |
| Graph DB        | Neo4j 或现有 Graph DB        | 查询投影         |
| Object Storage  | SeaweedFS / S3               | 原始文件与 IR    |
| Event Bus       | NATS JetStream               | 异步事件         |
| Cache           | Redis                        | 缓存、短期状态   |
| Workflow        | 自研 Job Runtime             | 第一阶段不必引入复杂工作流引擎 |
| Parsing         | Docling / MinerU / PaddleOCR | 解析器适配       |
| LLM             | 统一 Model Gateway           | 支持多模型       |
| Embedding       | 多 Embedding Provider        | Profile 管理     |
| Reranker        | Cross-Encoder / API          | 可插拔           |
| Observability   | OpenTelemetry + Prometheus   | 监控与追踪       |
| Deployment      | Docker / K8s                 | 独立部署         |

### 一个重要的存储决策

不要因为已经决定 PostgreSQL 是权威存储，就强制把所有 Passage 都放 PostgreSQL。

建议：

- Document 元数据：PostgreSQL。
- Passage 元数据和身份：PostgreSQL。
- 大型 IR：Object Storage。
- Passage 全文检索：Elasticsearch。
- Embedding：Elasticsearch 或专用 Vector DB。
- Entity、Relation、Fact、Event：PostgreSQL。
- Graph Query Projection：Graph DB。

这套组合在一致性和检索性能之间比较均衡。

## 10.2 工程规范

建议明确以下规则：

**规则一：Domain 不依赖 Infrastructure。**

```ts
export interface EntityRepository {
  get(id: bigint): Promise<Entity | null>;
  save(entity: Entity): Promise<void>;
}
```

PostgreSQL 和 Graph DB 的实现放在 Infrastructure。

**规则二：Service 负责业务编排，不负责直接写 SQL。**

**规则三：跨产品调用必须通过接口。**

CoreKG 不应该直接操作 InsGraph 的数据库。

**规则四：异步任务必须具备幂等性。**

每个 Job 需要：

- Job ID。
- Idempotency Key。
- Retry Policy。
- Timeout。
- Dead Letter。
- Execution State。

**规则五：模型调用必须统一经过 Model Gateway。**

不要让每个业务模块直接维护不同的模型 Provider 配置。

**规则六：所有检索和抽取结果必须可观测。**

必须能够定位：

- 使用了哪个模型？
- 使用了哪个 Prompt？
- 访问了哪个数据源？
- 执行了哪个检索器？
- 耗费多少 Token？
- 延迟多少？
- 最终结果如何？

# 第十一部分：研发实施计划

建议分为六个阶段，但允许不同模块并行开发。

## 建议研发路线图

建议按阶段验收，而不是单纯按开发时间验收。

1. **Phase 0 · 现有系统盘点与架构准备**（P0，建议 1～2 周）
   - 原代码模块盘点。
   - 现有数据库盘点。
   - API 盘点。
   - 数据量与性能基线。
   - 领域模型设计。
   - 建立新旧代码边界。
   - 定义统一 ID 和事件协议。

   验收：架构 RFC、ERD、API Contract、迁移计划。

2. **Phase 1 · Knowledge Core**（建议 3～4 周）
   - Organization / Workspace / Space。
   - 统一权限。
   - Evidence / Provenance。
   - Job / Event。
   - Model Gateway。
   - 数据迁移基础设施。

   验收：两个系统可以使用统一的空间、身份、权限和任务协议。

3. **Phase 2 · CoreKG V2 基础能力**（建议 4～6 周）
   - Source / Document。
   - Document Version。
   - Document IR。
   - Passage。
   - Parser Adapter。
   - Indexing。
   - Fast Retrieval。
   - Hybrid Search。

   验收：可以完整上传、解析、索引、搜索和追溯证据。

4. **Phase 3 · InsGraph V2**（建议 4～6 周）
   - Entity / Relation / Fact。
   - Entity Resolution。
   - Evidence Linking。
   - Confidence Policy。
   - Review Center。
   - PostgreSQL 权威存储。
   - Graph Projection。

   验收：知识抽取、审核、发布和图谱查询形成闭环。

5. **Phase 4 · 智能检索与 Context**（建议 3～5 周）
   - Adaptive Retrieval。
   - Agentic Retrieval。
   - Evidence Evaluator。
   - Retrieval Controller。
   - Context API。
   - MCP / TS SDK。

   验收：复杂查询可以联合使用文档、实体、关系和事实。

6. **Phase 5 · 旧代码替换与生产验证**（建议 3～5 周）
   - 旧 API 适配。
   - 数据回填。
   - 新旧读对比。
   - 性能压测。
   - 权限测试。
   - 灰度切换。
   - 旧实现清理。

   验收：现有业务功能在新架构下正常运行，完成生产切换。

整体初步规划约 18～28 周。

这是按模块顺序推进的保守规划区间，不是承诺工期。部分工作可以并行，例如 CoreKG 的 IR 和 InsGraph 的本体模型可以同时设计，但统一领域规范必须先冻结。

## 11.1 团队分工建议

考虑到这是基础设施级重构，不建议把所有模块平均分配给开发人员。

| 角色            | 主要负责                          |
| --------------- | --------------------------------- |
| 架构负责人      | Domain Model、边界、API、技术决策 |
| CoreKG 负责人   | 文档、IR、解析、检索              |
| InsGraph 负责人 | 实体、关系、事实、本体            |
| 平台负责人      | 权限、任务、事件、模型网关        |
| 算法工程师      | Embedding、Reranker、抽取、评估   |
| 前端负责人      | 文档管理、知识空间、图谱、审核    |
| 测试负责人      | 数据正确性、检索评估、E2E、回归   |

其中，架构负责人不能只负责写文档，还必须对跨模块的 Domain Contract 和代码边界进行持续审查。

# 第十二部分：验收标准与质量门禁

这次重构不能只验收功能是否能跑通。

必须同时验收正确性、性能、可维护性和可迁移性。

下面建议初始验收目标。

## 12.1 功能验收

| 指标                        | 目标             |
| --------------------------- | ---------------- |
| 文档解析任务闭环            | 100% 有明确状态  |
| 文档来源追溯                | 100%             |
| Passage 来源追溯            | 100%             |
| 已发布 Fact 证据关联         | 100%             |
| PostgreSQL → Graph 投影恢复 | 支持全量重建     |
| 检索权限过滤                | 100% 强制生效    |
| 旧 API 兼容                 | 关键 API 100%    |
| 异步任务幂等                | 核心任务 100%    |

## 12.2 性能验收

初期可以设定以下目标：

| 指标                       | 初始目标  |
| -------------------------- | --------- |
| Fast Retrieval P95         | ≤ 1.5 秒  |
| Adaptive Retrieval P95     | ≤ 6 秒    |
| Agentic Retrieval P95      | ≤ 20 秒   |
| Graph Projection 延迟 P95  | ≤ 5 秒    |
| 普通 Entity 查询 P95        | ≤ 300ms   |
| API 可用性                  | ≥ 99.9%   |

以上应明确测试数据量、并发量、硬件配置和缓存条件后再进行正式验收。Agentic Retrieval 的延迟还需要单独统计模型调用等待时间。

## 12.3 检索质量验收

建议建立一套独立的 Retrieval Evaluation Dataset。

至少包括：

- 简单语义检索。
- 精确关键词检索。
- 多条件检索。
- 表格查询。
- 多文档关联。
- 图谱多跳查询。
- 权限过滤。
- 版本冲突。
- 过期知识。
- 无答案问题。

建议目标：

| 指标                       | 初始目标 |
| -------------------------- | -------- |
| Recall@10                  | ≥ 90%    |
| NDCG@10                    | ≥ 0.80   |
| Evidence Citation Accuracy | ≥ 95%    |
| 无权限数据泄漏              | 0        |
| 已知冲突事实正确处理率       | ≥ 95%    |

这些是建议目标，必须先建立标注集，再通过实际基线确定是否合理。

## 12.4 工程质量门禁

考虑到之前提到过 Vibe Coding 导致工程质量差、Bug 多的问题，这次重构建议增加强制工程门禁：

- 新 Domain 必须有单元测试。
- Repository 必须有集成测试。
- API 必须有契约测试。
- Worker 必须有幂等性测试。
- 权限必须有负向测试。
- 数据迁移必须有回滚或恢复方案。
- 核心业务流程必须有 E2E 测试。
- 检索策略必须有离线评估。
- 关键路径必须有性能基准。
- 禁止新模块直接依赖旧模块的 DAO 和 Model。

尤其建议在 CI 中增加架构依赖检查，避免重构进行到一半又退化成原有的层级混乱。

# 第十三部分：需要提前控制的架构风险

这里有七个风险需要在项目启动前明确。

| 风险                 | 可能产生的问题           | 控制措施                                                |
| -------------------- | ------------------------ | ------------------------------------------------------- |
| 共享核心过度膨胀     | Knowledge Core 成为巨型模块 | 只放稳定共享领域能力                                    |
| 领域模型过度设计     | 研发长期停留在建模阶段   | 先支持 Document、Passage、Evidence、Entity、Relation、Fact |
| 多存储数据不一致     | ES、PG、Graph 数据不一致 | PG 权威存储 + Outbox                                    |
| 实体消歧错误         | 不同企业对象被错误合并   | 自动匹配 + 审核 + 可拆分                                |
| 置信度失真           | 错误知识自动发布         | 校准、证据校验、冲突检测                                |
| Agentic 检索成本失控 | 延迟和 Token 消耗过高    | 三级检索 + 预算控制                                     |
| 原代码重构失控       | 新旧架构长期并存         | 模块负责人、弃用时间表、CI 架构门禁                     |

还有两个建议明确禁止的设计：

**第一，不要过早建设通用知识图谱平台。**

不要一开始就追求：

- 任意本体继承。
- 任意关系推理。
- 通用规则引擎。
- 通用知识编译器。
- 通用 Agent 自主构建图谱。

先把 Entity、Relation、Fact、Evidence、Ontology 的基础闭环做好。

**第二，不要把 Knowledge Core 设计成一个新的巨型中间层。**

CoreKG 和 InsGraph 各自仍然需要有独立的 Domain Model。共享的是稳定的基础协议和平台能力，而不是所有业务逻辑。

# 第十四部分：第一期实际交付什么？

上面的方案是完整目标架构，但如果直接按照完整 PRD 开发，容易导致项目周期过长。

建议 V2.0 第一版只要求完成三个完整闭环。

**闭环一：文档知识闭环**

```text
上传文件 → 解析 → IR → Passage → Index → Search → Evidence
```

由 CoreKG 负责，确保任何文档都能被准确解析、检索和追溯。

**闭环二：结构化知识闭环**

```text
Document → Extraction → Entity / Relation / Fact → Review / Auto Publish → Graph
```

由 CoreKG + InsGraph 协作，确保知识可以从文档中提取、审核、发布和查询。

**闭环三：Agent 知识消费闭环**

```text
Agent Task → Context API → Document + Graph + Fact → Context Package
```

由 Lework 消费，确保知识真正成为 Agent 的执行能力。

这三个闭环完成后，CoreKG 和 InsGraph 才算真正完成从传统知识库、知识图谱向企业知识基础设施的升级。

## 14.1 第一版暂时不做什么

为了控制项目规模，建议暂缓：

- 完整的企业级 Ontology 编辑器。
- 通用规则推理引擎。
- 自动化知识图谱构建 Agent。
- 复杂的跨组织知识联邦。
- 多模态视频知识库。
- 通用 SQL 智能问数（由 Chat2DB 负责）。
- 复杂的知识市场。
- 自动知识运营和自主知识修正。

这些都可以在基础能力稳定后逐步加入。

# 第十五部分：正式启动前的架构交付物

建议将本次重构拆成以下八份独立设计文档，不要只保留这一份总 PRD。

| 文档                             | 内容                             | 优先级 |
| -------------------------------- | -------------------------------- | ------ |
| 01 Architecture RFC              | 总体架构、模块边界、部署架构     | P0     |
| 02 Domain Model                  | 完整领域对象、关系、生命周期     | P0     |
| 03 Database Design               | PostgreSQL、ES、Graph 数据模型   | P0     |
| 04 Document IR Specification     | IR Schema、Block、Parser Adapter | P0     |
| 05 Knowledge API Specification   | REST API、SDK、事件协议          | P0     |
| 06 Retrieval Engine Design       | Fast / Adaptive / Agentic        | P0     |
| 07 Knowledge Extraction Design   | 抽取、消歧、置信度、审核         | P0     |
| 08 Migration & Engineering Guide | 原代码重构、数据迁移、测试门禁   | P0     |

每份文档都应该有版本、负责人、评审记录和验收标准。

## 最后，对这次重构的三个关键建议

**1. 先统一领域模型，不要先动技术栈。**

现有 PostgreSQL、ES、NATS、对象存储等基础设施已经能够支撑相当多的目标能力。现在更重要的是明确每种数据的权威来源和业务边界。

**2. CoreKG 和 InsGraph 的融合点应该是 Evidence，而不是数据库。**

两者不需要共享所有数据，但必须能够共同理解一条知识来自哪里、对应哪个文档版本、依据是什么、是否可信。

**3. 把 Agent Context 作为最终产品出口。**

未来 CoreKG 和 InsGraph 的价值不只是让用户搜索知识，而是让 Lework 和其他行业 Agent 在执行任务时，准确地获得企业知识。

## 最终产品架构定位

```text
CoreKG + InsGraph
Enterprise Knowledge Infrastructure

CoreKG
企业内容理解、知识加工、智能检索与上下文供给。

InsGraph
企业实体、事实、关系、事件与业务语义管理。

Knowledge Core
统一身份、空间、权限、证据、知识治理与任务协议。

最终目标
让任何企业 Agent 都可以安全、准确、可追溯地使用企业知识。
```

**建议：下一步不要立即开始编写代码，而是先完成 01～04 四份基础设计文档，并对照现有 CoreKG、InsGraph 的实际代码和数据库做一次差距分析。**

这一步决定后续重构是有序演进，还是又一次边写边改的 Vibe Coding。

以上是一份目标架构级 PRD，尚未对现有仓库代码、数据库表和 API 做实际审计，因此具体表结构迁移和旧接口映射还需要基于代码现状进一步细化。

其中，TypeScript 模块化架构、PostgreSQL 权威存储、ES 检索、NATS JetStream 和独立 Worker 的方案，沿用了现有基础设施，只把语言与框架统一到 TypeScript + Singer Framework，避免维护两套领域模型。
