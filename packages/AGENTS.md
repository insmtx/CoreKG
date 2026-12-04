# packages/AGENTS.md

父级规则见 `../AGENTS.md`。本目录是 Singer workspace：公共依赖库与业务模块都在这里，按 `../docs/V3_SingerFramework规范.md` 管理。

## 归属

- `framework/`：DI、配置、日志、事务、事件、权限、HTTP 等统一机制，业务代码不得重复实现。
- `integrations/`：外部系统与基础设施适配，实现 `modules` 声明的 Port。v1 以 PG / S3 适配器为主，ES / NATS / Redis / 外部图库后置。
- `contracts/`：API、事件 Schema、MCP 契约；对外契约的唯一定义处。
- `modules/`：业务代码唯一归属地，按 Singer §4 的 `domain / application / infrastructure / interfaces` 结构。
- `shared/`：仅放明确的跨模块基础类型，不堆业务代码。

## 包内依赖

完整依赖矩阵见 `../docs/V3_仓库目录划分.md`。

- `shared` 最底层；`contracts` 只依赖 `shared`；`framework` 可依赖 `shared` 与 `contracts`（事件信封）。
- `modules` 依赖 `framework / contracts / shared`；模块之间只走公开 Port 或领域事件，不 import 内部文件。
- `integrations` 依赖 `framework` 与 `modules` 的 Port；`modules` 不反向依赖 `integrations`。
- 分层内：`interfaces → application → domain`，`infrastructure → domain / application ports`；禁止 `domain → infrastructure / interfaces`、`application → interfaces`。
- 不 import `backend/`、`frontend/` 或 `V2/`；不照搬 V2 的 Go 代码结构。
- 不在本目录自造第二套数据库、日志、配置、消息或权限实现。
- 模块的公开边界是 `src/index.ts`，外部只能从包名导入，禁止深层导入；包根不放 `index.ts`。

## 完成检查

按 Singer 规范 §12.3：

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

新增模块 / 接口 / 任务 / 消费者用 `tools/generators/`（待落地）或 `template/`，不手抄骨架。
