# AGENTS.md

CoreKG — 知识库 / RAG 对话服务。**统一使用 TypeScript + Singer Framework。**

## 工程决策原则（Engineering Decision Principles）

在任何项目的需求分析、架构设计、技术选型、编码实现、重构、迁移和系统演进过程中，必须遵循以下原则：

### 1. 长期质量优先

唯一的核心决策目标是构建长期可维护、可演进、可靠、清晰的软件系统。

不得为了降低短期成本而牺牲系统的长期质量。

### 2. 不以成本作为决策约束

以下因素不得作为降低方案质量、选择次优架构或回避必要工作的理由：

- 开发成本和开发时间
- 设计与架构实施成本
- 重构和迁移成本
- 技术实现难度
- 人力投入和团队学习成本
- 短期交付速度

当高质量方案与低成本方案发生冲突时，默认选择长期质量更高的方案，而不是成本更低的方案。

### 3. 优先选择正确的架构

应优先考虑：

- 清晰、合理的领域边界和模块职责
- 高内聚、低耦合
- 明确的数据模型与接口契约
- 可测试、可观测、可诊断
- 良好的扩展性和演进能力
- 可靠的数据一致性和故障恢复机制
- 尽可能减少长期技术债务

不得因为现有代码、历史架构或迁移工作量而固守不合理的设计。

### 4. 禁止为了省事而妥协

禁止以下行为：

- 为了少改代码而保留明显不合理的架构。
- 为了避免重构而在旧设计上不断打补丁。
- 为了快速实现而引入临时性、不可持续的设计。
- 为了减少开发工作而将不相关的职责混合在一起。
- 在存在明显更优方案时，仅以实现简单为理由选择低质量方案。

### 5. 避免过度设计

长期可维护性不等于无限增加抽象、组件、服务或技术栈。

架构应当与问题本身匹配。优先选择职责清晰、边界明确、行为可预测、复杂度可控的设计。

不应为了假设中的未来需求引入没有实际价值的复杂度。

### 6. 决策要求

当存在多个可行方案时：

1. 首先识别技术上真正合理的方案。
2. 比较其长期维护性、可靠性、可演进性和技术风险。
3. 明确指出各方案的长期缺陷和潜在技术债务。
4. 优先推荐长期综合质量最高的方案。

不得默认选择最便宜、最快或改动最少的方案。

**核心原则：我们是在建设一个值得长期维护和持续演进的软件系统，而不是在以最低成本完成当前任务。**

## 仓库现状（先读这一节）

