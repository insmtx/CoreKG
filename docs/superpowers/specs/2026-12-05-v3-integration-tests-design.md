# V3 独立集成测试项目设计（tests/integration）

- 日期：2026-12-05
- 状态：已批准并实施（真实模型 + 四类测试 + 浏览器 UI + judge）
- 决策来源：2026-12-05 对话；现行基线见 `docs/decisions/2026-12-04-v3-baseline.md`
- 落点：仓库根 `tests/integration/`；规范细节最终进 `docs/contributing/integration-tests.md`

## 1. 意图

现有测试分两类：包内单测，以及各包 `tests/integration/` 的模块级集成测试。它们依赖 `TEST_DATABASE_URL`，缺环境就 skip；跨模块链路只有 `deployment/demo/acceptance.mjs` 一份脚本，且绑在 demo 栈上。

新增一个**独立的跨模块集成测试项目**：测试执行时自己创建整套被测系统，用**真实模型与真实外部依赖**（MinerU 等）完成初始化和业务验证，结束后销毁。它回答四个问题：

1. 系统能不能起来、核心路径通不通（冒烟）。
2. 边界、异常、权限、格式这些边角会不会坏（功能边角）。
3. 检索、问答、抽取的效果达不达标（效果）。
4. 真实用户从登录到图谱的完整交互能不能走通（完整交互，含浏览器 UI）。

## 2. 目标

1. 一条命令完成：校验配置 → 构建镜像 → 起隔离环境 → 初始化 → 按四类套件测试 → 清理。
2. 黑盒：只通过公开 HTTP/MCP 与浏览器界面接触系统；不 import `packages/*`、`backend/*`、`frontend/*` 的源码，不读它们的 `tests/support`、fixtures 或配置，不直连 PostgreSQL / S3。
3. 真实依赖：模型、Embedding、Rerank、抽取、MinerU 全部由 `.env` 提供参数，不使用假模型。
4. 覆盖四类测试：冒烟、功能边角、效果、完整交互；完整交互同时跑 API/MCP 与浏览器 UI；效果测试输出可比较的指标。
5. 效果判定：客观指标卡阈值，另附 judge 评分作参考，不单独卡门槛。
6. 失败可诊断：保留 compose 日志、逐请求 label、trace、失败截图；`--keep` 保留现场。

## 3. 非目标 / 反目标

非目标：

- 不替代单测和模块级集成测试，不统计代码覆盖率。
- 除 CI 冒烟复用 `deployment/demo/fake-model.mjs` 外，不内置假模型；没有真实模型配置跑不了完整套件。
- 不测跨组织（需要第二个组织；由模块级测试覆盖），只测跨空间、成员、API Key 的越权。
- 不测真实外部 provider（SMTP、微信、GitHub、阿里云短信）。
- 不做全站 UI 回归与视觉比对；UI 只覆盖主流程可走通。
- CI（`.github/workflows/ci.yml` 的 `integration-smoke`）只自动跑冒烟套件，使用 compose 内的离线 fake-model，不接真实模型与密钥；其余套件不进 CI。
- 不做性能/压测（已有 `deployment/demo/bench.mjs`）。

反目标：

- 不依赖 `deployment/demo/` 的 compose、seed 或 acceptance 脚本；CI 冒烟只复用其 `fake-model.mjs` 作为离线模型服务。
- 不直接写库造数据、不读库断言。
- 不把环境常驻；每次运行新项目名、新卷。
- 不为了“独立”复制业务代码或第二套基础设施实现。
- 不允许测试代码 import 被测系统源码；端点与字段一律按 HTTP 契约写死。
- 不复用前端源码里的测试工具、组件或选择器；UI 只按页面可见文本与无障碍角色定位。

## 4. 方案对比

