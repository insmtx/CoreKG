# M8 验收与部署实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一条命令起全栈，并产出一份可重复、诚实标注阻塞项的 M1–M8 验收报告。

**Architecture:** 在现有 `deployment/` 上补齐应用服务镜像与编排；用 `deployment/demo/` 下的零依赖假模型与管理 API 播种，跑通公开 HTTP 边界上的全链路；安全负向与压测各成脚本；文档与报告落在同一批提交里。

**Tech Stack:** TypeScript、Fastify、pgvector、Docker/Podman Compose、Node 内置 `http`/`fetch`/`node:test`、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-05-v3-m8-acceptance-design.md`

## Global Constraints

- 新代码只进 `backend/`、`packages/`、`deployment/`、`docs/`；`V2/` 只读。
- TypeScript strict，禁止 `any`；不新增服务或包，demo 资产只在 `deployment/demo/`。
- 迁移只增不改；不新增 `migrate` 命令。
- 验收脚本只用 Node 内置能力，不新增依赖。
- 连外部条件的测试用环境变量守卫，缺环境时 skip。
- 每个任务一提交；最后必须跑 `pnpm lint && pnpm typecheck && TEST_DATABASE_URL=… pnpm test && pnpm build`。
- 端口避开 V2：Web 8088；应用容器只在 compose 网络内；PG 宿主端口 5434（V2 用 5433）。

## Review Focus

- 空库首次启动：并发启动的 corekg/insgraph/worker 不得互相踩 seed 与迁移；只有 corekg 带 `BOOTSTRAP_*`，其余等它健康。
- 维度错配：假模型必须返回与 profile 一致的 1024 维向量；不一致时写入与查询要失败，不得污染 `chunk_vectors`。
- SSE：`/v3/chat/completions` 流式回答要收尾、带 `references`，客户端断开后上游要中止。
- 网关路由：图谱前缀必须到 insgraph，聊天/文档到 corekg；任何一侧 404 都说明 nginx 路由错。
- 旧接口：成功/失败都用 `{code,message,response}`，带 `Deprecated`/`Sunset`，关闭时 501，且响应不含自增 id。

---

### Task 1: 应用镜像与一键编排

**Files:**
- Create: `deployment/build/worker.Dockerfile`
- Modify: `Makefile`, `deployment/build/README.md`, `deployment/env/docker-compose.yml`, `deployment/env/env.example`, `deployment/env/README.md`, `deployment/build/nginx.conf`

**Interfaces:**
- Produces: compose 服务 `postgres`、`minio`、`corekg`、`insgraph`、`worker`、`pipeline`、`web`；`make up`、`make demo`、`make docker-build` 可复现。
- 镜像来源可覆盖：`POSTGRES_IMAGE`、`MINIO_IMAGE`；默认官方镜像，demo 环境覆盖为 `registry.yygu.cn` 镜像。

- [ ] **Step 1: 写 worker 镜像**

`deployment/build/worker.Dockerfile` 复制 `corekg.Dockerfile` 结构，构建阶段 `pnpm --filter @corekg/workers-ts... build` 与 `pnpm --filter @corekg/workers-ts --prod --legacy deploy /out`，运行时 `CMD ["node","dist/main.js"]`，保留 `MIGRATIONS_DIR`。

- [ ] **Step 2: 扩 Makefile**

新增 `COMPOSE ?= $(shell $(CONTAINER) compose version >/dev/null 2>&1 && echo "$(CONTAINER) compose" || echo podman-compose)`；`docker-build`/`docker-push` 增加 worker 与 pipeline（`-f backend/workers/pipeline/Dockerfile backend/workers/pipeline`）；新增：
- `make up`：`$(COMPOSE) -f deployment/env/docker-compose.yml --env-file deployment/env/.env up -d`
- `make demo`：`$(COMPOSE) -f deployment/env/docker-compose.yml -f deployment/demo/docker-compose.demo.yml --env-file deployment/demo/.env up -d --build`，随后执行 `node deployment/demo/up-wait.mjs && node deployment/demo/seed-model.mjs`

- [ ] **Step 3: compose 增加应用服务**

在 `deployment/env/docker-compose.yml` 增加六个服务与 `build:`；corekg/insgraph/web 写 `/healthz` healthcheck；worker/pipeline 只 `depends_on: postgres: condition: service_healthy`。关键环境：
- corekg：`DATABASE_URL=postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}`、`PORT=8080`、`INTERNAL_API_TOKEN`、`MODEL_ENCRYPTION_KEY`、`BOOTSTRAP_*`、`LEGACY_*`、`COREKG_BASE_URL=http://corekg:8080`、`INSGRAPH_BASE_URL=http://insgraph:8080`、`MIGRATIONS_DIR=/app/database/migrations`
- insgraph：同 `DATABASE_URL`/`MODEL_ENCRYPTION_KEY`/`INTERNAL_API_TOKEN`，不带 `BOOTSTRAP_*`，`PORT=8080`
- worker：`DATABASE_URL`、`STORAGE_DRIVER`、`JOB_QUEUES=parse_excel,source_sync,index,extract`、`MODEL_ENCRYPTION_KEY`
- pipeline：`INTERNAL_API_BASE_URL=http://corekg:8080`、`INTERNAL_API_TOKEN`、`MINERU_ENDPOINT`（可空）
- web：`ports: "${WEB_PORT:-8088}:80"`
Postgres 镜像变量 `POSTGRES_IMAGE`，宿主端口 `${POSTGRES_PORT:-5434}`；验证该镜像的 `PGDATA` 后决定卷挂载路径。

