<div align="center">

<img src="./docs/images/logo.svg" width="96" height="96" alt="CoreKG" />

# CoreKG

开源企业知识基础设施 —— 把散落的文档沉淀为**可检索、可对话、可溯源、可被 Agent 直接调用**的知识资产。

[![License](./docs/images/badges/license.svg)](./LICENSE)
![Web](./docs/images/badges/web.svg)
![Protocol](./docs/images/badges/protocol-mcp.svg)
[![Website](./docs/images/badges/website.svg)](https://corekg.com/)

**目录** · [项目简介](#项目简介) · [核心能力](#核心能力) · [界面预览](#界面预览) · [快速开始](#快速开始) · [使用指南](#使用指南) · [开放接口](#开放接口) · [运维与备份](#运维与备份) · [文档](#文档) · [许可证](#许可证)

</div>

---

## 项目简介

CoreKG 是 [智慧矩阵（insmtx）](https://insmtx.com/)企业 AI 产品矩阵中的**企业知识引擎**，与同矩阵的 **Lework**（企业级 AI 队友 / 数字员工）协同：CoreKG 提供知识供给，Lework 负责任务执行与经验沉淀。

CoreKG 把**知识库（空间）**作为承载文档的容器，对文档完成解析、切分、向量化与索引，再提供基于知识库的检索、可溯源问答与知识图谱：

- 上传文档，系统异步完成解析 → 切分 → 索引；
- 对知识空间提问，得到带引用证据的 RAG 回答，并可做语义检索与上下文解析；
- 抽取实体、关系、事实与事件，经人工审核后发布为可查询的知识图谱；
- 通过 REST API、OpenAI 兼容接口、MCP Server 与 TypeScript SDK，把知识能力接入 AI Agent 和业务系统。

**核心概念**

| 概念 | 说明 |
|---|---|
| 组织 / 工作区 / 知识空间 | 多级隔离边界；权限与检索默认按空间隔离 |
| 文档 / 版本 | 知识空间内的文件及版本，支持目录、解析状态与索引状态 |
| 语段（Passage） | 文档解析切分后的基本检索单元，保留原文证据定位 |
| 证据（Evidence） | 指向原文语段/版本的引用依据，问答与图谱抽取均保留来源 |
| 知识图谱 | 以知识空间为容器，包含本体、实体、关系、事实、事件与审核发布流程 |

**技术形态**

- 后端与前端统一使用 **TypeScript + Singer Framework**（Fastify、Kysely、Zod、React）；
- 权威存储为 **PostgreSQL + pgvector**，对象存储使用外部 S3（本地以 MinIO 代替）；检索、图查询、消息与缓存 v1 均在 PostgreSQL 内完成；
- 文档解析由独立的 **Python Worker** 承担（PDF/扫描件依赖 MinerU）；
- 默认以 **Docker Compose** 单机交付，可一键启动或离线演示。

## 核心能力

| 能力 | 说明 |
|---|---|
| 知识空间与权限 | 组织 → 工作区 → 知识空间三级隔离；成员、部门、角色权限、空间 ACL 与 API Key |
| 文档接入与解析 | 上传、目录树、版本管理；支持 txt / Markdown / JSON / CSV / XLSX，PDF 需配置 MinerU |
| 检索与证据 | 关键词 + 向量 + 重排的混合检索，返回语段与可溯源的证据 |
| 可溯源问答 | 会话历史、反馈、收藏；流式 SSE 输出；上下文解析与引用快照 |
| 表格问答 | 导入 Excel/CSV 后直接对表格数据提问 |
| 知识图谱 | 图谱容器、本体标签与关系类型、实体/关系/事实/事件抽取、人工审核发布与图查询 |
| 开放接口 | `/v3` REST API、OpenAI 兼容 `chat/completions`、MCP Server（26 个工具）、TypeScript SDK |
| 管理后台 | 登录与安全配置、模型 Provider / Profile、成员与部门、API Key、审计与可观测 |

> 部分产品模块（如智能体编排、工作室等）仍在后续版本规划中，前端未开放区域会显示占位提示。

## 界面预览

**知识库**（空间与文档管理、上传解析、原文预览）：

<p align="center"><img src="./docs/images/ui-knowledge-base.png" width="800" alt="知识库" /></p>

**知识库问答**（RAG 问答、引用溯源）：

<p align="center"><img src="./docs/images/ui-qa-chat.png" width="800" alt="知识库问答" /></p>

**知识图谱**（实体关系可视化与查询）：

<p align="center"><img src="./docs/images/ui-knowledge-graph.png" width="800" alt="知识图谱" /></p>

## 快速开始

### 环境要求

- Git
- Docker 或 Podman（含 Compose）
- 运行演示脚本需要本机 Node.js ≥ 22
- 可选：MinerU 服务（解析扫描件/PDF）、外部 S3、外部模型服务

### 方式一：离线演示（推荐首次体验）

使用假模型、内置本地存储与已播种管理员，不需要外网模型或 API Key：

```bash
cp deployment/demo/.env.demo.example deployment/demo/.env
make demo
node --env-file=deployment/demo/.env deployment/demo/acceptance.mjs
```

- 启动完成后访问 **http://127.0.0.1:8088**
- 默认管理员见 `deployment/demo/.env`（默认 `admin@corekg.local` / `demo-password`）
- `acceptance.mjs` 会走通登录、空间、上传解析、检索、问答、证据、MCP、图谱路由等全链路
- 停止：`podman-compose -f deployment/env/docker-compose.yml -f deployment/demo/docker-compose.demo.yml down`（或 `docker compose` 同参数）

### 方式二：部署完整环境

```bash
cp deployment/env/env.example deployment/env/.env
# 编辑 .env：至少填写 BOOTSTRAP_*（管理员初始化）、MODEL_ENCRYPTION_KEY、INTERNAL_API_TOKEN、PUBLIC_BASE_URL
make up
curl http://127.0.0.1:8088/healthz   # 返回 ok
```

- 访问 **http://127.0.0.1:8088**，使用 `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` 登录；空库首次打开也可按页面引导完成初始化。
- 数据库迁移与管理员引导由 `corekg` 启动时自动执行，没有独立的 `migrate` 命令。
- 在「模型」页面配置 Provider 与 embedding / qa / rerank 等模型档案后即可上传文档并问答；模型 Key 通过环境变量注入，加密后入库。
- 端口与全部环境变量见 [deployment/env/README.md](deployment/env/README.md)；离线演示说明见 [deployment/demo/README.md](deployment/demo/README.md)。
- 扫描件解析需配置 `MINERU_ENDPOINT`；对象存储默认本地卷，生产建议设置 `STORAGE_DRIVER=s3` 与 `S3_*`。

## 使用指南

1. **登录与初始化**：使用引导管理员账号登录，在管理页面完善组织、成员与登录方式。
2. **配置模型**：在「模型」页面添加模型 Provider，并至少配置 embedding、qa（及可选 rerank）模型档案。
3. **创建知识空间**：新建空间，按需配置成员与访问权限。
4. **上传文档**：进入知识空间上传文档或创建目录；系统异步解析、切分并建立索引，可在文档详情查看解析与索引状态。
5. **检索与问答**：在空间内搜索或发起对话，回答会附带引用证据；支持 Excel/CSV 表格问答。
6. **构建知识图谱**：创建图谱后从文档抽取实体、关系、事实与事件候选，在审核队列中确认后发布，再通过图谱页面或图查询接口使用。
7. **接入外部应用**：在个人设置中创建 API Key，通过 `/v3` API、OpenAI 兼容接口或 MCP 接入 Agent 与业务系统。

## 开放接口

| 入口 | 地址 / 说明 |
|---|---|
| Web 入口 | `http://<host>:8088`（由 Web 容器 nginx 统一转发 `/v3/*`） |
| 知识库 REST API | `http://<host>:8088/v3/*`，使用 `Authorization: Bearer <jwt 或 api_key>` |
| OpenAI 兼容接口 | `POST /v3/chat/completions`（支持 `stream: true`）与 `POST /v3/embeddings` |
| MCP Server | StreamableHTTP，`POST /v3/mcp`（兼容旧路径 `/v3/keapi/mcp`），Bearer API Key 鉴权，内置 26 个 Tool |
| TypeScript SDK | `packages/contracts/sdk`，导出 `CoreKgClient` 与 MCP 工具定义 |

图谱相关路由（`/v3/graphs`、`/v3/entities`、`/v3/relations`、`/v3/facts`、`/v3/events`、`/v3/extractions`、`/v3/reviews`、`/v3/publish` 等）由同一 Web 入口转发到 `insgraph` 服务；接口设计见 [docs/design/V3_4.1_知识API.md](docs/design/V3_4.1_知识API.md) 与 [docs/design/V3_4.2_MCP与SDK.md](docs/design/V3_4.2_MCP与SDK.md)。

## 运维与备份

- 健康检查：`curl -fsS http://127.0.0.1:8088/healthz`
- 备份：`deployment/ops/backup.sh --dir /var/backups/corekg`
- 恢复：`deployment/ops/restore.sh --file <dump 文件>` 或 `--dir <目录>`
- 升级 / 回滚：使用版本化镜像并通过 `VERSION=<版本> make up` 切换；迁移只增不改
- 完整操作步骤、常见故障与部署拓扑见 [deployment/ops/README.md](deployment/ops/README.md) 与 [docs/design/V3_5.4_部署.md](docs/design/V3_5.4_部署.md)

## 文档

- **使用与运维**：部署、环境变量、离线演示、备份恢复均从 [deployment/](deployment/) 下各 README 进入。
- **开发者文档（二级文档）**：架构、模块设计、贡献规范、实施计划、决策记录与历史参考统一收在 [docs/README.md](docs/README.md)。

## 许可证

CoreKG 依据 **[CoreKG Open Source License](./LICENSE)** 授权：以 Apache License 2.0 为基础，附加若干商业使用条件（英文文本具有法律效力）。涉及多租户 SaaS、知识图谱等特定商业化情形时，需联系维护者取得商业许可，详见 LICENSE 文件。