| 方案 | 做法 | 代价 | 结论 |
| --- | --- | --- | --- |
| A. 自带 compose + 黑盒 HTTP/UI + 真实模型 | `tests/integration/` 拥有 compose、seed、fixtures、runner、测试；模型/MinerU 由 `.env` 注入；浏览器只当客户端 | 依赖外部模型与网络；镜像构建慢；效果测试有成本；UI 选择器需维护 | **采用** |
| B. 复用 demo 栈 | 只写测试和调度脚本，调用现有 `make demo` | 依赖 `deployment/demo`，不算独立项目，demo 配置一变测试就漂 | 否 |
| C. 假模型离线栈 | 自带假模型，零外部依赖 | 用户明确要求真实模型；效果测试无意义 | 否 |

A 的唯一构建期耦合是仓库根 Dockerfile 与构建上下文；运行时不读其它目录，模型/MinerU 只走网络。

## 5. 目录结构

```text
tests/integration/
├── README.md
├── package.json                # private；唯一依赖 playwright；独立 lockfile
├── .env.example                # 模型、MinerU、阈值、judge、UI 模板；真实 .env 不入库
├── compose.yaml
├── run.mjs                     # 生命周期：校验 → up → health → seed → 套件 → down
├── seed.mjs                    # 登录 + 真实 provider/profile + 连通性探测
├── fixtures/
│   ├── corpus/                 # 效果测试语料（5 篇左右，md/txt）
│   ├── expectations.json       # 检索/问答/抽取的期望与指标口径
│   ├── notes.txt
│   ├── products.csv
│   ├── products.xlsx
│   ├── sample.pdf              # 仅 MinerU 配置时使用
│   └── unsupported.bin
├── tests/
│   ├── support/
│   │   ├── client.mjs          # fetch：JSON、multipart、SSE、poll、trace
│   │   ├── context.mjs         # 登录、建 workspace/space、唯一命名
│   │   ├── browser.mjs         # Playwright 启动、注入登录态、截图、失败留痕
│   │   └── metrics.mjs         # 指标计算、阈值断言、judge 调用、报告写盘
│   ├── smoke.test.mjs          # 冒烟：起来、登录、上传、解析、检索、问答
│   ├── edge.test.mjs           # 功能边角：格式、边界、权限、异常、限流
│   ├── effect.test.mjs         # 效果：检索 recall/MRR、问答事实与引用、抽取质量、judge 参考分
│   ├── interaction.test.mjs    # 完整交互：多步用户旅程、多轮、MCP、图谱
│   └── ui.test.mjs             # 浏览器 UI：跳转、模型页数据、真实探活、集成配置
└── .artifacts/                 # 失败日志、截图与效果报告；gitignore
```

- 不进 `pnpm-workspace.yaml`，不参与根 `pnpm install`；在 `tests/integration/` 内单独 `pnpm install` 并生成自己的 `pnpm-lock.yaml`。
- 唯一运行时依赖是 `playwright`（浏览器自动化）；其余用 Node 22 内置能力：`node:test`、`fetch`、`FormData`、`child_process`、`net`。
- 不引入第二个测试框架：UI 用例同样跑在 `node:test` 里，Playwright 只当库用。
- 浏览器用 `npx playwright install chromium` 安装；`run.mjs` 启动前检查，可复用系统缓存。
- `package.json` 声明 `name`、`private`、`type: module`、`dependencies.playwright` 与脚本。

## 6. 生命周期

`node tests/integration/run.mjs` 或根脚本 `pnpm test:integration`：