- [ ] **Step 4: nginx 全量分流**

`deployment/build/nginx.conf` 在 `/v3/` 之前为 `/v3/entities`、`/v3/events`、`/v3/extractions`、`/v3/facts`、`/v3/graph/`、`/v3/relations`、`/v3/resolutions/`、`/v3/reviews`、`/v3/publish/` 写 `proxy_pass http://insgraph:8080;`（配置提取成 `location ~ ^/v3/(entities|events|extractions|facts|graph|relations|resolutions|reviews|publish)(/|$)`），其余 `/v3/` 到 corekg，均保留 SSE 设置。

- [ ] **Step 5: 验证配置与构建**

Run: `podman-compose -f deployment/env/docker-compose.yml config >/dev/null && make docker-build`
Expected: 配置解析通过；五个镜像构建成功（本机用 `POSTGRES_IMAGE`/`MINIO_IMAGE` 覆盖，仓库登录不可用时只验证构建，不推送）。

- [ ] **Step 6: Commit**

```bash
git add Makefile deployment
git commit -m "build(deploy): package the app stack for one-command start"
```

---

### Task 2: 假模型、模型播种与演示环境

**Files:**
- Create: `deployment/demo/fake-model.mjs`, `deployment/demo/fake-model.test.mjs`, `deployment/demo/seed-model.mjs`, `deployment/demo/docker-compose.demo.yml`, `deployment/demo/.env.demo.example`, `deployment/demo/up-wait.mjs`, `deployment/demo/README.md`

**Interfaces:**
- `createFakeModelServer({ dimensions?: number }): http.Server`，默认 1024。
- `embedText(text: string, dimensions: number): number[]`：确定性、单位向量；同一文本始终同一向量。
- `seedFakeModel({ baseUrl, jwt, modelBaseUrl, dimensions }): Promise<void>`：创建 provider 与 `embedding`/`qa`/`rerank` 三个 primary profile。
- `waitForReady({ url, timeoutMs }): Promise<void>`：轮询 `/healthz`。

- [ ] **Step 1: 写失败测试**

`deployment/demo/fake-model.test.mjs`（`node --test`）：
- `embedText("a", 1024)` 长度 1024、模长≈1、两次相同；
- `POST /v1/embeddings` 返回 `{data:[{index,embedding}]}` 且条数等于输入；
- `POST /v1/rerank` 按 score 降序返回 `{results:[{index,relevance_score}]}`；
- `POST /v1/chat/completions`（`stream:true`）输出至少一个 `data:` 块并以 `data: [DONE]` 结束；非流式返回 `choices[0].message.content`。

Run: `node --test deployment/demo/fake-model.test.mjs`
Expected: FAIL，模块不存在。

