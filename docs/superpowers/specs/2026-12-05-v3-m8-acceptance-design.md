# M8 验收与部署设计

- 日期：2026-12-05
- 范围：`docs/plans/2026-12-04-v3-v2-parity.md` §十二 M8
- 状态：待批准

## 为什么做

M1–M7 的代码已按里程碑交付，但还没有一次可重复的证明：compose 起不了业务服务，`make docker-build` 缺 worker 镜像，网关把图谱请求也转给了 corekg，全链路验收依赖真实模型与 MinerU，当前都拿不到。M8 要把“能跑、能验、能回滚”变成一条命令和一份报告，而不是口头结论。

## 目标

1. **一键起栈**：一条命令拉起 PG(pgvector)、MinIO、corekg、insgraph、TS worker、pipeline、web；ES/NATS/Redis 仍是可选 profile。
2. **离线全链路演示**：登录 → 建空间 → 上传 md → 解析 → 检索 → 带引用问答(SSE) → 证据 → MCP；图谱接口在权限过滤下可达。
3. **安全负向矩阵**：跨空间、显式 deny、API Key 越 scope、软删、图节点、证据，每条有测试或明确缺口。
4. **压测报告**：检索 `EXPLAIN`、N 条 chunk 召回、SSE 并发、429 限流；记录实跑规模。
5. **运维文档**：快速开始、环境变量全表、备份/恢复/回滚、旧接口与旧页面下线清单。
6. **诚实标记**：凡缺外部条件（真实模型、MinerU、仓库登录）的验收项标 `BLOCKED`，附复现命令与所需条件。

## 非目标

- 不伪造生产验收；不把假模型结果写成真实模型结论。
- 不做 agents/应用/订单/支付等产品模块（另立设计）。
- 不做 K8s/Helm、多集群、跨云。
- 不迁 V2 数据。

## 方案

### 部署

- 新增 `deployment/build/worker.Dockerfile`（TS worker，`JOB_QUEUES` 选队列）；`make docker-build`/`docker-push` 增加 worker 与 pipeline 两个镜像。
- `deployment/env/docker-compose.yml` 增加 `corekg`、`insgraph`、`worker`、`pipeline`、`web`，并带 `build:`；`make up` 起生产栈，`make demo` 起带假模型的演示栈。corekg/insgraph/web 用 `/healthz` 健康检查；worker 与 pipeline 没有 HTTP 端口，只等 PostgreSQL healthy。
- 迁移与 seed 继续由服务启动执行（现有行为），不新增 migrate 命令。
- 修 `deployment/build/nginx.conf`：insgraph 实际挂载的全部前缀（graph、facts、entities、relations、events、resolutions、reviews、extractions、publish 等）转发到 `insgraph`，`/v3/entities` 不带尾斜杠；其余转 `corekg`。
- 只想起中间件的开发者用显式服务名（`up -d postgres minio`），文档写清。

### 离线演示

- 新目录 `deployment/demo/`：
  - `fake-model.mjs`：零依赖 Node HTTP 服务，实现 OpenAI 兼容 `/v1/embeddings`、`/v1/rerank`、`/v1/chat/completions`（含 SSE 流）。向量确定且维度可配，聊天输出固定句子并带 citation 结构。
  - `docker-compose.demo.yml`：在基础 compose 上追加 `fake-model`，模型地址指向它。
  - `.env.demo.example`：bootstrap 账号、模型加密 Key、假模型地址、旧接口开关。
  - `seed-model.mjs`：登录引导管理员，走 `/v3/models/providers` 与 `/v3/models/profiles` 建假 provider 和 embedding/qa/rerank 三个 profile；不新增启动期播种代码。
  - `acceptance.mjs`：单入口，逐步断言，输出 JSON + 人读表格，任一失败非零退出。
- `make demo`：构建镜像、起栈、等健康、`seed-model.mjs`，一条命令到可验收状态。
- 验收脚本只用 `fetch`，不引依赖；通过公开 HTTP 边界验收，不 mock 内部模块。
- 解析走 pipeline 的 `plaintext` parser（md/txt 不需要 MinerU）；扫描件 PDF 标 `BLOCKED (MINERU_ENDPOINT)`。
- 端口避开 V2：web 暴露 `8088`，corekg/insgraph 只在 compose 网络内。
- 图谱验收只证“权限过滤下可达、无泄漏”；抽取→发布→查询闭环引用 M6 集成测试，不重复造。

