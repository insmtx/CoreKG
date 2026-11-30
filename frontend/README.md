# CoreKG 前端开发指南

`frontend/corekg` 是 CoreKG 的 Web 主界面，覆盖知识库、文档、问答和知识图谱。

| 项目         | 目录              | 技术栈                  | 本地端口 | 用途                          |
| ------------ | ----------------- | ----------------------- | -------- | ----------------------------- |
| CoreKG Web   | `frontend/corekg` | React、TypeScript、Vite | `3001`   | CoreKG 主界面、知识库、问答   |

## 请求关系

```mermaid
flowchart LR
    Browser["浏览器"] --> Main["CoreKG Web :3001"]
    Main -->|"/v2、/v3"| API["CoreKG API :8080"]
    Main -->|"/corekg-bucket"| MinIO["MinIO :9002"]
```

前端通过 Vite 开发服务器代理访问后端。不要把 Compose 内部地址（例如 `corekg:8080`）配置到浏览器端；浏览器无法解析 Compose 服务名。

## 环境要求

- Node.js 22.x
- Corepack 或 PNPM
- Docker Desktop
- 已完成后端配置和数据库初始化

后端及中间件的完整说明见：

- [项目 README](../README.md)
- [本地开发指南](../docs/local-development.md)
- [Docker Compose](../docker-compose.yml)

## 1. 启动依赖和后端

如果后端也使用 Compose 运行：

```bash
docker compose build
docker compose up -d
```

如果后端在宿主机运行，只启动中间件，避免 Compose 中的 `corekg` 占用 `8080`：

```bash
docker compose up -d \
  postgres redis elasticsearch minio minio-init nats \
  metad0 storaged0 graphd nebula-activator
```

首次启动或模型结构发生变化时执行数据库迁移：

```bash
make local APP=corekg DEPLOY_MODE=on_premise
./bundles/corekg \
  -c ./apps/corekg/conf/test/config.yaml \
  --migrate-db
```

后续无需迁移时可以去掉 `--migrate-db`。启动前请确认 `apps/keinit/conf/test/core_setting.yaml` 已通过 `keinit` 写入数据库。

默认服务地址：

| 服务         | 地址                    |
| ------------ | ----------------------- |
| CoreKG API   | `http://localhost:8080` |
| MinIO API    | `http://localhost:9002` |
| MinIO 控制台 | `http://localhost:9003` |

## 2. 启动 CoreKG 主前端

首次安装依赖并创建本地配置：

```bash
cd frontend/corekg
cp .env.development.example .env.development
pnpm install
```

确认 `.env.development` 至少包含：

```dotenv
VITE_API_URL=http://localhost:8080
VITE_MINIO_URL=http://localhost:9002
```

启动主前端：

```bash
pnpm dev
```

浏览器访问 [http://localhost:3001](http://localhost:3001)。

## 构建与检查

```bash
cd frontend/corekg
pnpm build
pnpm lint
```
