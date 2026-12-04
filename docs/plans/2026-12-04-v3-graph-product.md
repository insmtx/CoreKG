# V3 图谱产品实施计划（M6）

> 目标：把 V2 用户可见的图谱能力在 V3 完整重写，两条路径一次交付。设计见 `../design/V3_3.0_图谱容器.md`。
> 基线：`124217bd5`（M1–M5 已合并，四项检查全绿）。

## 状态（2026-12-05）

- G1–G5 已实现并提交：`105f4ed5e` 容器、`742f51805` 查询、`8c87f6fde` 手工节点/边、`26fed8a64` 抽取、`e7adbe5af` 审核发布、`03abcd90e` 前端。
- 四项检查（lint / typecheck / test / build）全绿；curation、extraction、semantic 的真实 PG 集成测试已跑通。
- 前端沿用 V2 路由形状 `/graph`、`/graph/detail?id=`、`/graph/edit?id=`、`/graph/search-relationship?id=`，页面本体换成 `frontend/web/src/v3/pages/graph/`，由 `graph` feature flag 控制。
- 建图由 `POST /v3/graphs` 在同一事务内创建 `type='graph'` 的 space 与客户本体，不再先建空 space，避免失败残留。
- V2 的多标签节点模型未迁移：V3 一个实体只属于一个本体类；节点详情用邻居遍历 + 证据展示。


## 范围

交付：图谱容器、图查询、抽取、审核发布、V2 图谱 4 个页面接 V3、空白 + 1 个行业模板。
不交付：GraphRAG、跨 space 引用文档、旧 `forest.*` RPC、历史数据迁移、事实/事件 UI。

## G1 图谱容器

- [x] 迁移 `database/migrations/v3.1_0003__create_graphs.sql`
  - `ck_spaces_type` 增加 `graph`；
  - `knowledge_graphs`：`uk(space_id)`、`uk(ontology_id)`、`uk(org_id,name)`、`idx_knowledge_graphs_org_status`。
- [x] `tenancy`：`SpaceType` 增加 `"graph"`，`readSpaceType` 放行。
- [x] `semantic` 图谱容器
  - `domain/graph.ts`：`KnowledgeGraph`、`GraphStatus`。
  - `application/graph-service.ts`：建图（同事务建 space + 图谱 + 客户本体 `name='graph:<public_id>'`）、列表（ACL 收窄）、详情、改名、归档。
  - `infrastructure/postgres-graph.repository.ts`。
  - `interfaces/graph.routes.ts`：`/v3/graphs` CRUD，复用 `authenticator/spaces/authorizer` 端口。
  - `module.ts`：注入 `GraphSpacePort { create(db, input) }`，由装配层用 tenancy 实现，事务内传 `trx`。
- [x] 本体作用域
  - 图谱内所有类/关系查询按 `ontology_id` 过滤，不按名称跨本体解析；
  - 新增 `OntologyRepository.resolveClassInOntology(ontologyId, name)`、`listClasses(ontologyId)`、`listRelations(ontologyId)`；
  - 建/改/删 Tag、Edge 的路由挂在图谱下；被实体引用时删除返回 409；变更后 `ontologies.version + 1`。
- [x] `backend/insgraph/src/modules.ts` 装配 tenancy + permission + semantic；`corekg` 不新增图谱路由。
- [x] 测试：建图同时产生 space 与客户本体；跨组织 404；无 space 读权限 403；Tag 被引用不可删。

验收：手工建图谱、建类型、建节点/边、列表可见。

## G2 图查询

- [x] `semantic/application/graph-query.ts` + `infrastructure/postgres-graph-query.repository.ts`
  - 节点列表（`q`、`tag_id`、分页）、节点详情（含出/入边与证据）、邻居 1–3 跳、关系列表（subject/object/type/q）。
  - 遍历：递归 CTE，`depth ≤ 3`、`limit ≤ 500`，超限 400；`as_of` 只作用于 `relations` 有效期。
  - 只返回 `status='published'`；ACL 条件在 SQL 内，不先取后滤。
- [x] 路由：`/v3/graphs/:id/nodes`、`/nodes/:nodeId`、`/nodes/:nodeId/neighbors`、`/relations`、`/query`。
- [x] 测试：两跳只返回可达节点；不可见 space 不出现；depth/limit 越界 400；`as_of` 过滤过期边。

## G3 自动抽取