- [ ] **Step 2: 实现假模型**

`fake-model.mjs` 用 `node:http`，监听 `PORT`（默认 8080）；无依赖；记录 `content-type`；未知路径 404。聊天内容固定为 `"根据提供的资料，答案是：..."`，流式每 20ms 发一个词。

- [ ] **Step 3: 实现播种与等待**

`seed-model.mjs`：登录 `POST /v3/auth/login/password` 取 `jwt_token`；`POST /v3/models/providers` 建 `openai_compatible` provider（`base_url` 取 `MODEL_BASE_URL`，`api_key="demo"`）；`POST /v3/models/profiles` 建三个 profile：`embedding`（`dimensions: 1024`）、`qa`、`rerank`。已存在时复用（先 GET，按 name/scene 匹配）。
`up-wait.mjs`：轮询 `WEB_URL` 与 `COREKG_URL/healthz` 直到 200，超时 180s 非零退出。

- [ ] **Step 4: 写 demo 编排与 env**

`docker-compose.demo.yml` 增加 `fake-model` 服务（`node:24-alpine`，挂载 `fake-model.mjs`，只在内网）并覆盖 corekg/worker/insgraph 的 `MODEL_ENCRYPTION_KEY`、`MODEL_PROVIDER_HOST_ALLOWLIST=fake-model`；`.env.demo.example` 给出 bootstrap 账号、`POSTGRES_IMAGE=registry.yygu.cn/base/postgres:18.4-kg`、`MINIO_IMAGE=registry.yygu.cn/library/minio:latest`、`STORAGE_DRIVER=local`、`LEGACY_ENDPOINTS=`。

- [ ] **Step 5: 验证**

Run: `node --test deployment/demo/fake-model.test.mjs`
Expected: PASS。
Run: `cp deployment/demo/.env.demo.example deployment/demo/.env && make demo`
Expected: 栈起来，`up-wait` 退出 0，`seed-model` 成功；`curl http://127.0.0.1:8088/healthz` 返回 ok。

- [ ] **Step 6: Commit**

```bash
git add deployment/demo
git commit -m "feat(demo): offline fake model and one-command stack"
```

---

### Task 3: 全链路验收脚本

**Files:**
- Create: `deployment/demo/acceptance.mjs`

**Interfaces:**
- `runAcceptance(config): Promise<Report>`，`Report = { items: Array<{ name, status: "PASS"|"FAIL"|"BLOCKED", detail }> }`；CLI 任一 FAIL 退出 1。
- 配置读 `COREKG_URL`（默认 `http://127.0.0.1:8088`）、`ADMIN_EMAIL`、`ADMIN_PASSWORD`、`COREKG_API_KEY`（可选）。

- [ ] **Step 1: 写失败测试（最小）**

在 `deployment/demo/acceptance.test.mjs` 用一个本地 `http` 桩断言：缺必填项时 `runAcceptance` 返回 `FAIL` 且不打真实请求；`report.ok` 由 `items` 推导。

Run: `node --test deployment/demo/acceptance.test.mjs`
Expected: FAIL。

- [ ] **Step 2: 实现链路**

顺序与断言（全部走 HTTP）：
1. `POST /v3/auth/login/password` → `jwt_token`。
2. `GET /v3/workspaces` → 取第一个 `public_id`；`POST /v3/spaces` 建空间；`GET /v3/spaces` 能读到。
3. `POST /v3/documents`（multipart：`space_id`、`file`=内联 md）→ 拿 `document.public_id`。
4. 轮询 `GET /v3/documents/:id` 直到 `versions[0].parse_status === "parsed"`；再轮询 `/v3/documents/:id/passages` 直到 `items.length > 0`。
5. `POST /v3/retrieval/query`（`include_evidence:true`）→ `items[0]` 有 `passage_public_id`、`evidence[0].public_id`。
6. `POST /v3/chat/completions`（`stream:true`，`space_public_ids`）→ 读到 `data:` 块与最终 JSON 的 `references`；同时跑一次 `stream:false` 断言 `references` 非空。
7. `GET /v3/evidences/:id` → `{public_id,type,content}`。
8. `POST /v3/mcp` `tools/list` 共 26 个；`tools/call` `search` 返回结果。
9. `POST /v3/graph/query`（经 Web 8088 进入 nginx）→ 200 且 `nodes: []`；证明图谱前缀确实转到 insgraph。
10. `POST /v3/embeddings`（`input:["hello"]`）→ `usage` 存在且向量 1024 维；`POST /v3/rerank` → `results[0].relevance_score` 为数字。
11. 旧接口：`/v3/keapi.Search` 成功且 `Deprecated: true`；关闭态 501 由 `backend/corekg/tests/access.e2e.test.ts` 覆盖并在报告链接，不在演示栈重启验证。
12. 全响应递归断言不含 `"id": <number>`。

