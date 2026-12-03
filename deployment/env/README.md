# 本地依赖栈

只起中间件，业务进程用 pnpm 自己起。端口与 V2 错开，默认值仅本地开发使用。

```bash
cp deployment/env/env.example deployment/env/.env
docker compose -f deployment/env/docker-compose.yml --env-file deployment/env/.env up -d

# 需要 Elasticsearch 时
docker compose -f deployment/env/docker-compose.yml --env-file deployment/env/.env --profile enterprise up -d

docker compose -f deployment/env/docker-compose.yml down
```

## 端口

| 服务 | 宿主机 | 容器 |
| --- | --- | --- |
| PostgreSQL（pgvector） | 5433 | 5432 |
| Redis | 6380 | 6379 |
| NATS（JetStream） | 4223 / 8223 | 4222 / 8222 |
| MinIO | 9000 / 9001 | 9000 / 9001 |
| Elasticsearch（`enterprise` profile） | 9200 | 9200 |

`init.sql` 只负责建 `vector` 与 `pg_trgm` 扩展；表结构走迁移脚本。ES 默认不启动，缺失时检索走 PostgreSQL。
