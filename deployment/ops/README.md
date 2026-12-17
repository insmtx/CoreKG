# 运维手册

拓扑、发布与回滚以 `../docs/design/V3_5.4_部署.md` 为准；这里是可执行步骤。

## 健康检查

```bash
curl -fsS http://127.0.0.1:8088/healthz          # Web 与 nginx
curl -fsS http://127.0.0.1:8088/v3/auth/me -H 'authorization: Bearer ...'
podman ps --filter name=corekg-v3
podman logs --tail 100 corekg-v3_corekg_1
```

corekg / insgraph / worker / pipeline 重启后自动跑迁移（advisory lock + checksum）；迁移失败会拒绝启动，日志里带 `migration`。

## 备份

```bash
deployment/ops/backup.sh --dir /var/backups/corekg
```

生成 `corekg_v3-<时间>.dump`（pg_dump -Fc）。容器名默认 `corekg-v3_postgres_1`，可用 `PG_CONTAINER` 覆盖。

## 恢复

```bash
deployment/ops/restore.sh --file /var/backups/corekg/corekg_v3-20261205020000.dump
# 或取目录里最新一份
deployment/ops/restore.sh --dir /var/backups/corekg
```

`pg_restore --clean --if-exists` 会覆盖同库对象；先在空库演练，恢复后跑一次 `make demo` 或验收脚本。

## 升级与回滚

1. `make docker-build && make docker-push` 推新版镜像（需先 `podman login registry.yygu.cn`）。
2. 记录当前 `VERSION`，再 `VERSION=v3.x.y make up`；迁移只增不改，旧版本不识别新表时仍可读旧表。
3. 回滚：`VERSION=<旧版本> make up`，随后按需恢复备份。

V2 与 V3 共用 PG 实例但数据库分离；不要把 V3 备份导入 `corekg`，也不要用 V2 镜像做 V3 回滚点。

## 常见故障

| 现象 | 处理 |
| --- | --- |
| 启动报迁移 checksum 不符 | 有人手改了已发布迁移；恢复原文件，新增迁移放新文件 |
| 检索报 `vector` 类型不存在 | PG 镜像缺 pgvector；换 `POSTGRES_IMAGE` 为带 vector 的镜像（迁移会跳过 `chunk_vectors`，检索降级为全文） |
| worker 不消费 | 检查 `JOB_QUEUES` 与 `INTERNAL_API_TOKEN`；pipeline 只领 `parse`，其余队列（含 `parse_document`）由 TS worker 领 |
| 扫描件一直 `parse_status=failed` | 未配置 `MINERU_ENDPOINT`；配置后重试该文档版本 |
| 旧接口 501 | `LEGACY_ENDPOINTS` 被设为 `none` 或未包含该方法 |
| 集成测试报 `schema "ag_catalog" does not exist` | PG 镜像 `shared_preload_libraries` 含 `age`，但 `TEST_DATABASE_URL` 指向的库没装扩展；对该库执行 `CREATE EXTENSION age` |
| 单独重建 corekg/insgraph 后 502 | nginx 启动时缓存了上游 IP；`podman restart corekg-v3_web_1` 重新解析，或 `make down && make up` |