- [ ] **Step 3: 跑通并修缺陷**

Run: `node deployment/demo/acceptance.mjs`
Expected: 12 项全部 PASS；失败项就地修 M1–M7 代码并重跑（按设计裁决）。

- [ ] **Step 4: Commit**

```bash
git add deployment/demo/acceptance.mjs deployment/demo/acceptance.test.mjs
git commit -m "test(acceptance): prove the offline end-to-end path"
```

---

### Task 4: 安全负向补口

**Files:**
- Modify: `packages/modules/model-gateway/src/application/admin-service.ts`, `packages/modules/model-gateway/src/module.ts`, `packages/modules/model-gateway/tests/admin.test.ts`
- Create: `packages/modules/document/tests/upload-limit.test.ts`
- Modify: `deployment/env/env.example`

**Interfaces:**
- `AdminServiceOptions.allowedProviderHosts?: string[]`；`createModelGatewayServices` 从 `MODEL_PROVIDER_HOST_ALLOWLIST`（逗号分隔）解析。
- 拒绝时 `AppError("invalid_argument", 400, "provider_host_not_allowed")`；未设置允许列表时行为不变。

- [ ] **Step 1: 写失败测试**

`admin.test.ts` 增加：服务构造带 `allowedProviderHosts:["fake-model"]`；`POST /v3/models/providers` body `base_url:"http://evil.test"` → 400 `provider_host_not_allowed`；`"http://fake-model:8080"` → 2xx。
`document/tests/upload-limit.test.ts`：复用 `document-api.test.ts` 的 schema/空间搭建，`createDocumentModule({ env: { UPLOAD_MAX_BYTES: "8" } })`，上传 1KB → 413。

Run: `TEST_DATABASE_URL=… pnpm --filter @corekg/model-gateway test -- admin && TEST_DATABASE_URL=… pnpm --filter @corekg/document test -- upload-limit`
Expected: FAIL（字段/路由不存在）。

- [ ] **Step 2: 实现校验**

`createProvider`/`updateProvider` 在 `validateProvider` 后调用 `assertProviderHost(baseUrl)`：有允许列表时取 `new URL(baseUrl).hostname`，不在列表则抛上述错误。`module.ts` 解析环境变量并传入。

- [ ] **Step 3: 跑测试并盘点**

Run: `TEST_DATABASE_URL=… pnpm --filter @corekg/model-gateway test && TEST_DATABASE_URL=… pnpm --filter @corekg/document test && TEST_DATABASE_URL=… pnpm --filter @corekg/permission test && TEST_DATABASE_URL=… pnpm --filter @corekg/retrieval test && TEST_DATABASE_URL=… pnpm --filter @corekg/semantic test`
Expected: PASS。把已有负向用例（显式 deny、跨空间、Key scope、软删、图节点、证据、secret 脱敏）与新增两条列进验收报告，不重写。

- [ ] **Step 4: Commit**

```bash
git add packages/modules/model-gateway packages/modules/document/tests/upload-limit.test.ts deployment/env/env.example
git commit -m "fix(security): cap uploads and allowlist model provider hosts"
```

---

### Task 5: 压测与查询计划

**Files:**
- Create: `deployment/demo/bench.mjs`, `deployment/demo/bench.sql`

