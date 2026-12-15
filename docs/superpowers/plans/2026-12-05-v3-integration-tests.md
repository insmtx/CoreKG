# V3 独立集成测试项目（tests/integration）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在仓库根新增一个自带环境、真实模型、纯黑盒的集成测试项目，一条命令完成建环境、初始化、跑冒烟/边角/效果/完整交互（含浏览器 UI）、销毁。

**Architecture:** `tests/integration/` 是独立 Node 22 项目：`run.mjs` 读 `.env`、起 compose、等健康、跑 seed、串行跑 `node:test` 套件、清理。测试只通过 `web` 入口的 HTTP/MCP 与 Playwright 浏览器接触系统，不 import 仓库源码、不直连 PG/S3。真实模型与 MinerU 由 `.env` 注入。

**Tech Stack:** Node 22 `node:test` / `fetch` / `child_process` / `net`、Playwright（唯一依赖）、Docker Compose（podman-compose 兼容）。

**Spec:** `docs/superpowers/specs/2026-12-05-v3-integration-tests-design.md`

## Global Constraints

- 向量维度固定 1024；Embedding 模型不匹配时启动前失败。
- 不 import `packages/*`、`backend/*`、`frontend/*` 的源码或测试工具。
- 只发布 `web` 一个端口；其余服务仅在 compose 内网。
- 每次运行独立 compose 项目名、数据库名、卷、随机密钥；结束 `down -v`。
- 真实模型有成本：冒烟失败默认停止后续；`EFFECT_ENABLED=false`、`UI_ENABLED=false` 可分别关闭。
- CI 仅自动跑冒烟套件（compose 内 fake-model），其余套件不改。
- 不修改 `deployment/demo/` 的运行行为；只更新其 README 说明。
- 不提交真实 `.env`、`.artifacts/`。
- 现有工作区有未提交的 retrieval 改动，不得覆盖或回滚；只新增/修改本计划列出的文件。

## Review Focus

- 外部模型从容器不可达时，错误是否明确指出 host、场景、模型名，而不是笼统 500。
- 模型输出不稳定时，效果测试是否用阈值与归一化，而不是偶发通过。
- 文件/任务异步状态未完成时，轮询是否超时并保留现场，而不是无限等待。
- 未认证、跨空间、API Key 越权是否稳定返回 401/403/404，不泄露数据。
- UI 文案变化是否只影响 UI 套件，且能用 `UI_ENABLED=false` 隔离。

---

### Task 1: 项目骨架、配置校验、端口分配

**Files:**
- Create: `tests/integration/package.json`
- Create: `tests/integration/.env.example`
- Create: `tests/integration/config.mjs`
- Create: `tests/integration/run.mjs`
- Create: `tests/integration/tests/support/config.test.mjs`
- Create: `tests/integration/README.md`

**Interfaces:**
- `loadConfig(env = process.env) -> Config`；`Config` 至少含 `modelBaseUrl, modelApiKey, scenes, mineruEndpoint, effectEnabled, uiEnabled, thresholds`。
- `validateConfig(config) -> string[]`，返回人类可读错误列表；空数组表示通过。
- `pickPort() -> Promise<number>`。
- `run.mjs --check` 只校验并打印结果，不启动容器。

- [ ] **Step 1: 写配置校验测试**

`tests/support/config.test.mjs`：用 `node:test` + `assert`，覆盖：缺 `MODEL_BASE_URL`、缺 `MODEL_API_KEY`、缺任一场景模型名、维度不是 1024、URL 非 http(s)、`.env` 不存在由调用方处理（本函数只校验已加载值）。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/support/config.test.mjs`
Expected: FAIL，`config.mjs` 不存在。

- [ ] **Step 3: 实现 `config.mjs` 与 `run.mjs --check`**

`config.mjs` 从环境变量构造 Config；场景名：`MODEL_QA_MODEL`、`MODEL_EMBEDDING_MODEL`、`MODEL_RERANK_MODEL`、`MODEL_EXTRACTION_MODEL`。按场景覆盖地址/Key 可选。`run.mjs` 用 `parseArgs` 支持 `--check`、`--keep`、`--all`、`--only=<suite>`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/support/config.test.mjs`
Expected: PASS。

