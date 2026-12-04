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