**Interfaces:**
- `bench({ baseUrl, jwt, spacePublicId, chunks, concurrency }): Promise<Report>`；输出 JSON：`retrievalP95Ms`、`sseSuccessRate`、`explain`（文本）、`rateLimited`（bool）。

- [ ] **Step 1: 写脚本**

`bench.sql`：生成 N 条 `passages` + 1024 维 `chunk_vectors`（确定性向量），并给出 `EXPLAIN (ANALYZE, BUFFERS)` 查询。
`bench.mjs`：循环 `POST /v3/retrieval/query` 取 P95；并发 8 路 SSE；调用 `/v3/embeddings` 触发限流；通过 `psql`（`PG_CONTAINER` 环境变量，默认 `corekg-v3_postgres_1`）执行 `bench.sql` 并保存 EXPLAIN 文本。

- [ ] **Step 2: 跑并记录**

Run: `CHUNKS=100000 node deployment/demo/bench.mjs > /tmp/bench.json`
Expected: 输出 JSON；`retrievalP95Ms <= 2000`；EXPLAIN 不含 `Seq Scan on chunk_vectors`。100 万 chunk 若资源不足，报告写“实跑 10 万，100 万未跑（BLOCKED）”并附同一命令。

- [ ] **Step 3: Commit**

```bash
git add deployment/demo/bench.mjs deployment/demo/bench.sql
git commit -m "test(perf): retrieval, SSE and rate-limit benchmark"
```

---

### Task 6: 运维文档与下线清单

**Files:**
- Create: `deployment/ops/README.md`, `deployment/ops/backup.sh`, `deployment/ops/restore.sh`
- Modify: `README.md`, `deployment/env/README.md`, `docs/design/V3_4.3_旧接口适配.md`

**Interfaces:**
- `backup.sh`/`restore.sh`：参数 `--dir`，用 `podman exec`/`psql` 的 `pg_dump`/`pg_restore`（容器名变量 `PG_CONTAINER`）。

- [ ] **Step 1: 写文档与脚本**

- 根 README 增加“V3 快速开始”：`cp deployment/env/env.example …`、`make up`、`make demo`、健康检查与验收命令。
- `deployment/env/README.md`：环境变量全表（数据库/存储/模型/内部令牌/旧接口/worker/可观测），标注必填与默认。
- `deployment/ops/README.md`：备份/恢复/回滚步骤、健康检查、常见故障（迁移 checksum、pgvector 缺失、队列堆积）。
- `V3_4.3_旧接口适配.md`：写入四个入口的下线时间表与关闭方式（`LEGACY_ENDPOINTS=none`）。
- 脚本用 `set -euo pipefail`，错误信息可操作。

- [ ] **Step 2: 验证脚本**

Run: `bash -n deployment/ops/backup.sh deployment/ops/restore.sh`
Expected: 语法通过。
Run: `deployment/ops/backup.sh --dir /tmp/corekg-backup`
Expected: 生成 `*.dump`（栈运行时）。

- [ ] **Step 3: Commit**

```bash
git add README.md deployment/ops deployment/env/README.md docs/design/V3_4.3_旧接口适配.md
git commit -m "docs(ops): quick start, env reference, backup and sunset list"
```

---

### Task 7: 验收报告与四项门禁

**Files:**
- Create: `docs/plans/2026-12-05-v3-m8-acceptance.md`

**Interfaces:**
- 报告顶层矩阵取 parity 计划 M1–M7 里程碑出口标准 + M8 新增项；每行：命令、结果、证据路径。

- [ ] **Step 1: 跑全链路与压测**

Run: `make demo && node deployment/demo/acceptance.mjs && CHUNKS=100000 node deployment/demo/bench.mjs`
Expected: 验收全 PASS；压测 JSON 落盘。失败项就地修并重跑。

- [ ] **Step 2: 跑四项门禁**

Run: `pnpm lint && pnpm typecheck && TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm test && pnpm build`
Expected: 全绿；只有两条既有 `react-refresh` warning。

- [ ] **Step 3: 写报告**

逐项记录 PASS/BLOCKED/FAIL；BLOCKED 必须含缺什么与拿到后的命令（真实模型、MinerU、registry 登录、100 万 chunk）。链接证据文件。

- [ ] **Step 4: Commit**