- 新代码只进 `backend/`、`frontend/`、`packages/`、`database/`、`tools/`，一律 TypeScript，按 `docs/V3_SingerFramework规范.md` 执行。
- 根目录已是 pnpm workspace（`package.json`、`pnpm-workspace.yaml`、`turbo.json`），CI 已阻断四项检查；业务模块开始落地：`tenancy` 已含登录/初始化/成员/部门/登录配置与 API Key，其余按 `docs/design/V3_0_模块索引.md` 顺序补齐。
- 存储地基（2026-12-20，设计 `docs/superpowers/specs/2026-12-20-storage-layer-design.md`）：新增业务包 `storage`（作用域文件/媒体，`storage_files`、`media_derivatives`）与 `catalog`（统一目录/血缘/保留策略，`catalog_assets`、`catalog_lineage_edges`、`retention_policies`，对外 `CatalogServicePort`）；两模块表由迁移 `v3.4_0001__create_storage_foundation.sql` 一次建齐。
- Agent 记忆（2026-12-20，同一设计 §6.3/§10）：新增业务包 `memory`（`@corekg/memory`：`memory_items`、`memory_versions`、条件 `memory_vectors`（embedding 多版本投影/重建），四作用域写入/召回/遗忘）；`agents` 一等资源归 `chat`；表由迁移 `v3.4_0002__create_agent_memory.sql` 一次建齐；异步任务走 worker 队列 `memory`（`memory_extract`/`memory_reembed`）与 `maintenance`（`memory_compaction`）。
- 插件存储与运行时（2026-12-20，同一设计 §6.1/§9）：扩展 `plugin`（服务登记、作用域哈希令牌 `ckp_`、运行时路由 `/v3/plugin-runtime/v1/namespaces/:ns`、查询源声明与 `PluginServiceDirectory`/`PluginServiceInvoker` Port）与 `storage`（插件托管文件 `owner_kind='plugin'`、带索引 JSON 集合、配额默认 100MiB/10000 记录可按插件/集合覆盖）；迁移 `v3.4_0003__create_plugin_storage.sql` 建五表（`plugin_services`/`plugin_service_tokens` 归 `plugin`，`plugin_collections`/`plugin_records`/`plugin_storage_quotas` 归 `storage`）；环境变量 `PLUGIN_ALLOWED_HOSTS`（私网回调白名单）与 `PLUGIN_CALLBACK_SECRET`（回调 HMAC 签名）；插件不获得核心 DB 连接或桶凭据，鉴权/配额拒绝写审计。
- 联邦查询（2026-12-20，同一设计 §6.4/§11）：新增业务包 `query`（`@corekg/query`：`query_sources`、`query_runs`、`query_saved_results`，迁移 `v3.4_0004__create_query_federation.sql`）；七种源 kind（`internal_knowledge`/`internal_memory`/`database_connection`/`object_files`/`olap`/`saas_api`/`plugin`），`single` 单目标、`aggregate` 1..8 目标分别执行（并发 4），不做跨源 JOIN；执行限额默认 15s / 最长 60s / 1000 行 / 5MiB，执行记录只存摘要、哈希与计数，不存 SQL/参数/结果原文；`saas_api` 源只存公网 http(s) endpoint 与 `secret_ref`（须 `SOURCE_*` 环境变量引用，请求带 SSRF 防护），`plugin` 源经 `plugin` 模块 HMAC 回调（密钥 `PLUGIN_CALLBACK_SECRET`）调用已登记服务，均不落明文凭据；结果仅在显式保存时落 `storage_files` 表格快照 + catalog 资产与血缘；事件 `query.run.executed`/`query.result.saved`。
- 图谱核心能力阶段 0 / P0（2026-12-27，设计 `docs/superpowers/specs/2026-12-26-graph-core-capabilities-design.md`）：迁移 `v3.6_0002`（本体家族/不可变 EOV/绑定）、`v3.6_0003`（`entity_operations`/changes）、`v3.6_0004`（操作日志守卫）；`OntologyResolverPort` 按逻辑 key 解析 EOV 快照，`EffectiveOntologyBindingPort` 生成/升级/回滚绑定并启动回填既有图谱，旧对象写入统一按绑定 EOV 校验并写 `effective_ontology_version_id`；`EntityOperationService` 原子合并/拆分/条件撤销与幂等重放；`EntityRevisionStorePort` 与 `GraphEventPublisher`（框架幂等 Outbox）及图谱事件 schema；P0 授权上下文与查询 ACL/证据 ACL 下推。
- 图谱核心能力阶段 1（2026-12-27）：迁移 `v3.6_0005`（消歧治理列）、`v3.6_0006`（`fact_revisions`/`event_revisions` + GiST 排他/current 唯一）、`v3.6_0007`（条件 pgvector `graph_search_vectors`）；别名 API、可解释 1–6 层消歧候选与 `graph.resolve` 队列、合并/拆分/撤销路由与前端消歧中心、事实/事件修订/时间线/双时间查询/冲突中心与前端、`GraphSearchPort` 初版（授权上下文、ACL/live 下推、版本/哈希复核、`index_stale_fallback`）与 `graph.index` 队列/消费者、写路径 Outbox 补齐；阶段 1 `make check` 全过。
- 图谱核心能力阶段 2（2026-12-28）：迁移 `v3.6_0008`–`v3.6_0011`（本体管理/规则 DSL、抽取 run 快照与实际输出/块、候选治理/证据映射、发布记录扩展）；通用本体管理 `/v3/ontologies*`、声明式规则 DSL、图谱有效本体视图与升级预览/接受/回滚、抽取 run 快照/块进度/块级重试/参数、逐候选证据核验（Unicode Code Point 偏移）/候选编辑/发布映射、发布记录快照/恢复/差异/对象历史/硬删、审核角色与禁止自审配置；组织级本体管理（家族视图/类树）与图谱本体（本地 Tag/Edge 编辑）/抽取/审核/发布记录恢复前端闭环；阶段 2 `make check` 全过。阶段 3 起按蓝图继续图探索/检索/MCP 等能力。
- 产品关系与仓库形态（2026-12-28，ADR `docs/decisions/2026-12-28-insgraph-independent-repo-submodule.md`）：InsGraph 是独立 Git 仓库（`github.com/insmtx/InsGraph`），通过 git submodule 挂载在 `products/insgraph`，用于同一工作区组合开发；图谱领域能力（Entity/Relation/Fact/Event/Ontology/抽取/审核/图查询）归 InsGraph，CoreKG 只保留文档、IR、Passage、检索、来源证据与可选集成适配。CoreKG 内现有图谱实现（`semantic`/`extraction`/`curation`、`backend/insgraph`、图谱表与前端图谱页等）为待迁移存量；跨产品只经公开 API、事件与集成契约协作，不共享领域模型、数据库表或内部包。组合开发在 `products/insgraph` 内修改，先在 InsGraph 仓库提交推送，再在 corekg 更新 submodule 指针。
- 跨文档冲突先看 `docs/decisions/2026-12-04-v3-baseline.md`；那里登记了每类断言的唯一出处。

