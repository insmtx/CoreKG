# 镜像构建

只放 Dockerfile 与构建说明；应用源码不在这里。

| 文件 | 作用 |
| --- | --- |
| `Dockerfile.base` | Node 24 + pnpm 的构建基础镜像 |
| `corekg.Dockerfile` | 知识库 API |
| `insgraph.Dockerfile` | 语义图谱 API |
| `cli.Dockerfile` | CLI 合集（默认入口 `corekg`） |
| `web.Dockerfile` | 前端 Web，构建后由 nginx 托管 |
| `nginx.conf` | Web 容器的 nginx 配置 |

镜像：构建阶段 `registry.yygu.cn/base/node:24`；Node 运行时 `registry.yygu.cn/library/node:24-alpine`；Web 运行时 `registry.yygu.cn/library/nginx:1.25-alpine`。

```bash
make docker-base   # 构建 corekg-base:local
make docker-build  # 构建 registry.yygu.cn/corekg/{corekg,insgraph,cli,web}:v3.0.0
make docker-push   # 构建并推送上面四个镜像
```

推送前先 `podman login registry.yygu.cn`；版本用 `VERSION=v3.x.y` 覆盖。

`CONTAINER` 未指定时自动选 `podman` 或 `docker`；可用 `BASE_IMAGE`、`RUNTIME_IMAGE`、`IMAGE_PREFIX`、`VERSION` 覆盖。后端镜像分阶段构建：构建阶段装 workspace 依赖并编译，再用 `pnpm deploy --prod --legacy` 产出只含运行依赖的目录，运行时镜像只复制该目录。