1. 预检：Node >= 22、容器运行时、`compose version`、`.env` 存在、Playwright 与 Chromium 可用（`UI_ENABLED=true` 时）。
2. 校验必填配置：真实模型地址与 Key、四个场景的模型名、Embedding 维度必须 1024；MinerU 可选。缺项直接列出并退出，不启动 compose。
3. 生成运行标识与密钥：`T_RUN_ID`、项目名 `corekg-v3-it-<runId>`、随机管理员密码、JWT secret、internal token、32 字节 base64 模型主密钥。
4. 选空闲端口：`net.createServer().listen(0)` 取端口，作为唯一发布端口 `T_WEB_PORT`。
5. `compose -p <project> up -d --build --wait`。
6. 轮询 `/healthz`，超时失败。
7. 运行 `seed.mjs`：创建真实 provider 与 profile，逐个探测；失败即停并打印错误。
8. 先跑 `smoke.test.mjs`；失败则默认停止后续套件（省钱），`--all` 可强制全跑。
9. 再跑 `edge.test.mjs`、`effect.test.mjs`、`interaction.test.mjs`、`ui.test.mjs`；`EFFECT_ENABLED=false` 跳过效果套件，`UI_ENABLED=false` 跳过浏览器套件。
10. 失败时把 `compose ps`、`compose logs --no-color`、测试输出、效果报告写入 `.artifacts/<runId>/`。
11. `finally` 中 `compose -p <project> down -v --remove-orphans`；`--keep` 跳过并打印访问地址。
12. 捕获 `SIGINT` / `SIGTERM`，执行同样的清理。

环境变量分层：`T_*` 给 compose；测试进程只读 `BASE_URL`、`ADMIN_*`、`MINERU_ENDPOINT`、`EFFECT_*`、`JUDGE_*`、`UI_*`。

## 7. 环境定义

`compose.yaml` 只定义测试需要的服务，全部容器内网互通，只有 `web` 发布端口。**没有假模型服务**。

| 服务 | 构建/镜像 | 作用 | 要点 |
| --- | --- | --- | --- |
| `postgres` | `pgvector/pgvector:pg16` | 唯一权威存储 | healthcheck；测试库名带 runId；不发布端口 |
| `corekg` | `deployment/build/corekg.Dockerfile`，context `../..` | 知识库 API | 启动自动迁移与 env 引导管理员；local 存储卷 |
| `insgraph` | `deployment/build/insgraph.Dockerfile` | 图谱 API | 同一数据库；不重复播种 |
| `worker` | `deployment/build/worker.Dockerfile` | index / extract / parse_excel / source_sync | 与 corekg 共享存储卷 |
| `pipeline` | `backend/workers/pipeline/Dockerfile` | txt/md/pdf 解析与 MinerU 调用 | 内部 token 调 corekg；MinerU 地址来自 `.env` |
| `web` | `deployment/build/web.Dockerfile` | 公共入口 | 真实 nginx 路由；测试只打这个端口，覆盖路由与 SSE 不缓冲 |

关键环境变量：

- `DATABASE_URL` 指向 `postgres` 的测试库。
- `STORAGE_DRIVER=local`、`LOCAL_STORAGE_DIR=/data/storage`；`corekg` 与 `worker` 共享 `app_storage` 卷。
- `MODEL_ENCRYPTION_KEY`、`INTERNAL_API_TOKEN` 由 `run.mjs` 生成。
- `MODEL_PROVIDER_HOST_ALLOWLIST` 由 `run.mjs` 从模型 base URL 自动推导；设置后 provider 只能命中这些 host。
- `COREKG_BASE_URL=http://corekg:8080`、`INSGRAPH_BASE_URL=http://insgraph:8080`：MCP 工具代理必须用容器地址。
- `GATEWAY_RATE_LIMIT=3`、`GATEWAY_RATE_WINDOW_SECONDS=60`：限流用例只作用于 API Key。
- `BOOTSTRAP_ORG_NAME`、`BOOTSTRAP_ADMIN_EMAIL`、`BOOTSTRAP_ADMIN_PASSWORD`、`BOOTSTRAP_DOMAIN_NAME=localhost`、`BOOTSTRAP_JWT_SECRET`。
- `UPLOAD_MAX_BYTES=1048576`：让 413 用例可执行；fixtures 都小于 32 KB。
- `JOB_QUEUES=parse_excel,source_sync,index,extract`。
- `LEGACY_ENDPOINTS` 全开，`LEGACY_SUNSET` 固定值。
- `MINERU_ENDPOINT`、`MINERU_PARSER_VERSION`：来自 `.env`，透传给 pipeline。

外部依赖网络：

