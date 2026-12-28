# 本地编排

## 起全栈

```bash
cp deployment/env/env.example deployment/env/.env   # 填 BOOTSTRAP_* 与 MODEL_ENCRYPTION_KEY
make up                                             # 构建镜像并起 PG/MinIO/API/worker/pipeline/web
```

- 访问 `http://127.0.0.1:8088`；健康检查 `http://127.0.0.1:8088/healthz`。
- 只想起中间件：`podman-compose -f deployment/env/docker-compose.yml up -d postgres minio`（或 `docker compose` 同参数）。
- 演示环境（假模型、离线全链路）：见 `deployment/demo/README.md`，用 `make demo`。
- 迁移与引导管理员由 corekg 启动时自动执行；insgraph/worker/pipeline 不重复播种。

## 端口

| 服务 | 宿主机 | 容器 |
| --- | --- | --- |
| PostgreSQL（pgvector） | 5434 | 5432 |
| Redis | 6380 | 6379 |
| NATS（JetStream） | 4223 / 8223 | 4222 / 8222 |
| MinIO | 9000 / 9001 | 9000 / 9001 |
| Elasticsearch（`enterprise` profile） | 9200 | 9200 |
| Web | 8088 | 80 |
| corekg / insgraph / worker / pipeline | 不暴露 | 8080（前两者） |

`init.sql` 只建 `vector` 与 `pg_trgm` 扩展，表结构走迁移脚本。ES / Redis / NATS 默认不启动，缺失时检索、消息、缓存走 PostgreSQL。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` | `corekg_v3` / `corekg` / `123456` | 数据库 |
| `POSTGRES_PORT` | `5434` | 宿主端口 |
| `POSTGRES_IMAGE` | `pgvector/pgvector:pg16` | 必须带 pgvector + pg_trgm |
| `MINIO_IMAGE` | `minio/minio:latest` | 私有化时锁 digest |
| `WEB_PORT` | `8088` | 前端入口 |
| `STORAGE_DRIVER` | `local` | `local` 或 `s3`；`s3` 时才读 `S3_*` |
| `LOCAL_STORAGE_DIR` | `./data/storage` | 仅本地 pnpm 启动使用；compose 固定 `/data/storage` |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` | 空 | MinIO / S3 连接 |
| `UPLOAD_MAX_BYTES` | `1073741824` | 单次上传上限，超过返回 413 |
| `PUBLIC_BASE_URL` | 空 | 公开上传 URL 前缀；部署必填，本地留空用请求 host |
| `MODEL_ENCRYPTION_KEY` | 空 | 32 字节 base64；管理页写模型 Key 必填 |
| `MODEL_API_KEY` | 空 | `secret_ref` 指向的模型密钥变量 |
| `MODEL_PROVIDER_HOST_ALLOWLIST` | 空 | 逗号分隔 host；设置后 provider `base_url` 必须命中 |
| `SOURCE_<NAME>` | 空 | 只放部署环境的密钥变量（不入库）：数据库知识库 DSN（`postgres://` / `mysql://`）在界面填同名变量；联邦查询 `saas_api` 源的 `secret_ref`（capabilities 配 `endpoint`/`method`/`secret_ref`）也从同名变量取 Bearer token |
| `INTERNAL_API_TOKEN` | 空 | 内部接口与 pipeline 领取任务；空则不注册内部路由 |
| `COREKG_BASE_URL` / `INSGRAPH_BASE_URL` | 空 | MCP 工具代理地址 |
| `LEGACY_ENDPOINTS` | 空（全开） | `Search,ListFile,UploadFile,CreateChat`；`none` 全关 |
| `LEGACY_SUNSET` | `2027-06-30` | 旧接口 `Sunset` 头 |
| `PLUGIN_ALLOWED_HOSTS` | 空 | 插件回调 host 允许列表（逗号分隔）；私网地址须显式列出，空表示只允许公网 |
| `PLUGIN_CALLBACK_SECRET` | 空 | 插件回调 HMAC-SHA256 共享密钥；空时查询模块拒绝调用插件 |
| `PARSE_LEASE_MS` | `1800000` | 解析任务租约 |
| `JOB_QUEUES` | `parse_excel,parse_document,source_sync,index,extract,resolve,graph.index,maintenance,memory,search_projection` | TS worker 订阅；`parse` 由 Python pipeline 领取 |
| `JOB_CONCURRENCY` | `2` | worker 并发 |
| `MINERU_ENDPOINT` | 空 | MinerU 地址（`/file_parse`）；4.x 异步接口由 `MINERU_API_MODE=auto/async` 自动或显式启用 |
| `MINERU_API_MODE` | `auto` | `auto` / `sync` / `async`；`async` 走 `/tasks` 提交、轮询、取结果 |
| `MINERU_BACKEND` / `MINERU_LANG_LIST` | 空 / `ch` | MinerU 4.x 解析参数；`backend` 为空时用服务端默认 |
| `MULTIMODAL_BASE_URL` | 空 | 图片/视频/图表多模态描述网关（OpenAI 兼容 `/chat/completions`）；空则图片/视频解析报 `multimodal_unavailable` |
| `MULTIMODAL_MODEL` / `MULTIMODAL_OCR_MODEL` | `qwen3-vl-plus` / 空 | 视觉模型；可选 `OCR_MODEL` 先做逐字 OCR |
| `MULTIMODAL_API_KEY` | 空 | 缺省复用 `MODEL_API_KEY`；不会入库 |
| `ASR_ENDPOINT` / `ASR_MODEL` / `ASR_API_KEY` | 空 / `whisper-1` / 空 | OpenAI 兼容 `/audio/transcriptions`；ASR 服务未确认时留空，音频版本明确失败为 `asr_unavailable` |
| `LIBREOFFICE_BIN` / `SOFFICE_BIN` | 空 | LibreOffice/soffice 可执行文件；为空自动搜索 PATH 与常见安装路径（Windows: `C:\Program Files\LibreOffice\program\soffice.exe`）；用于 `.doc/.ppt/.xls` 转 OOXML |
| `LIBREOFFICE_TIMEOUT_MS` | `120000` | 单次 LibreOffice 转换超时 |
| `LIBREOFFICE_MAX_BYTES` | `134217728` | 老 Office 文件转换输入上限（默认 128 MiB） |
| `WORKER_METRICS_PORT` | `9465` | TS worker Prometheus 指标端口（避免与 backend 9464 冲突） |
| `SEARCH_STATEMENT_TIMEOUT_MS` | `5000` | 检索 SQL statement_timeout（毫秒），超时该路检索降级为部分结果 |
| `BOOTSTRAP_ORG_NAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` | 空 | 三项齐全且库空时初始化管理员 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 空 | 留空只生成 trace id |
| `METRICS_PORT` | `9464` | Prometheus 指标端口 |
