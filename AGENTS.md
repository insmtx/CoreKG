# AGENTS.md

CoreKG — 知识库 / RAG 对话服务。**V3 全面转为 TypeScript + Singer Framework；`V2/` 是旧 Go 实现，冻结只读。**

## 仓库现状（先读这一节）

- 新代码只进 `backend/`、`frontend/`、`packages/`，一律 TypeScript，按 `docs/V3_SingerFramework规范.md` 执行。
- `V2/` 是 2026-12-02 归档的旧 Go 实现，只读参考与回滚点，不加功能、不发版、不同步修复；V3 需要哪块行为就照它重写，不要复制后继续用 Go 维护。
- 根目录已是 pnpm workspace（`package.json`、`pnpm-workspace.yaml`、`turbo.json`），入口服务可构建运行；业务模块仍待填充。命令统一在根目录执行。
- 旧的 `vendor/` 与 `yg-go` 本地补丁只属于 V2，不再维护。需要对照旧行为时用 `cd V2 && go build -mod=mod ./apps/<app>/cmd`，仅此用途。
- Singer 规范里的 `apps/` 在本仓库对应 `backend/` 下的各服务；`packages/` 是公共依赖库与业务模块的唯一归属地。

## 开工前

1. 读本文件、`docs/V3_SingerFramework规范.md` 与 `docs/V3_技术栈.md`：目录、分层、依赖、事件、事务、权限、检查一律按规范。
2. 用 `docs/design/V3_0_模块索引.md` 定位要改的域，再读对应的 `docs/design/V3_*.md`。
3. 改对话 / 检索 / 事件前读 `docs/V2/V2_核心业务流程.md`，并对照 `V2/` 旧实现（只作行为参考，不改 V2）。
4. TS 执行层接口见 `docs/roadmap/核心接口.md`。
5. 根布局以本文件为准，并与 `docs/V3_仓库目录划分.md` 保持一致；冲突时以本文件为准。

## 目录

```text
corekg/
├── backend/            # 后端服务，只做组装（等价 Singer 的 apps/）
│   ├── corekg/         # 知识库 API（HTTP）
│   ├── insgraph/       # 语义图谱 API（HTTP）
│   ├── cli/            # 命令行应用：corekg/ insgraph/ keinit/
│   └── workers/        # Python 解析 / 切块 Worker（pipeline）
├── frontend/           # V3 前端
│   └── web/            # Web 服务
├── packages/           # 公共依赖库 + 业务模块（Singer workspace）
│   ├── framework/      # DI、配置、日志、事务、事件、权限、HTTP
│   ├── modules/        # 业务模块唯一归属地
│   ├── integrations/   # PostgreSQL、ES、NATS、Redis、对象存储、模型网关
│   ├── contracts/      # API、事件 Schema、MCP 契约
│   └── shared/         # 跨模块基础类型
├── deployment/         # 部署编排
│   ├── build/          # Dockerfile.base 与服务镜像
│   ├── env/            # 本地依赖栈（PG / Redis / NATS / MinIO，ES 可选）
│   └── dev/            # 本地覆盖配置（不入库）
├── docs/               # design/、plans/、roadmap/、V2/（旧系统文档）
├── V2/                 # 旧 Go 实现，冻结只读，待删除
├── package.json        # 根脚本：pnpm lint / typecheck / test / build
├── pnpm-workspace.yaml
└── Makefile            # 根入口，转发 pnpm / 子目录 Makefile
```

设计依据：`docs/design/V3_0_模块索引.md`、`docs/plans/2026-12-02-v3-refactor.md`、`docs/V3_仓库目录划分.md`、`docs/V3_技术栈.md`。根布局以本文件为准。

服务清单：`backend/corekg`、`backend/insgraph`、`backend/cli/corekg`、`backend/cli/insgraph`、`backend/cli/keinit`、`backend/workers/pipeline`（Python）、`frontend/web`。新增服务先改本目录树与对应 `AGENTS.md`，再建代码。

每个主要目录（`backend/`、`frontend/`、`packages/`、`deployment/`、`docs/`）有自己的 `AGENTS.md`，进入该目录先读它。

## 归属与结构

- 业务代码只进 `packages/modules/<domain>/`，按 Singer §4 的 `domain / application / infrastructure / interfaces` 固定结构；不新建平行目录。
- `backend/<service>/` 只做组装：启动、模块注册、配置、bootstrap，不写领域逻辑。
- 公共能力只进 `packages/framework/` 或 `packages/integrations/`；契约进 `packages/contracts/`；仅明确的跨模块基础类型进 `packages/shared/`。
- `frontend/` 只消费 `packages/contracts/` 与生成的客户端，不复制后端业务规则。
- 新文件遵守 Singer §9 的文件归属；一个文件一个职责，一个领域对象一个权威定义，一个领域一个权威写入入口；不用 `utils/`、`helpers/`、`common/` 逃避归属。
- 公共能力不在 `backend/`、`frontend/` 各复制一份；部署编排只进 `deployment/`。
- AI 可以负责实现代码，不能决定架构：不新增目录层级或依赖方向，不引入第二套基础设施；要改架构先改设计文档。

## 依赖关系

源码依赖（只允许箭头方向）：

