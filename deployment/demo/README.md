# 离线演示环境

同一条命令起中间件、应用、假模型，并注册模型，无需外网模型或 API Key。

```bash
cp deployment/demo/.env.demo.example deployment/demo/.env
make demo
node --env-file=deployment/demo/.env deployment/demo/acceptance.mjs
```

- Web 入口 `http://127.0.0.1:8088`；管理员账号见 `.env`（默认 `admin@corekg.local` / `demo-password`）。
- 验收覆盖登录、空间、上传/解析/语段、检索、问答（含 SSE）、证据、MCP、图谱路由、向量/重排、旧接口信封、文档版本/删除、Excel、成员隔离、API Key、空间改名/归档。
- 非 `localhost` 部署跑验收时显式传 `ADMIN_DOMAIN`（如 `ADMIN_DOMAIN=kg.ckeyer.com`）；不传时登录按 `localhost` 查登录配置。
- `fake-model.mjs` 实现 OpenAI 兼容的 `POST /v1/embeddings`、`POST /v1/rerank`、`POST /v1/chat/completions`（含 SSE），向量固定 1024 维、同文本同向量。
- `seed-model.mjs` 通过管理 API 创建 provider 与 `embedding`/`qa`/`rerank` 三个主 profile；重复执行只补缺。
- 演示栈用本地存储与明文解析器：`txt`/`md` 可解析，扫描 PDF 需要 `MINERU_ENDPOINT`（外部条件阻塞项见 [docs/plans/2026-12-05-v3-m8-acceptance.md](../../docs/plans/2026-12-05-v3-m8-acceptance.md)）。
- `acceptance.mjs` 只做演示栈冒烟；真实模型、浏览器 UI 与效果阈值的完整集成测试见 `tests/integration/`（规范：`docs/contributing/integration-tests.md`）。

## 停止

```bash
podman-compose -f deployment/env/docker-compose.yml -f deployment/demo/docker-compose.demo.yml down
```

数据卷保留；`down -v` 会连数据库一起删。
