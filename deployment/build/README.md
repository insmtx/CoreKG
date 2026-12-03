# 镜像构建

只放 Dockerfile 与构建说明；应用源码不在这里。

| 文件 | 作用 |
| --- | --- |
| `Dockerfile.base` | Node 22 + pnpm 的运行时基础镜像 |
| `corekg.Dockerfile` | 知识库 API 镜像（待 workspace 落地后补） |
| `insgraph.Dockerfile` | 语义图谱 API 镜像（待 workspace 落地后补） |
| `web.Dockerfile` | 前端 Web 镜像（待前端落地后补） |

服务镜像统一多阶段构建：先装 workspace 依赖、构建对应包，再把产物拷进精简运行时镜像。构建命令由根 `Makefile` 转发，不在本目录写脚本。
