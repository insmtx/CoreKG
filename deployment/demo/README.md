# 离线演示环境

同一条命令起中间件、应用、假模型，并注册模型，无需外网模型或 API Key。

```bash
cp deployment/demo/.env.demo.example deployment/demo/.env
make demo
node --env-file=deployment/demo/.env deployment/demo/acceptance.mjs
```

- Web 入口 `http://127.0.0.1:8088`；管理员账号见 `.env`（默认 `admin@corekg.local` / `demo-password`）。
- `fake-model.mjs` 实现 OpenAI 兼容的 `POST /v1/embeddings`、`POST /v1/rerank`、`POST /v1/chat/completions`（含 SSE），向量固定 1024 维、同文本同向量。
- `seed-model.mjs` 通过管理 API 创建 provider 与 `embedding`/`qa`/`rerank` 三个主 profile；重复执行只补缺。
- 演示栈用本地存储与明文解析器：`txt`/`md` 可解析，扫描 PDF 需要 `MINERU_ENDPOINT`（见根 README 的 BLOCKED 清单）。

## 停止

```bash
podman-compose -f deployment/env/docker-compose.yml -f deployment/demo/docker-compose.demo.yml down
```

数据卷保留；`down -v` 会连数据库一起删。
