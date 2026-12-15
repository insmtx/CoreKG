# corekg

知识库后端服务（HTTP）。只做组装：`src/main.ts` 启动、`src/modules.ts` 注册模块、`src/config/` 配置、`src/bootstrap/` 初始化依赖。

业务实现见 `../../packages/modules/`；本服务装配知识库主链路模块（tenancy、permission、source、document、processing、passage、retrieval、context、chat、model-gateway、gateway、evidence、pipeline 及 MCP / 旧接口适配），provider 适配器在本服务注入。完整说明与开发文档见 [docs/README.md](../../docs/README.md)。

```bash
pnpm --filter @corekg/corekg build
pnpm --filter @corekg/corekg start   # 默认 0.0.0.0:8080
```

## 配置

环境变量优先，也可 `CONFIG_FILE=config.yaml`（模板见 `config.example.yaml`）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` / `PORT` | `0.0.0.0` / `8080` | 监听地址 |
| `LOG_LEVEL` | `info` | Pino 日志级别 |
| `NODE_ENV` | `development` | 写入日志 |
| `DATABASE_URL` | 未设置 | 设置后连接 PG，并在启动时自动执行 `database/migrations` 缺失迁移（可用 `MIGRATIONS_DIR` 覆盖）；checksum 不一致或脚本失败则拒绝启动 |
| `MODULES` | 全部 | 逗号分隔的模块开关（`modules.enabled`） |
| `BOOTSTRAP_ORG_NAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` | 未设置 | 三者齐全时首次启动写库建组织与管理员；密码必须显式设置，无默认值 |
| `BOOTSTRAP_ADMIN_NAME` / `BOOTSTRAP_DOMAIN_NAME` / `BOOTSTRAP_JWT_SECRET` / `BOOTSTRAP_API_KEY` | 未设置 | 初始化可选覆盖项 |
| `SERVICE_IDENTITY_SECRET` | 未设置 | 服务间 `X-Knowledge-Identity` HMAC 密钥；未设置时 OBO 接口返回 501 |

真实 `config.yaml` 已被 `.gitignore` 忽略。