```bash
git add docs/plans/2026-12-05-v3-m8-acceptance.md
git commit -m "docs(acceptance): record the M8 verification matrix"
```

---

## M8 验收报告（2026-12-05）

**结论（2026-12-05 验收时点）：** M8 自身交付项全部 PASS；外部条件 6 项 BLOCKED；M6 图谱产品前端与 M7 产品模块不在本分支，单列为未合入/未交付，不冒充通过。

> **2026-12-15 核对更新：** M6 图谱产品已合入 main（PR #18 / merge commit `1cfaa04c9`，当前 HEAD `07f285ca5` 已包含），`graph` feature flag 为 `true`；§2/§6 中“未合入/flag=false”已过时。本次为静态核对与文档更新，**未重跑 M8 验收脚本、四项门禁或真实环境测试**；原 2026-12-05 验收证据仍只代表当时镜像/代码，图谱行级 ACL 等实现缺口见 `docs/design/V3_3.*` 与 baseline §12。

**环境：** worktree `m1-foundation`；验收镜像 `v3.0.0-131-g04907e07b`，源码 `9ca8e65d8` + `435d1f8e0`；4 vCPU；podman 4.9 + podman-compose 1.6；PostgreSQL + pgvector 0.8.2；`make demo` 起栈，Web `8088`，demo PG 宿主端口 `5435`；测试库 `postgres://corekg:123456@127.0.0.1:5434/corekg_v3`。

### 1. 全链路验收（11/11 PASS）

命令：`make demo && node --env-file=deployment/demo/.env deployment/demo/acceptance.mjs`

证据：`docs/plans/evidence/2026-12-05-m8/acceptance.json`（`ok: true`）。

| 步骤 | 结果 | 证据 |
| --- | --- | --- |
| login | PASS | 返回 `jwt_token` |
| workspace and space | PASS | 建空间并可读 |
| upload document | PASS | multipart 上传 md |
| parse and passage | PASS | `parse_status=parsed`，产出 Passage |
| retrieval with evidence | PASS | 命中 Passage + `evidence[0].public_id` |
| chat non-stream and stream | PASS | 两种都带 references，SSE 以 `[DONE]` 收尾 |
| evidence lookup | PASS | `GET /v3/evidences/:id` 返回 `document_passage` |
| MCP tools | PASS | `tools/list` 26 个，`search` 可用 |
| graph routing | PASS | `/v3/graph/query` 经 nginx 到 insgraph |
| embeddings and rerank | PASS | 1024 维，rerank 有 `relevance_score` |
| legacy envelope | PASS | `{code,message,response}` + `Deprecated`/`Sunset`，无自增 id |

### 2. 里程碑出口矩阵

矩阵取 `docs/plans/2026-12-04-v3-v2-parity.md` 的 M1–M8 出口标准；引用各里程碑自己的验收记录与本次实测。

