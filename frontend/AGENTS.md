# frontend/AGENTS.md

父级规则见 `../AGENTS.md`。

## 服务

- `web/`：CoreKG 前端 Web 服务，代码在 `web/src/`。

当前为目录占位，等消费层工作项，不要提前搭框架或引入依赖。

## 边界

- 只消费 API / MCP / SDK；接口契约来自 `packages/contracts` 或 OpenAPI 生成，不手写后端内部类型。
- 只依赖 `packages/contracts` 与生成的客户端，不 import `backend/*`、`packages/modules`、`packages/integrations`。
- 不复制后端业务规则；权限过滤由后端负责，前端只做展示与入口控制。
- 不 import `backend/` 或 `V2/` 的内部代码。

## 完成检查

脚手架落地后按该脚手架的命令执行；提交前至少跑 lint、typecheck、test（存在时）。