- [ ] **Step 5: 校验 `--check`**

Run: `MODEL_BASE_URL=https://x/v1 MODEL_API_KEY=k MODEL_QA_MODEL=q MODEL_EMBEDDING_MODEL=e MODEL_RERANK_MODEL=r MODEL_EXTRACTION_MODEL=x node run.mjs --check`
Expected: 输出 `config ok`，退出码 0。

---

### Task 2: Compose 环境与生命周期

**Files:**
- Create: `tests/integration/compose.yaml`
- Modify: `tests/integration/run.mjs`
- Modify: `.gitignore`

**Interfaces:**
- `run.mjs` 生成 `T_RUN_ID`、项目名 `corekg-v3-it-<runId>`、随机管理员密码/JWT/internal token/模型主密钥，写入临时 env 文件供 compose 使用。
- 服务：`postgres`、`corekg`、`insgraph`、`worker`、`pipeline`、`web`；无假模型。
- `compose.yaml` 使用 `${...}` 变量，只有 `web` 有 `ports`。

- [ ] **Step 1: 写 compose**

参考 `deployment/env/docker-compose.yml`，但只保留测试所需服务；`corekg`/`worker`/`insgraph` 共享 `app_storage`；`pipeline` 只拿 `INTERNAL_API_BASE_URL`、`INTERNAL_API_TOKEN`、MinerU 变量。`web` 发布 `${T_WEB_PORT}:80`。`postgres` 不发布端口。

- [ ] **Step 2: 校验 compose**

Run: `T_RUN_ID=check T_WEB_PORT=18088 node -e "..."` 生成变量后执行 `podman-compose -p corekg-v3-it-check -f tests/integration/compose.yaml config -q`
Expected: 退出码 0，无未解析变量。

- [ ] **Step 3: 实现生命周期**

`run.mjs`：预检 → 校验 → 分配端口 → 写 `.artifacts/<runId>/compose.env` → `up -d --build --wait` → 轮询 `/healthz` → seed → 套件 → `finally down -v`。捕获 `SIGINT`/`SIGTERM`。`--keep` 跳过 down。

- [ ] **Step 4: 验证 dry-run**

Run: `node run.mjs --help`
Expected: 列出参数与必需环境变量。

---

### Task 3: HTTP 客户端与真实模型播种

**Files:**
- Create: `tests/integration/tests/support/client.mjs`
- Create: `tests/integration/tests/support/context.mjs`
- Create: `tests/integration/seed.mjs`
- Create: `tests/integration/tests/support/client.test.mjs`
- Create: `tests/integration/tests/support/seed.test.mjs`

**Interfaces:**
- `createClient({ baseUrl, token })` → `{ get, post, put, del, upload, sse, request }`；错误抛 `Error`，消息含 method、path、status、body 摘要。
- `login({ baseUrl, email, password, domainName }) -> token`。
- `createContext({ baseUrl, email, password })` → 每个测试文件用的 workspace/space 唯一命名。
- `seedModels({ baseUrl, config, token })` 幂等创建 provider 与四个 profile，逐个探测，返回 `{ providerId, profiles }`。

- [ ] **Step 1: 写客户端测试**

本地 `node:http` stub：断言 auth 头、JSON 解析、非 2xx 抛错含 status/label、SSE 逐事件解析、轮询在第二次成功。运行失败。

- [ ] **Step 2: 实现 `client.mjs` 与 `context.mjs`**

`upload` 用 `FormData` + `Blob`；`sse` 用 `response.body` 逐行解析 `data:`，遇 `[DONE]` 结束；`poll` 接受 `fn` 与超时。

- [ ] **Step 3: 写 seed 测试**

