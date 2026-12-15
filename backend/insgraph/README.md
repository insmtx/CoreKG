# insgraph

语义图谱后端服务（HTTP）。只做组装：`src/main.ts` 启动、`src/modules.ts` 注册模块、`src/config/` 配置、`src/bootstrap/` 初始化依赖。

业务实现见 `../../packages/modules/`；本服务装配图谱相关模块（gateway、tenancy、permission、semantic、extraction、curation）。完整说明与开发文档见 [docs/README.md](../../docs/README.md)。

```bash
pnpm --filter @corekg/insgraph build
pnpm --filter @corekg/insgraph start   # 默认 0.0.0.0:8081（见 config.example.yaml）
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

真实 `config.yaml` 已被 `.gitignore` 忽略。
