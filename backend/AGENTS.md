# backend/AGENTS.md

父级规则见 `../AGENTS.md`。本目录是 V3 后端服务入口，等价 Singer 规范的 `apps/`；**只组装，不写业务**。

## 服务

- `corekg/`：知识库后端 HTTP 服务 + MCP 接口层。
- `insgraph/`：语义图谱后端 HTTP 服务。
- `cli/`：命令行应用，已建 `corekg/`、`insgraph/` 占位；只做运维与调试，不执行迁移。
- `workers/ts/`：异步任务，Outbox 投递、索引、抽取编排、图投影；同一镜像按队列部署。尚未落地。
- `workers/pipeline/`：Python 解析 / 切块 Worker，独立计算服务，不迁 TS；只做解析与 IR 产出，不写业务库。尚未落地。

HTTP 服务结构：

```text
<service>/src/
├── main.ts          # 仅启动
├── modules.ts       # 仅装配模块
├── config/          # 应用配置
└── bootstrap/       # database、messaging、observability 初始化
```

CLI 结构：`cli/<name>/src/index.ts` 加命令定义，只做参数解析与输出，业务与契约来自 `packages/`。

新增服务先登记在这里和根 `AGENTS.md`，再建代码。

## 归属

- 只放启动与装配：入口、模块注册、配置、bootstrap。
- 业务规则进 `packages/modules/`；外部适配进 `packages/integrations/`；契约进 `packages/contracts/`。
- 不在这里建 `domain/`、`service/`、`repository/`，也不写 SQL。

## 依赖

- 只从包名或 `src/index.ts` 导入 `packages/modules`，不深层导入。
- `corekg` 与 `insgraph` 互不 import；共享模块通过 `packages` 复用，不共享入口。
- CLI 走 `contracts` / 生成的 SDK 通过 HTTP 调后端，不直连 `packages/integrations`。
- 模块绑定只在 `modules.ts` 声明；不 `new` Repository、数据库连接或其它基础设施对象，不用 Service Locator。
- 不在服务内另起连接池、日志器、事件通道。
- 迁移由服务启动自动执行（advisory lock + checksum）；没有独立 `migrate` 命令，服务启动不跳过迁移。

## 完成检查

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

各服务与 CLI 的构建、启动命令以自身 `package.json` 为准。