stub 实现 `/v3/auth/login/password`、`/v3/models/providers`、`/v3/models/profiles`、`/v3/models/profiles/:id/test`、`/v3/embeddings`；断言调用顺序、幂等（第二次不重复创建）、探测失败时抛错并带场景。

- [ ] **Step 4: 实现 `seed.mjs`**

登录 → 按 base URL 去重 provider → 四 profile（embedding 带 `dimensions=1024`）→ 逐个 test → `/v3/embeddings` 校验长度。任何失败打印 host/场景/模型并退出非 0。

- [ ] **Step 5: 跑测试**

Run: `node --test tests/support/client.test.mjs tests/support/seed.test.mjs`
Expected: PASS。

---

### Task 4: 夹具、指标与 judge

**Files:**
- Create: `tests/integration/fixtures/corpus/*.md`（5 篇）
- Create: `tests/integration/fixtures/expectations.json`
- Create: `tests/integration/fixtures/notes.txt`
- Create: `tests/integration/fixtures/products.csv`
- Create: `tests/integration/fixtures/products.xlsx`
- Create: `tests/integration/fixtures/unsupported.bin`
- Create: `tests/integration/tests/support/metrics.mjs`
- Create: `tests/integration/tests/support/metrics.test.mjs`

**Interfaces:**
- `recallAtK(expectedIds, actualIds, k) -> number`
- `mrr(expectedId, actualIds) -> number`
- `normalize(text) -> string`
- `scoreAnswer({ answer, citations, expectation, judge }) -> { factHit, citationHit, judgeScore }`
- `writeReport(runId, report) -> path`

- [ ] **Step 1: 写指标测试**

纯函数测试：recall=1/0/部分、MRR 首位=1、归一化大小写/空白、judge 调用失败时记录 null 不抛。

- [ ] **Step 2: 实现 `metrics.mjs`**

指标计算 + `.artifacts/<runId>/effect-report.json` 写盘；未配置 judge 时复用 QA 场景并在报告标注。

- [ ] **Step 3: 生成夹具**

`expectations.json` 固定查询、期望文档、问题、必含事实、期望实体/关系。xlsx 用小脚本生成或用 Python `openpyxl` 生成后提交；若运行时生成更简单，放 `fixtures/make-xlsx.mjs`。

- [ ] **Step 4: 跑测试**

Run: `node --test tests/support/metrics.test.mjs`
Expected: PASS。

---

### Task 5: 冒烟套件

**Files:**
- Create: `tests/integration/tests/smoke.test.mjs`

- [ ] **Step 1: 写用例**

`before` 登录并建 workspace/space；用例：healthz、登录、建空间、上传 `notes.txt`、轮询 `parse_status`/`index_status`、读 passages、检索、非流式问答含引用。

- [ ] **Step 2: 语法检查**

Run: `node --check tests/smoke.test.mjs`
Expected: 通过。

- [ ] **Step 3: 真机验证（有 .env 时）**

Run: `node run.mjs --only=smoke`
Expected: 全部 PASS；失败时 `.artifacts/<runId>/` 有日志。

---

### Task 6: 功能边角套件

**Files:**
- Create: `tests/integration/tests/edge.test.mjs`

- [ ] **Step 1: 写用例**

格式 txt/md/xlsx/csv（PDF 条件 skip）、不支持类型、空文件、413、重复上传/升版、软删/purge、401/403/404、API Key 越权、模型配置负向、维度负向、API Key 限流 429 + `Retry-After`、非法参数。

- [ ] **Step 2: 语法检查**

Run: `node --check tests/edge.test.mjs`
Expected: 通过。

- [ ] **Step 3: 真机验证（有 .env 时）**

Run: `node run.mjs --only=edge`
Expected: 全部 PASS 或明确 skip（PDF）。

---

### Task 7: 效果套件

**Files:**
- Create: `tests/integration/tests/effect.test.mjs`

- [ ] **Step 1: 写用例**

上传 5 篇语料并索引；固定查询算 Recall@5/MRR；固定问题检查事实与引用；judge 打分写报告；rerank 排序；抽取实体/关系召回；Excel 问数。