- 模型与 MinerU 可以在宿主、内网或公网。compose 为 corekg/worker/insgraph/pipeline 加 `host.containers.internal` / `host.docker.internal` 映射，`.env` 可用这两个名字指宿主服务。
- 如果外部服务要求 IP 白名单，文档给出 compose 网段说明。
- 连接失败必须报出 host、超时与 provider 名称，不能只说 500。

## 8. 初始化与播种（真实模型）

`.env.example` 至少包含：

```dotenv
# 真实模型（OpenAI 兼容：/chat/completions、/embeddings、/rerank）
MODEL_BASE_URL=https://model.example.com/v1
MODEL_API_KEY=
MODEL_QA_MODEL=
MODEL_EMBEDDING_MODEL=
MODEL_EMBEDDING_DIMENSIONS=1024   # 当前 Schema 固定 1024，不能改
MODEL_RERANK_MODEL=
MODEL_EXTRACTION_MODEL=

# 可选：按场景覆盖地址/Key（不同服务时用）
MODEL_QA_BASE_URL=
MODEL_QA_API_KEY=
MODEL_EMBEDDING_BASE_URL=
MODEL_EMBEDDING_API_KEY=
MODEL_RERANK_BASE_URL=
MODEL_RERANK_API_KEY=
MODEL_EXTRACTION_BASE_URL=
MODEL_EXTRACTION_API_KEY=

# MinerU（可选；没有则 PDF 用例 skip）
MINERU_ENDPOINT=
MINERU_PARSER_VERSION=mineru

# 效果阈值
EFFECT_ENABLED=true
EFFECT_RETRIEVAL_RECALL_MIN=0.75
EFFECT_RETRIEVAL_MRR_MIN=0.60
EFFECT_QA_FACT_MIN=0.80
EFFECT_QA_CITATION_MIN=0.80
EFFECT_EXTRACTION_RECALL_MIN=0.60
EFFECT_EXTRACTION_RELATION_RECALL_MIN=0.50

# judge：效果参考分，不单独卡门槛；留空则复用 QA 场景
JUDGE_ENABLED=true
JUDGE_BASE_URL=
JUDGE_API_KEY=
JUDGE_MODEL=

# 浏览器 UI
UI_ENABLED=true
UI_HEADLESS=true
```

`seed.mjs` 只走管理 API，幂等：

1. 管理员登录，断言 `login_status=success`。
2. 按 base URL + Key 去重创建 provider；同场景有覆盖地址时创建独立 provider。
3. 创建四个主 profile：`embedding`（维度取自 `MODEL_EMBEDDING_DIMENSIONS`，必须 1024）、`qa`、`rerank`、`extraction`。
4. 对每个 profile 调 `/v3/models/profiles/:id/test`；任一失败即停止，并打印场景、模型、host、错误。
5. 调一次 `/v3/embeddings`，断言向量长度 1024；不匹配时提示“Schema 固定 1024”。
6. 不直接写库。

硬约束：`chunk_vectors.embedding` 与 `EMBED_DIMENSIONS` 固定 1024（`database/migrations/v3.0_0009__create_passages.sql`、`packages/modules/passage/src/domain/passage.ts`）。真实 Embedding 模型必须是 1024 维；否则项目直接失败，不静默降级。

## 9. 测试组织与执行模型

- `node:test`；套件内文件顺序执行，套件间串行。
- 每个文件自包含：`before` 登录并创建带唯一后缀的 workspace/space；不跨文件传状态。
- 共享 `client.mjs`：鉴权头、JSON、multipart、SSE、统一错误（method + path + status + body 摘要）、`x-trace-id` 透传。
- 等待一律轮询接口，不 sleep 固定时长；解析/索引/抽取/同步各自超时（默认 180s，SSE 90s，效果用例按模型延迟放宽）。
- 不做测试级重试；轮询内部可容忍临时状态。效果测试用阈值与指标报告，不用“重试到过”。
- 断言对外只出现 `public_id`（字符串），不出现自增数字 id。
- 每个套件至少断言一次响应带非空 `x-trace-id`。

## 10. 四类测试

### 10.1 冒烟（`smoke.test.mjs`）