### 安全负向

- 先盘点 `packages/modules/*/tests` 现有负向断言，汇总成矩阵；只补缺失项，不重写已有测试。
- 已覆盖：显式 deny、跨空间读、API Key scope、软删、图节点、证据不可读、secret 脱敏。
- 缺的补上：`UPLOAD_MAX_BYTES` 超限 413、模型 provider `base_url` 非 http(s) 拒绝。
- SSRF：provider 地址仅管理员可写；新增可选 `MODEL_PROVIDER_HOST_ALLOWLIST`（逗号分隔 host），设置后 `base_url` 必须命中，demo 配成 `fake-model`。未设置时保持现状，文档标注生产建议开启。
- 密钥脱敏：断言日志/错误响应不含 `api_key`、`secret_ref` 原值（已有测试，纳入矩阵即可）。

### 性能

- `deployment/demo/bench.mjs`：检索 `EXPLAIN (ANALYZE, BUFFERS)`、N 条 chunk 召回 P95、SSE 并发、限流 429。
- PASS 判据：检索 P95 ≤ 2s（部署文档容量基线）；`EXPLAIN` 命中索引、无 chunks 全表扫描；限流必须 429 且带 `retry-after`。SSE 并发只记录成功率与耗时，不设阈值。
- 本机按资源实跑较小 N（如 10 万），100 万给参数与运行说明；报告写实跑值，不写推测值。

### 缺陷处理

- 验收中发现的真实缺陷（非外部依赖缺失）**一律在 M8 修复并重跑**，不留给原里程碑。
- 修复遵守既有分层与模块边界；跨里程碑接口变更先改 `packages/contracts` 与设计文档。
- 外部依赖缺失的项标 `BLOCKED`，不算缺陷。

### 文档

- 根 `README.md` 增加 V3 快速开始与验证命令（V2 介绍保留但明确标注）。
- `deployment/env/README.md` 补环境变量全表与 demo 用法。
- 新增 `deployment/ops/README.md`：备份/恢复、回滚（镜像 + Expand/Contract）、健康检查与常见故障。
- 下线清单写在 `docs/design/V3_4.3_旧接口适配.md` 与 `frontend/web/src/config/features.ts` 对应位置，并在验收报告里链接。

## 验收报告

`docs/plans/2026-12-05-v3-m8-acceptance.md` 记录：以 parity 计划 M1–M7 的里程碑出口标准为顶层矩阵，逐条链到各里程碑自己的验收记录，再补 M8 新增项；每条给执行命令与结果（PASS / BLOCKED / FAIL + 证据路径）。`BLOCKED` 必须写清缺什么、拿到后怎么跑。

## 决策

- **用假模型而不是 mock 模块**：验收的是 HTTP 契约与部署装配，mock 内部模块证明不了这些。
- **假模型走管理员 API 注册**：由 `seed-model.mjs` 建 provider/profile，不新增启动期环境变量播种。
- **compose 默认含应用服务**：M8 的出口标准是“一键起”；只起中间件的用法改为显式服务名。
- **图谱只验可达与权限**：抽取闭环已有 M6 集成测试，重复验收成本高、收益低。
- **回滚只给可执行步骤与脚本**：无留存旧 V3 镜像、仓库登录受阻，实际降级演练标 `BLOCKED`。
- **缺陷全部就地修**：M8 同时承担修复与重跑，范围以验收暴露的问题为限。
- **镜像仍走 `registry.yygu.cn`**：不引入第二套镜像源；登录与推送标 `BLOCKED`。

## 风险

- 本机无 compose provider：用 `podman` 网络手动起栈验证同一 compose 语义，或安装 podman-compose；文档同时给 `docker compose` 路径。
- 100 万 chunk 向量占数 GB，可能只跑较小规模；报告如实记录。
- 假模型行为与真实模型存在差异；所有依赖真实质量的结论一律 `BLOCKED`。
- 应用服务进 compose 后，本地开发端口与镜像构建顺序需同步更新文档，避免旧命令失效。