- [x] 迁移 `v3.1_0004__create_extraction.sql`：`extraction_runs`、`candidates`（按 3.4 字段与唯一键）。
- [x] `packages/modules/extraction`
  - `application/prompt.ts`：按图谱本体生成实体/关系抽取 Prompt（类名、属性、关系类型）。
  - `application/extraction-service.ts`：按 Passage 分批（≤4k token），并发 3，Zod 严格校验；未知类/关系、缺字段进 `failures`。
  - `application/consumers.ts` + `index-enqueuer` 同款：`graph.extract` 入队，幂等键 `extract:<graphId>:<versionId>:v1`。
  - `infrastructure/*`：run/candidate 仓储、Passage 读取、证据写入。
  - `interfaces/extraction.routes.ts`：`POST/GET /v3/graphs/:id/extractions`。
- [x] `backend/workers/ts/src/handlers.ts` 注册 `graph.extract`；`JOB_QUEUES` 加 `extract`。
- [x] `semantic` 导出 `GraphDirectory`（public id → id/spaceId/ontologyId）与 `OntologyReader` 供装配。
- [x] 测试：重跑同版本不翻倍；未知类型进 failures；只抽取已 parsed 的版本。

## G4 审核发布

- [x] 迁移 `v3.1_0005__create_curation.sql`：`review_tasks`、`publish_records`。
- [x] `packages/modules/curation`
  - 候选入审：抽取完成即为每条候选建 review_task（`proposed`）。
  - 通过：写 `entities/relations`（`status='published'`，保留证据 ID）→ `publish_records(action='publish')`。
  - 拒绝：候选 `rejected`，不写实体。
  - 批量发布/撤销：按 id 列表逐条，撤销写 `publish_records(action='deprecate')` 并把目标置 `deprecated`。
  - 冲突检测：同 subject+type+object 已存在有效关系时标 `conflicted`，不覆盖。
- [x] 路由：`GET /v3/graphs/:id/reviews`、`POST /v3/reviews/:id/approve|reject`、`POST /v3/graphs/:id/publish|deprecate`。
- [x] 测试：approve 后节点可见；reject 后不可见；撤销后从查询消失但记录保留；重复发布幂等。

## G5 前端

- [x] `frontend/web/src/config/features.ts` + `src/v3/FeatureGate.tsx`（M5 计划已有规格）：默认开 `graph`。
- [x] `frontend/web/src/api/v3/domains/graph.ts`：`forest.*` 28 个命令 → V3 接口；ID 转 `public_id`。
- [x] 路由：`/graph`、`/graph/:id`、`/graph/:graphId/edit`、关系检索走 V3；侧边栏保留入口。
- [x] 建图流程：`POST /v3/spaces(type=graph)` → `POST /v3/graphs`（适配层组合），失败时清理空 space。
- [x] 模板：空白 + 1 个真实行业模板（类/关系 + 属性），导入走标签/关系类型批量创建。
- [x] 测试：适配层单测（命令映射、ID 转换）；`features` 开关断言。

## G6 验收

- [x] 纯文本闭环已跑通（2026-12-05）：本机 `corekg`(18180) + `insgraph`(18181) + `workers-ts` + Python 解析 worker + OpenAI 兼容假模型。
  - 建图（模板 Person/Company + WORKS_AT）→ 上传 `notes.txt` → `parse_status=parsed` → `index_status=indexed` → 触发抽取 `succeeded 1/1` → 3 条候选 → 批量发布 → 节点 `Alice(Person)/Acme(Company)` 与关系 `WORKS_AT` 可查 → 发布记录 3 条。
  - 手工路径同环境复验：建 `Bob/Globex` 节点与关系后，邻居查询返回 `[Bob, Globex] / [WORKS_AT]`。
  - 假模型用于跳过外部 LLM：chat 返回固定实体/关系 JSON，embedding 返回 1024 维向量；生产需配置真实 provider/profile。
- [x] 前端经 Vite dev proxy 连通两个后端（2026-12-05）：`/v3/graphs|extractions|reviews|entities|relations|facts|events` → `insgraph`，其余 `/v3` → `corekg`；图谱列表、节点、审核、文档树接口走代理返回正常，`/graph` SPA 路由 200（未做浏览器渲染验证）。
- [ ] 手工闭环与文档闭环按设计文档验收项逐条走通（纯文本已通过；PDF 需 MinerU 可用）。
- [ ] 扫描件 OCR：上传扫描 PDF → `parse_status=parsed` → 有 Passage（阻塞见下）。
- [x] 权限负向：非成员 403、跨组织 404、列表不泄漏不可见图谱。
- [x] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全绿。

## 已知阻塞

- MinerU 实例 `https://corekg-doc.test.i.yygu.cn:58081` 健康检查正常，但每次 `/file_parse` 都在模型初始化阶段失败：`CUDA error: CUDA-capable device(s) is/are busy or unavailable`（`backend=pipeline` 与关闭公式/表格/图像分析后同样失败）。扫描件与 PDF 解析验收需服务端恢复 GPU 后再跑。
