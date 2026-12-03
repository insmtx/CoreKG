# CoreKG + InsGraph 技术架构与研发 Roadmap

**项目定位：企业级知识基础设施（Enterprise Knowledge Infrastructure）**

本文是总览与索引，能力树与实施顺序已拆分为独立文件：

- [能力总树](能力总树.md)：Knowledge Core、CoreKG、InsGraph、Retrieval Harness、Context Engine、Agent Integration、知识应用、数据基础设施、管理平台、工程体系
- [实施阶段](实施阶段.md)：Phase 0–9 的实施顺序、目标与验收
- [核心接口](核心接口.md)：Go 领域服务接口与 TypeScript 执行层接口

## 技术架构原则

- Go：知识领域模型、业务逻辑、数据管理、权限控制、确定性检索能力。
- Node.js / TypeScript：Retrieval Harness、Agent Loop、动态检索规划、MCP、SDK、生态适配。
- Python：文档解析、OCR、多模态处理及专业算法 Worker。
- PostgreSQL：业务数据、实体、关系、事实的权威存储。
- Elasticsearch：全文检索、BM25、向量检索及混合检索。
- Graph DB：图谱查询投影，不作为实体和事实的权威存储。
- SeaweedFS / S3：原始文件和中间产物存储。
- NATS JetStream：事件总线和异步任务调度。

## 实施原则

这里不建议按照模块树从上到下开发，而是按照业务闭环和依赖关系推进。否则容易出现底层做了很多、产品却无法使用的情况。

## 优先级与模块依赖

| 模块                       | 优先级 | 依赖                    |
| ------------------------ | --- | --------------------- |
| Knowledge Core           | P0  | 基础                    |
| Document Management      | P0  | Knowledge Core        |
| Document Parsing / IR    | P0  | Document Management   |
| Passage / Chunking       | P0  | Document IR           |
| Embedding / Indexing     | P0  | Passage               |
| Fast Retrieval           | P0  | Indexing              |
| Entity / Relation / Fact | P0  | Knowledge Core        |
| Evidence / Provenance    | P0  | Knowledge Core        |
| Knowledge Extraction     | P0  | CoreKG + InsGraph 模型  |
| Entity Resolution        | P0  | Entity                |
| Knowledge Governance     | P0  | Extraction            |
| Graph Projection         | P0  | PostgreSQL 知识模型       |
| Graph Query              | P0  | Graph Projection      |
| Unified Retrieval API    | P0  | CoreKG + InsGraph     |
| Adaptive Retrieval       | P1  | Unified Retrieval API |
| Retrieval Harness        | P1  | Knowledge Tools       |
| Agentic Retrieval        | P1  | Retrieval Harness     |
| Context Engine           | P1  | Unified Retrieval API |
| MCP Server               | P1  | SDK / API             |
| TypeScript SDK           | P1  | API                   |
| Framework Adapters       | P2  | TypeScript SDK        |
| Advanced Reasoning       | P2  | Graph Query + Harness |
| Agent Memory             | P2  | Context Engine        |
| Multimodal Knowledge     | P2  | Document IR           |
| Knowledge Marketplace    | P2  | 平台能力                  |

## 核心接口

为了避免 Go 和 Node.js 两套技术栈产生重复业务逻辑，建议优先稳定[核心接口](核心接口.md)。

## 边界约束

1. Node.js 不直接操作 PostgreSQL、Elasticsearch 和 Graph DB。
2. Node.js 不实现第二套 Entity、Fact、Document 等领域业务模型。
3. Node.js 只通过 Go 提供的稳定 API 使用知识能力。
4. Go 不负责模型驱动的动态 Agent Loop。
5. Python Worker 通过标准任务和数据协议接入，不直接改变 Go 领域数据。
6. 所有正式实体、关系和事实都必须具备来源与版本信息。
7. PostgreSQL 是实体和事实的权威数据源，Graph DB 只能通过投影更新。
8. 所有检索工具必须执行权限检查，不能因为调用方是 Agent 就默认拥有权限。

## 三个核心闭环

虽然整体架构很大，但我认为第一轮研发不应该追求全部模块完成，而是先把下面三个闭环跑通。

### 闭环 A：文档知识闭环

```
上传文档
  → 解析
  → Document IR
  → Passage
  → Embedding
  → Index
  → Retrieval
  → Evidence
  → Answer
```

### 闭环 B：结构化知识闭环

```
Document
  → Extraction
  → Entity Resolution
  → Entity / Relation / Fact
  → Evidence Linking
  → Confidence Evaluation
  → Review / Auto Publish
  → PostgreSQL
  → Graph Projection
  → Graph Query
```

### 闭环 C：Agent 知识消费闭环

```
Agent Task
  → Query Understanding
  → Planner
  → Tool Registry
  → Knowledge Tools
  → Executor
  → Observation
  → Evaluator
  → Replanning
  → Context Builder
  → Evidence Package
  → Agent Response
```

这三个闭环形成以后，你就不只是拥有一个文档知识库和一个知识图谱，而是拥有一套能够被 Lework、Chat2DB、第三方 Agent 以及未来行业业务系统共同使用的知识基础设施。

**我的建议是：** 把[以上能力树](能力总树.md)作为长期总 Roadmap，将 Phase 0–4 作为第一轮核心研发目标，Phase 5–7 作为 Agent 化和生态开放目标，Phase 8–9 作为产品化与平台化目标。不要在第一轮就把本体推理、长期记忆、知识市场和复杂多模态全部纳入交付范围。