目标：5 分钟内证明“这套部署能用”，失败就停。

- `/healthz` 返回 `ok`。
- 管理员登录成功。
- 创建 workspace 与 space。
- 上传 `smoke.md`，轮询到 `parsed` 与 `indexed`。
- 文档详情有 passages，内容含 fixture 标记。
- 检索命中该文档。
- 一次非流式问答返回非空答案，且带该文档引用。

### 10.2 功能边角（`edge.test.mjs`）

- 格式：`txt`、`md`、`xlsx`、`csv`；PDF 仅在 `MINERU_ENDPOINT` 非空时执行，否则 `skip` 并记录。
- 不支持类型：`unsupported.bin` → 解析失败，不允许 500。
- 空文件、超限文件：400 / 413，错误码可读。
- 重复上传同一文件：不升版；显式升版：版本列表增加。
- 软删后检索不到；`purge` 需要 `force + reason`，之后详情 404。
- 未认证 / 坏 token → 401；跨空间读写 → 403/404。
- 不存在的文档/图/任务 → 404。
- API Key：无 scope 的越权请求被拒。
- 模型配置负向：非 http(s)、云元数据地址、allowlist 外 host → 400（不发起真实模型调用）。
- 维度负向：`/v3/embeddings` 传 `dimensions=768` → 400，不落库。
- 网关限流：用 API Key 连打 4 次，第 4 次 429 + `Retry-After`。
- 空查询、超长查询、非法 ID → 4xx，错误码符合契约。

### 10.3 效果（`effect.test.mjs`）

用真实模型跑固定语料，输出指标并断言阈值；指标写入 `.artifacts/<runId>/effect-report.json`。

夹具：

- `fixtures/corpus/`：5 篇左右 md/txt，覆盖人物、组织、产品、时间、数字等事实。
- `fixtures/expectations.json`：查询 → 期望文档/关键词；问题 → 必含事实/期望引用；抽取 → 期望实体/关系。

指标与门槛（默认值可在 `.env` 调整）：

| 指标 | 口径 | 默认门槛 |
| --- | --- | --- |
| Retrieval Recall@5 | 期望文档出现在前 5 的比例 | ≥ 0.75 |
| Retrieval MRR | 期望文档排名的倒数均值 | ≥ 0.60 |
| QA Fact Hit | 问题要求的事实全部/按比例命中 | ≥ 0.80 |
| QA Citation Hit | 引用包含期望文档 | ≥ 0.80 |
| Extraction Entity Recall | 期望实体被抽取并发布的比例 | ≥ 0.60 |
| Extraction Relation Recall | 期望关系被抽取并发布的比例 | ≥ 0.50 |
| QA Judge Score | judge 模型按 1–5 打分后的均分 | 仅记录参考，不卡门槛 |

做法：

- 上传语料后建索引，按固定问题跑检索；计算 recall/MRR。
- 问答用固定问题，答案做归一化后检查必含事实与引用。
- 另用 judge 模型对每条答案按“事实正确、引用支持、无编造”打分；逐题写入报告，均分只作参考。judge 与业务模型分开配置，避免自评。
- 重排：对固定 query/doc 对调用 `/v3/rerank`，期望文档得分高于干扰文档；记录排序。
- 抽取：指定一篇文档触发抽取、审核、发布，再用图查询验证实体/关系；名称做大小写与空白归一化。
- Excel 问数：上传 `products.xlsx`，问一个能从表里算出答案的问题，断言结果值。
- 首次落地先跑一轮真实模型，记录实际指标，再定默认门槛；门槛不写死到无法通过。

### 10.4 完整交互（API/MCP，`interaction.test.mjs`）

目标：多步、跨模块的真实用户旅程，不是单接口调用。

