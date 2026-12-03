# AGENTS.md

CoreKG — Go 模块化单体仓库，知识库 / RAG 对话服务。**V3 重构中：新代码只进 `backend/`，`V2/` 冻结只读。**

## 仓库现状（先读这一节）

- 两个**嵌套 Go module**，路径同为 `github.com/insmtx/corekg`，彼此不可见：`backend/` 是 V3 唯一活跃开发目录；`V2/` 是 2026-12-02 归档的冻结快照，只读参考与回滚点，不加功能、不发版、不同步修复。
- **根目录没有 `go.mod`**；Go 命令必须在 `backend/` 或 `V2/` 下执行。根 `README.md` 若仍描述 `apps/` / `pkgs/` 布局，那是 V2；V3 以本文件与 `docs/V3_仓库目录划分.md` 为准。
- `backend/` **禁止 import `V2/` 的包**；需要哪块代码就复制进 `backend/` 再改。
- V2 不含 `vendor/`，构建需 `go build -mod=mod`；4 处 `yg-go` 本地补丁也不在，行为可能与线上有差异。
- 本仓库当前是 **Go 项目，不是 TypeScript/pnpm 项目**：根目录没有 `package.json` / `pnpm-workspace.yaml`，不要执行 `pnpm`，也不要按 `apps/` + `packages/` 的 TS monorepo 建目录。`docs/V3_SingerFramework规范.md` 是公司 TypeScript 服务规范，只适用于后续引入的 TS 执行层（Retrieval Harness / Agent / MCP / SDK，见 `docs/roadmap/核心接口.md`）；知识域仍以 Go 为准。

## 目录

```text
backend/
├── cmds/<app>/        # 可部署入口，只做依赖装配（main.go + conf/ + script/）
├── core/              # M1 平台基础：account/ space/ authz/ evidence/ job/ event/ kellm/ audit/ idgen/
├── corekg/            # M2 内容域：kecore/ kesearch/ kechat/ keapi/ passage/ index/ retrieval/ context/
├── insgraph/          # M3 语义域：随图谱立项，之前禁止新增业务代码
├── workers/pipeline/  # Python 解析 / 切块 Worker
├── scripts/postgres/  # 迁移脚本，v3.0_ 起编号
└── Makefile
V2/                    # 冻结快照（apps/ pkgs/ clients/ scripts/ frontend/ ...）
frontend/              # V3 前端占位，等 4.x 消费层
docs/                  # design/（29 篇方案）、plans/（实施计划）、V2_*.md（旧系统文档）
```

设计依据：`docs/design/V3_0_模块索引.md`、`docs/plans/2026-12-02-v3-refactor.md`、`docs/V3_仓库目录划分.md`。

## 命令

```bash
cd backend
make local APP=corekg        # -> backend/bundles/corekg
PORT=8080 ./bundles/corekg   # GET /healthz -> ok
go build ./... && go test ./...
go test ./corekg/passage/... # 定向测试
```

V2 只在需要对照行为时构建：`cd V2 && go build -mod=mod ./apps/<app>/cmd`。

克隆后执行 `git config pull.rebase true`（仓库要求）。

## 硬约束

- **主键与对外 ID**：表主键统一 `bigint` 自增，内部交互（外键 / 事件 / 缓存 / 投影）一律用它；对外只暴露 `public_id`（`varchar(12)`，base62，由 `core/idgen` 生成），转换只在 `/v1` 接口层与 MCP/SDK 做。域服务签名不接受 `public_id`。
- **新表**必须带 `org_id`、`space_id`（或可推导父外键），并建 `(space_id, status)` 索引；对外表加 `uk_<table>_public_id`。
- **跨域**：`corekg` 与 `insgraph` 互不 import，跨域只走 API / Outbox 事件；两者都可依赖 `core`。同一领域只保留一个权威写入实现。
- **权限**：任何返回知识的接口（含计数、聚合、联想词）都必须带权限过滤；过滤下推到 PostgreSQL、ES（`acl_read`）与图查询，禁止先取后滤。
- **SQL 脚本**：只允许新增 `backend/scripts/postgres/v3.{minor}_{seq}__{action}.sql`，已发布的不可修改；**编号绝不能与 V2 的 `v1.x_` 重名**——两套树共用同一个 PG 和 `yg_init_exec_recourd` 执行记录表，重名会被当成“已执行”跳过、静默少建表。
- **根 `.gitignore` 会静默吃文件**：`cmd/` 与 `.cursor/` 是全局规则。`backend/` 内不要建 `cmd/`（入口用 `cmds/`）；从 V2 复制带 `cmd/`、`.cursor/`、`.env.example` 的目录时，先确认 `git check-ignore` 没有命中。
- **配置**：`conf/*/config.yaml`、`code_gen.yaml`、`core_setting.yaml` 不入库，只提交 `*.example`。
- **生成文件勿手改**：`backend/api/openapi/swagger.json`（`make generate-docs` 生成）等生成文件不要手动编辑。
- **测试非隔离**：V2 多数测试连真实中间件；V3 新代码用 `TEST_DSN` 守卫，缺环境时 skip 而不是挂起。本地 PostgreSQL 示例：`TEST_DSN="postgres://corekg:123456@127.0.0.1:5433/corekg_v3_test?sslmode=disable" go test ./...`。

## vendor 与 yg-go 补丁

V3 依赖同样 vendor 入库；不要随意执行 `go get` / `go mod tidy`，改依赖后执行 `go mod tidy && go mod vendor`。

`go mod vendor` 会覆盖下面 4 处本地补丁，重跑后必须重打。补丁前的原版可从 V2 归档前的 git 历史取（`git show c974e02ee^:vendor/...`）。

- `yg-go/storage/fileinfo.go` —— timestamptz / jsonb 扫描；
- `yg-go/pool/svrpool/pool.go` —— `RegistryServicePool` 返回 bool + nil 保护；
- `yg-go/settings/setting.go` —— `ON CONFLICT` 显式 `group/key` 冲突目标；
- `yg-go/dbtools/v2/helpers.go` —— `InsertOrUpdate` 增加冲突列参数。

## 代码风格

- V2 的 `.golangci.yml` 启用了极严格 linter 集，但 CI 不跑；V3 暂无 lint 配置。按周围代码风格写，不要指望遗留文件通过全量检查。
- `json` tag 用 snake_case，`yaml` 用 camelCase；导出符号要有 doc comment。
- 除非被要求，不加注释（`why` 类说明除外）；不改生成文件。

## 部署 / CI

- `.github/workflows/` 目前只有仓库镜像（`mirror-to-yygu.yml`），没有构建流水线。
- V3 入口在 `backend/cmds/`；镜像与编排随 `docs/plans/2026-12-02-v3-refactor.md` 的 5.4 部署工作项落地。V2 的 `docker-compose.yml` 与 `Makefile` 在 `V2/` 内自洽。
- 两套树共用同一个 PG / ES / NATS / MinIO；V3 的命名空间用 `ke_v3_`、`v3.`，不要和 V2 抢。

## 领域参考

- RAG / 对话流程：`docs/V2_核心业务流程.md`；MCP：`docs/V2_MCP服务接入.md`；V3 子模块方案：`docs/design/`。
- 修改对话 / 搜索内部逻辑前，先读对应文档和 `V2/` 中的现有实现（仅作行为参考，不要直接改 V2）。