- [ ] **Step 2: 语法检查**

Run: `node --check tests/effect.test.mjs`
Expected: 通过。

- [ ] **Step 3: 真机验证（有 .env 时）**

Run: `node run.mjs --only=effect`
Expected: 阈值全过；报告在 `.artifacts/<runId>/effect-report.json`。

---

### Task 8: 完整交互套件（API/MCP）

**Files:**
- Create: `tests/integration/tests/interaction.test.mjs`

- [ ] **Step 1: 写用例**

管理旅程、数据源同步、多轮问答、SSE、会话历史、API Key、MCP 工具调用、旧接口信封；图谱建图/模板/节点/关系/抽取/审核/发布/查询/归档；权限旅程；`forest_agent`（不稳定时记录 `degraded`）。

- [ ] **Step 2: 语法检查**

Run: `node --check tests/interaction.test.mjs`
Expected: 通过。

- [ ] **Step 3: 真机验证（有 .env 时）**

Run: `node run.mjs --only=interaction`
Expected: 全部 PASS。

---

### Task 9: 浏览器 UI 套件

**Files:**
- Create: `tests/integration/tests/support/browser.mjs`
- Create: `tests/integration/tests/ui.test.mjs`
- Modify: `tests/integration/package.json`（`playwright` 依赖）

- [ ] **Step 1: 实现浏览器封装**

`openBrowser({ headless })`、`login(page, { email, password })`、`screenshotOnFailure(page, runId, name)`；只用可见文本与 `getByRole`/`getByText`。

- [ ] **Step 2: 写用例**

打开 `BASE_URL` → 登录 → 进入文档页 → 上传 `notes.txt` → 等解析完成 → 检索 → 问答出现答案与引用。失败截图与控制台错误写 `.artifacts/<runId>/ui/`。

- [ ] **Step 3: 语法检查**

Run: `node --check tests/ui.test.mjs`
Expected: 通过。

- [ ] **Step 4: 真机验证（有 .env 且已装浏览器时）**

Run: `node run.mjs --only=ui`
Expected: PASS；无浏览器时给出安装指令并 skip。

---

### Task 10: 规范落点与仓库接线

**Files:**
- Create: `docs/contributing/integration-tests.md`
- Modify: `docs/V3_SingerFramework规范.md`
- Modify: `docs/V3_仓库目录划分.md`
- Modify: `docs/decisions/2026-12-04-v3-baseline.md`
- Modify: `docs/AGENTS.md`
- Modify: `AGENTS.md`
- Modify: `package.json`（`test:integration`）
- Modify: `Makefile`（`integration-test` 转发）
- Modify: `deployment/demo/README.md`
- Modify: `.gitignore`

- [ ] **Step 1: 新建贡献规范**

把设计文档 §5–§10、§14 落成可执行规范：目录、四类套件、外部依赖配置、阈值、失败诊断。

- [ ] **Step 2: 更新唯一出处**

Singer §3/§4/§12.3、目录划分根布局与依赖矩阵、baseline 唯一出处与裁决、两份 AGENTS 命令与目录树。

- [ ] **Step 3: 根脚本与 Makefile**

`package.json` 加 `"test:integration": "node tests/integration/run.mjs"`；Makefile 加 `integration-test`。

- [ ] **Step 4: gitignore 白名单**

`!tests/integration/compose.yaml`、忽略 `tests/integration/.env`、`tests/integration/.artifacts/`、`tests/integration/node_modules/`。

- [ ] **Step 5: 自检**

Run: `node --test tests/integration/tests/support/*.test.mjs`
Run: `node tests/integration/run.mjs --check`（带占位 env）
Expected: PASS / config ok。

---

## 验证边界

- 本机没有真实模型凭据，Task 5–9 的真机验证在提供 `tests/integration/.env` 前只能做到语法与本地 stub 验证。
- 不声称“集成套件已全绿”，除非实际跑过 `node run.mjs` 且输出 PASS。