- 管理旅程：登录 → 组织资料 → workspace/space → 创建成员 → 成员登录 → 建 `manual` 数据源并同步 → 上传文档 → 解析 → 检索 → 多轮问答（第二轮引用第一轮上下文）→ SSE → 反馈/收藏 → 会话历史 → 创建 API Key → MCP 工具列表与调用 → 旧接口信封。
- 图谱旅程：建图 → 模板标签/边 → 图空间上传文档 → 解析 → 触发抽取 → 轮询 run → 列候选 → 拒绝 1 条 → 批量发布其余 → 发布记录 → 图查询 → 归档。
- 权限旅程：成员访问私有空间 403；跨空间检索不泄漏；归档空间不可见；API Key 越权被拒。
- `forest_agent`：真实模型按 `{"action":"search"}` → `{"action":"answer"}` 收敛，断言带引用；如果模型不支持稳定 JSON，记录 `degraded` 并报告，不伪造通过。

### 10.5 浏览器 UI（完整交互的一部分，`ui.test.mjs`）

目标：真实浏览器走一遍用户可用的主流程，验证前端与后端接通、路由与真实数据渲染正常。

- 用 Playwright（Chromium，默认 headless）打开 `BASE_URL`，不 mock 接口。
- 当前 V3 只挂载管理端页面（`/bootstrap`、`/admin/models`、`/admin/integrations` 等）；文档/问答页面仍未挂到 V3 路由，因此 UI 套件覆盖：未登录跳转、模型页真实 provider/profile、页面内触发真实探活、集成配置、初始化状态。
- 登录态用真实登录接口取得 token 后注入页面存储，浏览器随后以该用户身份走真实接口；不伪造后端响应。
- 用页面可见文本与无障碍角色定位，不依赖 CSS 类名或 DOM 层级。
- 断言：未登录访问管理页跳转到 `/login`；模型页出现种子 provider 与四个场景；点击“连通性测试”出现“正常 Nms”；集成配置与已初始化页渲染。
- 失败时保存截图与浏览器控制台错误到 `.artifacts/<runId>/ui/`。
- `UI_ENABLED=false` 时整个套件 skip；无 Playwright/浏览器时 skip 并给出安装命令，不阻塞 API/MCP 套件。

## 11. 隔离与数据

- 每次运行新 compose project、新数据库名、新卷、新随机密钥；结束 `down -v`。
- 空间、文档、成员、图、来源名称都带 runId + 时间戳后缀。
- 只依赖接口语义，不依赖返回顺序、自增 id、固定条数上限。
- 不直接访问 PG/S3；需要等待的状态一律走详情接口。
- 效果语料是固定 fixture，不依赖外部网页或数据库数据。
- 失败现场只在 `--keep` 时保留，README 给出清理命令。

## 12. 失败诊断

- 每条请求错误带 label，例如 `upload md: HTTP 500 {...}`。
- 失败时自动保存：`compose ps`、`compose logs --no-color`、测试输出、`effect-report.json`、UI 截图与控制台错误。
- `--keep` 打印 Web 地址与管理员凭据；不打印模型 Key 或加密主密钥。
- 模型/MinerU 错误要显示 host、场景、模型名与耗时，便于区分“测试写错”和“外部依赖不可用”。
- 退出码：测试失败或启动失败非 0；清理失败只告警。

## 13. 规范落点

| 文档 | 改动 |
| --- | --- |
| `docs/V3_SingerFramework规范.md` | §3 仓库结构加入顶层 `tests/integration/`；§4 说明模块内测试与跨模块项目的分工；§12.3 说明集成项目是独立任务，不进四项快速门禁 |
| `docs/V3_仓库目录划分.md` | 根布局加 `tests/integration/`；职责表加一行；依赖矩阵加“只走 HTTP/MCP，禁止 import 源码”；命令加 `pnpm test:integration` |
| `docs/contributing/integration-tests.md` | **新建**，作为项目结构、生命周期、四类测试（含浏览器 UI）、效果指标、judge、外部依赖配置的唯一出处 |
| `docs/decisions/2026-12-04-v3-baseline.md` | §0 唯一出处加一行指向新文档；新增一节记录“独立黑盒、真实模型、自建环境、构建期才引用仓库 Dockerfile”的裁决 |
| `docs/AGENTS.md` | `contributing/` 归位补充新文档 |
| 根 `AGENTS.md` | 命令区加 `pnpm test:integration`（需要容器运行时与真实模型配置，独立于四项门禁）；目录树加 `tests/` |
| `.gitignore` | 忽略 `tests/integration/.artifacts/` 与 `tests/integration/.env`；为 `compose.yaml` 加白名单 |
| `deployment/demo/README.md` | 标注 acceptance 脚本为 demo 冒烟，完整链路以 `tests/integration` 为准 |