| 依赖方 | 允许依赖 | 禁止 |
| --- | --- | --- |
| `packages/shared` | 无，只放基础类型 | 业务、框架、基础设施 |
| `packages/framework` | `shared` | `modules`、具体基础设施 |
| `packages/contracts` | `shared` | `modules`、`backend` |
| `packages/modules` | `framework`、`contracts`、`shared`；其他模块的公开 Port / 领域事件 | 其他模块内部文件、`integrations`、`backend` |
| `packages/integrations` | `framework`、`modules` 的 Port、`shared` | 业务决策 |
| `backend/corekg` | `modules`、`integrations`、`framework`、`contracts` | `backend/insgraph`、`frontend` |
| `backend/insgraph` | 同上，装配图谱相关模块 | `backend/corekg`、`frontend` |
| `backend/cli/corekg`、`backend/cli/insgraph` | `contracts` / 生成的 SDK | `backend/*` 内部实现 |
| `backend/cli/keinit` | `framework`、`integrations` | 业务模块内部 |
| `frontend/web` | `contracts` / 生成的客户端 | `backend/*`、`modules` |

- `corekg` 与 `insgraph` 共用 `packages/modules` 里的公共模块，但各有入口和部署，互不 import。
- 跨服务同步调用走 API，异步通知走 Integration Event（Outbox → NATS）；不读对方数据表。
- 运行时：`frontend/web` 与 CLI 走 HTTP；所有服务经 `packages/integrations` 访问 PG / ES / NATS / Redis / S3。

## 命令

根目录统一执行：

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build

make check        # 同上
make docker-build # 构建 base 与服务镜像（自动选 podman / docker）
```

- 根 `Makefile` 只做转发，不承载构建逻辑。
- 单服务与 CLI 的启动命令以各自的 `package.json` 与 README 为准。
- V2 旧行为对照：`cd V2 && go build -mod=mod ./apps/<app>/cmd`。

## 完成检查

- Singer §12.3 四项全过：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`，任一失败不算完成。
- 改了契约先更新 `packages/contracts/`，再重新生成客户端。
- SQL Migration 只新增、不改已发布；文件名与编号不得与 V2 的 `v1.x_` 重名（共用同一个 PG 与 `yg_init_exec_recourd`）。
- 声称"完成"前跑过命令并贴出实际输出。

## 硬约束

- **依赖方向**：`interfaces → application → domain`；`infrastructure → domain / application ports`；禁止 `domain → infrastructure / interfaces`、`application → interfaces`、跨模块引用内部文件。
- **模块边界**：`packages/modules/<domain>/index.ts` 是公开边界，外部只能从包名导入，禁止深层导入。
- **事务**：边界由一次业务用例决定，在 application 层；Repository 不自开事务；跨 PG 与 ES 用 Outbox + 异步投影，不做分布式事务。
- **事件**：Domain Event 进程内消费，Integration Event 跨进程；集成事件必须带 Schema、版本、幂等键、追踪 ID 和重试策略。
- **主键与对外 ID**：表主键用 `bigint` 自增，内部交互一律用它；对外只暴露 `public_id`（`varchar(12)`，base62），转换只在 `/v1` 接口层与 MCP/SDK 做。域服务签名不接受 `public_id`。
- **新表**必须带 `org_id`、`space_id`（或可推导父外键），并建 `(space_id, status)` 索引；对外表加 `uk_<table>_public_id`。
- **权限**：任何返回知识的接口（含计数、聚合、联想词）都必须带权限过滤；过滤下推到 PostgreSQL、ES（`acl_read`）与图查询，禁止先取后滤。
- **基础设施单一实现**：数据库连接与事务、事件、日志、配置、权限上下文、模型网关先复用 `packages/framework/` 与 `packages/integrations/`；禁止单功能另起连接池、日志器、事件通道或旁路写库。
- **配置**：真实配置与密钥不入库，只提交 `*.example`；生成文件（OpenAPI、客户端、DB 类型）不手改。
- **测试**：测试连真实中间件时用环境变量守卫，缺环境时 skip；不要提交依赖本机数据的测试。

## Singer Framework 适用

本仓库整体按 `docs/V3_SingerFramework规范.md` 执行：§4 模块结构、§5 分层、§6 显式 DI、§9 文件归属、§10 模块通信、§11 数据 / 事务 / 权限、§12 架构防护。规范里的 `apps/` 对应本仓库 `backend/` 下的服务；其余目录一一对应。

- 新增模块 / 接口 / 任务 / 消费者用生成器或模板，不手抄骨架。
- TypeScript 开 strict 全套；禁止用 `any` 或忽略类型错误作为常规手段。
- 依赖越界由 ESLint Boundaries / dependency-cruiser 拦截；细则未落地时以本文件与 `docs/design/` 为准。

## 部署 / CI

- `.github/workflows/` 目前只有仓库镜像（`mirror-to-yygu.yml`）；CI 落地后必须阻断 lint / typecheck / test / build 失败。
- 镜像与编排在 `deployment/`，随 `docs/plans/2026-12-02-v3-refactor.md` 的 5.4 部署工作项落地。
- 与 V2 共用同一个 PG / ES / NATS / MinIO；V3 命名空间用 `ke_v3_`、`v3.`，容器名、端口、卷不得与 V2 冲突。

## 领域参考

- RAG / 对话流程：`docs/V2/V2_核心业务流程.md`；MCP：`docs/V2/V2_MCP服务接入.md`；V3 子方案：`docs/design/`。
- 修改对话 / 搜索内部逻辑前，先读对应文档和 `V2/` 中的旧实现（仅作行为参考，不要直接改 V2）。