| 里程碑 | 出口标准 | 本次证据 | 结果 |
| --- | --- | --- | --- |
| **M1 地基** | 配模型、测连通、调用/配额/费用；任务提交/领取/重试/取消/死信；outbox 消费；对象上传下载 | `@corekg/model-gateway` 47 passed、`@corekg/framework` 78 passed；验收播种 provider → embeddings/rerank → 限流 429；`deployment/ops/backup.sh` 生成真实 `.dump` | **PASS** |
| **M2 文档入库** | PDF（含扫描件）/txt/md/xlsx/csv → IR/Sheet；重复上传不升版；软删不可读；Purge 审计 | `@corekg/document` 40 passed、`@corekg/processing` 21 passed、`@corekg/source` 19 passed；验收 md 上传→解析→Passage | **PASS（md/txt）**；扫描件 **BLOCKED**（缺 `MINERU_ENDPOINT`） |
| **M3 索引与检索** | 仅 PG 向量+关键词；结果带版本与证据；软删搜不到；降级标记 | `@corekg/passage` 38、`@corekg/retrieval` 27 passed；验收 retrieval/evidence；100k `EXPLAIN` 命中 `idx_chunk_vectors_hnsw`（0.263 ms） | **PASS** |
| **M4 问答与会话** | OpenAI 兼容流式；带出处；forest/direct/excel/agent 模式；历史可查；断连不落半条 | `@corekg/chat` 41、`@corekg/context` 20 passed；验收非流式+SSE；`graph`/`agent` 按裁决返回 501 | **PASS** |
| **M5 前端迁移** | V2 路由全部注册；核心页面可用；未落地页面由开关隐藏 | `@corekg/web` 62 passed；M5 记录 `docs/plans/2026-12-04-v3-m5-frontend.md`；demo web `/healthz` | **PASS** |
| **M6 图谱** | 实体/关系/事实/事件可写可审；发布校验；图查询权限过滤；GraphRAG；前端图谱页 | `@corekg/semantic` 70、`@corekg/extraction` 23、`@corekg/curation` 12、`@corekg/insgraph` 1 passed；验收 graph routing；集成测试证明抽取→发布→查询与跨组织不可见 | 2026-12-05 时点：**后端 PASS**；产品前端/图谱容器 **BLOCKED**（未合入）；GraphRAG 未交付。2026-12-15 更新：M6 已合入 main（`1cfaa04c9`，`graph: true`），但本次未重跑 M8，且图查询行级 ACL/facts-events 审发等仍有缺口（见 baseline §12） |
| **M7 接入与运营** | 21+ 工具；旧客户端无感；超限 429；产品模块闭环 | `@corekg/corekg` 19 passed（含 access e2e）；验收 MCP 26、OpenAI 兼容、旧信封、限流；`@corekg/gateway` 12、`@corekg/permission` 16 passed | **接入层 PASS**；agents/应用/订单/支付/公告/邀请按 M8 设计 §Ruling **不在本期范围** |
| **M8 验收与部署** | 验收矩阵、compose 一键起、压测/权限负向、发布与回滚文档 | 本报告 §1–§5；`make demo`/`make up`/`make down` 可用；`deployment/ops/` 备份恢复脚本与 runbook | **PASS**（仓库登录/推送与降级演练 **BLOCKED**） |

### 3. 性能

命令：`CHUNKS=100000 node --env-file=deployment/demo/.env deployment/demo/bench.mjs`

证据：`docs/plans/evidence/2026-12-05-m8/bench-100k.json`。

| 指标 | 实测 | 门槛 | 结果 |
| --- | --- | --- | --- |
| 检索 P95（30 次，顺序） | **50 ms**（21–51 ms） | ≤ 2000 ms | PASS |
| 检索失败数 | 0 | 0 | PASS |
| 100k 向量查询计划 | `Index Scan using idx_chunk_vectors_hnsw`，0.263 ms；无 `Seq Scan on chunk_vectors` | 不含全表扫描 | PASS |
| SSE 8 路并发成功率 | **8/8**；P95 2521 ms | 记录、不设阈值 | PASS |
| 限流 | 10 次 embeddings 出现 429 且带 `retry-after`；状态 `[200,200,200,200,429,200,429,429,429,429]` | 有 429 + `retry-after` | PASS |

- 语料：100,002 chunks，单一 embedding profile，HNSW `m=16, ef_construction=64`。
- 检索查询为“已知项”哈希，关键词与向量都保持选择性；`bench.sql` 每次重播后 `VACUUM (ANALYZE)`，避免 autovacuum 与计时循环抢表。
- 100 万 chunk **BLOCKED**：本机 4 vCPU 资源不足；拿到机器后跑 `CHUNKS=1000000 node deployment/demo/bench.mjs`，报告同字段。

### 4. 安全负向

