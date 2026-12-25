# CoreKG + InsGraph 技术架构与研发 Roadmap

**项目定位：企业级知识基础设施（Enterprise Knowledge Infrastructure）**

>
> 状态：**目标态能力清单**，不是当前排期。文中 Workspace/Knowledge Space 旧模型统一映射为 `Organization → Namespace`（见 `../design/V3_0_命名空间与插件架构.md`）；v1 所有基础设施先用 PostgreSQL 实现（检索、图、消息、缓存），Elasticsearch / NATS / 独立图库按 `../V3_技术栈.md` 的适配器策略后置。
>
> 实施状态已回写（2026-12-21）：见[实施阶段 - 当前实施状态](实施阶段.md#当前实施状态2026-12-21)；Phase 0–2 基本完成，Phase 3–4、6–8 部分完成，Phase 5/9 未开始或仅局部起步。

本文是总览与索引，能力树与实施顺序已拆分为独立文件：

- [能力总树](能力总树.md)：Knowledge Core、CoreKG、InsGraph、Retrieval Harness、Context Engine、Agent Integration、知识应用、数据基础设施、管理平台、工程体系
- [实施阶段](实施阶段.md)：Phase 0–9 的实施顺序、目标与验收
- [核心接口](核心接口.md)：后端模块公开 Port 与执行层接口

## 技术架构原则

- TypeScript + Singer Framework：后端服务（`backend/corekg`、`backend/insgraph`、`backend/cli/*`）、业务模块、执行层与前端使用同一语言与框架。
- 业务模块：`packages/modules/<domain>/`，按 `domain / application / infrastructure / interfaces` 分层；Retrieval Harness、Context Engine、MCP 与 SDK 都在 TS 侧实现，通过模块公开 Port 调用知识能力。
- 公共机制 `packages/framework/`、外部适配 `packages/integrations/`、契约 `packages/contracts/`、前端 `frontend/web/`。
- Python：文档解析、OCR、多模态处理及专业算法 Worker（保留为独立计算服务，不迁 TS）。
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

同一套 TS 栈内部仍要避免重复业务逻辑，因此优先稳定[核心接口](核心接口.md)：知识能力只通过模块公开 Port / application service 暴露，执行层与消费方不复制领域模型。

## 边界约束

1. 任何服务、前端与 Agent 都不直接操作 PostgreSQL、Elasticsearch 和 Graph DB，一律经 `packages/integrations` 与模块 Port 访问。
2. 不实现第二套 Entity、Fact、Document 等领域模型；执行层只做规划、编排与结果组装。
3. 执行层（Retrieval Harness / Agent Loop）与后端同为 TypeScript，通过模块 Port 或 API 使用知识能力，不深层导入模块内部文件。
4. 模型驱动的动态 Agent Loop 只存在于执行层，领域模块不承担。
5. Python Worker 通过标准任务和数据协议接入，不直接改变领域数据。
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