## 14. 运行环境

- CI 只跑冒烟套件（`ubuntu-latest` + compose 内 fake-model，无外部密钥）；其余套件由开发者本地执行，不绑定 runner。
- 仓库根执行：`pnpm test:integration` 或 `node tests/integration/run.mjs`。
- 前提：Node >= 22、能访问 `registry.yygu.cn` 基础镜像的容器运行时、可用的真实模型与可选 MinerU。
- 首次运行前在 `tests/integration/` 执行 `pnpm install` 与 `npx playwright install chromium`；后续复用缓存。
- 真实密钥只放 `tests/integration/.env`（gitignore），`.env.example` 入库。
- 模型调用有成本：默认先跑冒烟，失败即停；`EFFECT_ENABLED=false` / `UI_ENABLED=false` 可跳过对应套件；报告记录调用次数与耗时。

## 15. 与 acceptance.mjs 的关系

- 新套件覆盖 `acceptance.mjs` 的 20 个步骤，并补上四类测试、效果指标、数据源与负向。
- 首版不改 `deployment/demo/acceptance.mjs`，只把 README 标注为 demo 冒烟；两套并存一个迭代。
- 新套件稳定后再做一次独立变更：把 acceptance 收敛为登录 + healthz，或删除；不在本次范围。

## 16. 风险

| 风险 | 影响 | 处理 |
| --- | --- | --- |
| 真实模型不稳定/限流 | 效果波动、超时 | 阈值 + 指标报告；拉长超时；失败显示场景与 host；不做“重试到过” |
| 真实模型维度不是 1024 | 索引直接失败 | 启动前显式校验；错误提示指向 Schema 约束 |
| 模型成本 | 跑一轮有费用 | 小语料、少问题、冒烟失败即停、效果可关闭；报告调用量 |
| MinerU 不可用 | PDF 用例缺失 | 配置了才跑；报告里明确 skip |
| compose 与 deployment 重复 | 配置漂移 | 只定义测试必需项；测试打真实 `web` 入口，路由/SSE 漂移会失败 |
| 外部服务从容器不可达 | 初始化失败 | `host.containers.internal` 映射；报错含 host；README 给排查命令 |
| 图谱产品前端未合入 | 只能验后端链路 | 覆盖 HTTP API；UI 只承诺主流程 |
| UI 选择器随页面文案变化 | UI 套件误报/维护成本 | 只用可见文本与无障碍角色；失败截图；`UI_ENABLED=false` 可隔离 |
| judge 与业务模型同源 | 自评偏高 | 独立 `JUDGE_*`；留空复用 QA 时在报告标注 |
| 浏览器未安装 | UI 套件无法启动 | 预检给出 `npx playwright install chromium`；`UI_ENABLED=false` 时不需要 |
| 真实 LLM 输出不可复现 | 效果断言脆 | 固定语料 + 阈值 + 归一化；抽取 temperature 尽量 0；记录实际值 |

## 17. 留给 builder 的细节

- 空闲端口分配与 compose 变量拼装。
- pipeline / worker 没有 HTTP healthcheck 时的就绪判断（依赖队列轮询）。
- 多 provider（按场景覆盖地址）的去重与命名。
- 效果指标的具体归一化、阈值校准与报告格式。
- judge 提示词、评分粒度与报告呈现。
- UI 主流程的定位文本、等待条件与截图策略。
- fixtures 内容与 xlsx 生成方式。
- `forest_agent` 在真实模型下的容错与 `degraded` 报告。
- `acceptance.mjs` 收敛的后续变更拆分。