| 项 | 用例 | 结果 |
| --- | --- | --- |
| 上传上限 | `document-api.test.ts`：`UPLOAD_MAX_BYTES=8` 上传 1KB → 413 | PASS |
| 模型 provider SSRF | `admin.test.ts`：非 http(s)、云元数据地址、`MODEL_PROVIDER_HOST_ALLOWLIST` 外主机 → 400 `provider_host_not_allowed` | PASS |
| provider 密钥 | `secret_ref` 命名空间、主密钥缺失、加密存储且响应不回显 | PASS |
| 跨空间 | `permission.test.ts`：另一空间角色不授予读取 | PASS |
| 显式 deny | `permission.test.ts`：deny 覆盖 role allow | PASS |
| API Key scope | `permission.test.ts` / `read-filter.test.ts`：Key 无 scope 不通过 | PASS |
| 软删/可见性 | `read-filter.test.ts`：软删、过期、未授权行不返回；跨组织不可见；关系表同规则 | PASS |
| 图节点 | `semantic` 集成测试：不可见 space 节点不返回，跨组织 404 | PASS |
| 证据 | `@corekg/evidence` 9 passed；验收 `GET /v3/evidences/:id` 走权限 | PASS |
| 日志脱敏 | `@corekg/framework`/observability 用例：错误与日志不含 `set-cookie`、密钥原文 | PASS |

### 5. 四项门禁

```text
pnpm lint                                                                     exit 0
pnpm typecheck                                                                exit 0
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm test  exit 0（44/44 tasks）
pnpm build                                                                    exit 0
```

`@corekg/web` 仅保留两条既有 `react-refresh` warning。测试期间修了一个真实缺陷：`gateway` 的 429 用例在 `inject()` 返回后立刻数 `api_call_logs`，而 `onResponse` 落库更晚，负载下偶发少一条；改为 `expect.poll`（提交 `435d1f8e0`）。

### 6. 未合入 / 未交付（2026-12-05 时点；2026-12-15 更新见 M6 行）

| 项 | 现状 | 下一步 |
| --- | --- | --- |
| M6 图谱产品前端与 `/v3/graphs` 容器 CRUD | **已在 main 合入**（2026-12-15 核对）：PR #18 / merge commit `1cfaa04c9`，当前 HEAD `07f285ca5` 包含 `semantic`/`extraction`/`curation`、`backend/insgraph` 装配及 `frontend/web/src/v3/pages/graph/`；`frontend/web/src/config/features.ts` 中 `graph: true`。2026-12-05 M8 验收时点该分支尚未合入，本次未重跑 M8。 | 后续按 `docs/plans/2026-12-04-v3-graph-product.md` G6 在当前 main 重跑；并补齐 baseline §12 记录的缺口（图查询 `ReadFilter`/visibility 行级过滤、facts/events 审发、直接实体/关系路由 ACL 等） |
| GraphRAG 问答 | M6 计划明确“不交付：GraphRAG”；`chat` 的 `graph` 模式按 M4 裁决返回 501，`agent` 同 | 另立 GraphRAG 设计；在此之前不把 `graph` 模式标为可用 |
| M7 产品模块（agents/应用/studios/订单/支付/公告/邀请等） | M8 设计 §Ruling 明确“不做……另立设计”；前端开关默认关闭 | 另立产品模块计划；M8 只验收接入层 |

### 7. BLOCKED 清单（外部条件）

| 项 | 缺什么 | 拿到后命令 |
| --- | --- | --- |
| 真实模型（embedding/rerank/chat 质量） | 真实 provider `base_url` 与密钥；当前只跑假模型 | 管理 API 建 provider/profile（或 `deployment/demo/seed-model.mjs` 改指向），然后 `node deployment/demo/acceptance.mjs` 与 `CHUNKS=100000 node deployment/demo/bench.mjs` |
| 扫描件 PDF / OCR | `MINERU_ENDPOINT`（现有实例 GPU `CUDA error`） | `MINERU_ENDPOINT=<url> make demo`，按 `backend/workers/pipeline/tests/README.md` 上传扫描件验收 |
| MySQL 连接器 | `TEST_SOURCE_MYSQL_URL` | `TEST_SOURCE_MYSQL_URL=... pnpm --filter @corekg/source test` |
| 镜像登录/推送 | `registry.yygu.cn` 凭据（当前 401） | `podman login registry.yygu.cn && make docker-push` |
| 100 万 chunk | 更大内存/CPU 的机器 | `CHUNKS=1000000 node deployment/demo/bench.mjs` |
| 实际降级演练 | 无留存旧 V3 镜像 | 按 `deployment/ops/README.md` 的回滚步骤；有旧镜像后在预发执行一次并补记录 |
