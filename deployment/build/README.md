# 镜像构建

只放 Dockerfile 与构建说明；应用源码不在这里。

| 文件 | 作用 |
| --- | --- |
| `corekg.Dockerfile` | 知识库 API |
| `insgraph.Dockerfile` | 语义图谱 API |
| `worker.Dockerfile` | TS 异步 worker（队列由 `JOB_QUEUES` 选择） |
| `web.Dockerfile` | 前端 Web，构建后由 nginx 托管 |
| `nginx.conf` | Web 容器的 nginx 配置，负责 `/v3/*` 分流 |
| `backend/workers/pipeline/Dockerfile` | Python 解析/切块 worker |

镜像：构建阶段 `registry.yygu.cn/base/node:24`（用其自带 corepack 激活根 `package.json` 里的 pnpm 版本）；Node 运行时 `registry.yygu.cn/library/node:24-alpine`；Web 运行时 `registry.yygu.cn/library/nginx:1.25-alpine`。

```bash
make docker-build  # 构建 registry.yygu.cn/corekg/{corekg,insgraph,worker,pipeline,web}:<git 版本>
make docker-push   # 构建并推送上面五个镜像
```

推送前先 `podman login registry.yygu.cn`；版本默认取 `git describe --tags --always --dirty`（当前提交无 tag 时是提交号，有未提交改动带 `-dirty`），可用 `VERSION=v3.x.y` 覆盖。

`CONTAINER` 未指定时自动选 `podman` 或 `docker`；可用 `RUNTIME_IMAGE`、`IMAGE_PREFIX`、`VERSION` 覆盖。后端镜像分阶段构建：构建阶段装 workspace 依赖并编译，再用 `pnpm deploy --prod --legacy` 产出只含运行依赖的目录，运行时镜像只复制该目录与数据库迁移。

`nginx.conf` 把 `/v3/entities`、`/v3/events`、`/v3/extractions`、`/v3/facts`、`/v3/graphs`、`/v3/recognitions`、`/v3/relations`、`/v3/resolutions/`、`/v3/reviews`、`/v3/publish/` 转到 `insgraph`，其余 `/v3/` 转到 `corekg`；两边都关闭缓冲以支持 SSE。