## 开工前

1. 读本文件、`docs/decisions/2026-12-04-v3-baseline.md`、`docs/V3_仓库目录划分.md`、`docs/V3_技术栈.md`。
2. 用 `docs/design/V3_0_模块索引.md` 定位要改的包，再读对应的 `docs/design/V3_*.md`。
3. 改对话 / 检索 / 事件前读对应 `docs/design/V3_*.md` 与 `docs/design/V3_1.6_事件.md`。
4. 改 Schema 先读 `docs/contributing/migration-spec.md`；改部署先读 `docs/design/V3_5.4_部署.md`。

## 目录

```text
corekg/
├── backend/            # 可部署服务与装配（等价 Singer 的 apps/）
│   ├── corekg/         # 知识库 API（HTTP + MCP 接口层）
│   ├── insgraph/       # 语义图谱 API（HTTP，待迁出存量）
│   ├── cli/            # 命令行：corekg/ insgraph/
│   └── workers/        # ts/（异步任务）+ pipeline/（Python 解析/切块）
├── products/
│   └── insgraph/       # InsGraph 独立仓库（git submodule，组合开发挂载）
├── frontend/web/       # V3 前端
├── packages/           # framework、modules、integrations、contracts、shared
├── database/           # migrations/（SQL）+ generated/（Kysely 类型）
├── tools/generators/   # 代码生成器
├── deployment/         # build/、env/、dev/
├── docs/               # design/、plans/、decisions/、contributing/、roadmap/、product/
├── tests/integration/  # 独立黑盒集成测试（自带 compose，不入 pnpm workspace）
├── package.json / pnpm-workspace.yaml / turbo.json
└── Makefile            # 只转发 pnpm 与子目录 Makefile
```

- 服务清单、目录职责、依赖矩阵、Singer 映射、命名空间以 `docs/V3_仓库目录划分.md` 为唯一出处。
- 包清单以 `docs/design/V3_0_模块索引.md` 为唯一出处。
- 新增服务或包：先改上述文档与对应 `AGENTS.md`，再建代码。

## 归属与结构

- 业务代码只进 `packages/modules/<context>/`，按 `domain / application / infrastructure / interfaces` 四层组织。
- `backend/<service>/` 只做组装：启动、模块注册、配置、bootstrap，不写领域逻辑、不写 SQL。
- 公共能力进 `packages/framework/` 或 `packages/integrations/`；契约进 `packages/contracts/`；仅跨模块基础类型进 `packages/shared/`。
- `frontend/` 只消费 `packages/contracts/` 与生成的客户端，不复制后端业务规则。
- 一个文件一个职责，一个领域对象一个权威定义，一个领域一个权威写入入口；不用 `utils/`、`helpers/`、`common/` 逃避归属。
- AI 可以负责实现代码，不能决定架构：不新增目录层级或依赖方向，不引入第二套基础设施；要改架构先改设计文档。

## 硬约束

