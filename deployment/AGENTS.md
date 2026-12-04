# deployment/AGENTS.md

父级规则见 `../AGENTS.md`。本目录只放部署编排，不放业务代码或应用源码。

## 结构

```text
deployment/
├── build/   # 服务镜像 Dockerfile
├── env/     # 本地依赖栈：docker-compose.yml、init.sql、env.example
└── dev/     # 本地覆盖配置（不入库）
```

## 归属

- 镜像 Dockerfile 在 `build/`；应用源码不在这里。
- Compose、Helm、K8s 清单、Nginx、初始化 / 备份 / 升级脚本都在这里。
- 当前产物：`corekg`、`insgraph`、`workers/ts`、`workers/pipeline`、`web`（CLI 不发布镜像）。迁移由 CI/CD 调一次性 `migrate`，没有独立 `keinit` 产物。
- 部署改动先读 `../docs/design/V3_5.4_部署.md`；拓扑与发布以它为准。
- 默认值写 `env/env.example`；真实值写 `env/.env`（已忽略，不入库）。

## 隔离

- 只引用镜像与构建产物，不 import 任何源码；服务间依赖由编排、网络策略和事件通道表达。
- 与 V2 共用 PG 实例但使用独立 database `corekg_v3`；V3 用 `ke_v3_`、`v3.` 前缀，容器名、端口、卷不得与 V2 冲突。
- 本地端口固定：PG 5433、Redis 6380、NATS 4223 / 8223、MinIO 9000 / 9001、ES 9200。
- v1 只需要 PG + MinIO；Redis / NATS / ES 作为可选 profile，不阻塞启动。
- PG 镜像必须带 AGE + pgvector；`deployment/build` 负责打包。
- 同一台机器不要同时启动 V2 与 V3 两套编排。

## 完成检查

- 本地构建：`make check`，镜像：`make docker-build`（自动选 podman / docker）。
- Compose：`docker compose -f deployment/env/docker-compose.yml config >/dev/null`。
- 有 Helm：`helm lint` 与渲染校验；有 K8s 清单则跑 kubeconform。
- 不手工修改已发布的 SQL 迁移脚本；迁移规则见 `../docs/contributing/migration-spec.md`。