- **依赖方向**：`interfaces → application → domain`；`infrastructure → domain / application ports`；禁止 `domain → infrastructure / interfaces`、`application → interfaces`。完整矩阵见 `docs/V3_仓库目录划分.md`。
- **模块边界**：公开边界是 `packages/modules/<context>/src/index.ts`，外部只能从包名导入，禁止深层导入。
- **事务**：边界由一次业务用例决定，在 application 层；Repository 不自开事务；跨 PG 与 ES 用 Outbox + 异步投影，不做分布式事务。
- **事件**：Domain Event 进程内消费，Integration Event 跨进程；集成事件必须带 Schema、版本、幂等键、追踪 ID 和重试策略。
- **主键与对外 ID**：规则只在 `docs/design/V3_0_模块索引.md` 维护；域服务签名不接受 `public_id`。
- **新表**：必须带 `org_id`、`namespace_id`（或可推导父外键），并建 `(namespace_id, status)` 索引；细则见 `V3_0_模块索引.md`。
- **权限**：任何返回知识的接口（含计数、聚合、联想词）都必须带权限过滤；过滤下推到 PostgreSQL、ES（`acl_read`）与图查询，禁止先取后滤。
- **基础设施单一实现**：数据库连接与事务、事件、日志、配置、权限上下文、模型网关先复用 `packages/framework/` 与 `packages/integrations/`；禁止单功能另起连接池、日志器、事件通道或旁路写库。
- **选型**：v1 的图、检索、消息、缓存先用 PG 实现，专用库作为下一阶段适配器；矩阵见 `docs/V3_技术栈.md`。
- **Schema**：V3 独立 database `corekg_v3` 与 `v3_schema_migrations`；脚本放 `database/migrations/`，只增不改；规则见 `docs/contributing/migration-spec.md`。
- **配置**：真实配置与密钥不入库，只提交 `*.example`；生成文件（OpenAPI、客户端、DB 类型）不手改。
- **测试**：测试连真实中间件时用环境变量守卫，缺环境时 skip；不要提交依赖本机数据的测试。

## 命令

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build

make check        # 同上
make docker-build # 构建 base 与服务镜像（自动选 podman / docker）
pnpm test:integration  # 独立集成测试（真实模型，需 tests/integration/.env）
```

- 根 `Makefile` 只做转发，不承载构建逻辑。
- 单服务与 CLI 的启动命令以各自的 `package.json` 与 README 为准。
- 迁移：服务启动自动执行（advisory lock + checksum）；没有独立 `migrate` 命令。

## 完成检查

- Singer §12.3 四项全过：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`，任一失败不算完成。
- 独立集成测试不入 CI：`pnpm test:integration` 手动执行，规范见 `docs/contributing/integration-tests.md`。
- 改了契约先更新 `packages/contracts/`，再重新生成客户端。
- 声称“完成”前跑过命令并贴出实际输出。

## Singer Framework 适用

本仓库整体按 `docs/V3_SingerFramework规范.md` 执行：§4 模块结构、§5 分层、§6 显式 DI、§9 文件归属、§10 模块通信、§11 数据 / 事务 / 权限、§12 架构防护。Singer 目录到本仓的映射只在 `docs/V3_仓库目录划分.md` 维护。

- 新增模块 / 接口 / 任务 / 消费者用 `tools/generators/`（待落地）或 `packages/modules/template`，不手抄骨架；第二个业务包前必须完成生成器。
- TypeScript 开 strict 全套；禁止用 `any` 或忽略类型错误作为常规手段。
- 依赖越界由 ESLint Boundaries / dependency-cruiser 拦截。

## 部署 / CI

- `.github/workflows/ci.yml` 已阻断 lint / typecheck / test / build；`mirror-to-yygu.yml` 只做镜像同步。
- 镜像与编排在 `deployment/`；拓扑、发布、回滚以 `docs/design/V3_5.4_部署.md` 为唯一出处。
- 使用独立 database `corekg_v3`；命名空间与资源前缀用 `ke_v3_`、`v3.`。

## 领域参考

- RAG / 对话流程与子方案：`docs/design/`（总索引 `docs/design/V3_0_模块索引.md`）。
- 前端交互 / 视觉 / 文案唯一出处：`docs/contributing/frontend-interaction-spec.md`；改 `frontend/web/` 前先读。
- 修改对话 / 搜索内部逻辑前，先读对应 `docs/design/` 设计与 `docs/decisions/2026-12-04-v3-baseline.md`。
