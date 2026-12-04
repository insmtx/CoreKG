# M4 问答与会话 — 任务级实施计划

- 状态：已完成（4.1–4.10，2026-12-04）
- 上游计划：`docs/plans/2026-12-04-v3-v2-parity.md` 第八节
- 设计出处：`docs/design/V3_2.6_上下文与问答.md`、`V3_4.1_知识API.md`、`V3_1.7_模型网关.md`
- 依赖：M3（retrieval/context 的检索与证据）、M1（model-gateway、jobs、outbox）、M2（Excel Sheet 查询）
- 技术栈：TypeScript + Singer；PG + pgvector；SSE 流式；不引入第二套队列或缓存

## 目标与边界

在 M3 检索之上交付“会话 → 组 Context → 调模型 → 带引用回答”的完整链路，并对外提供 V2 等价的问答入口。

本期做：

- `chat_sessions`、`chat_messages`、`chat_feedback`、`chat_favorites` 四张表与 `chat` 模块。
- Context 组装：模板、去重、排序、token 预算，`POST /v3/context/resolve`。
- 模型网关流式补全（SSE 透传、fallback、断连取消）。
- 五种模式：`forest`（默认 RAG）、`forest_agent`（有界多轮检索）、`direct`（纯 LLM）、`excel`（表格问答）、`graph`/`agent`（未开放，501）。
- 会话与消息历史、引用快照、点赞/点踩、收藏、重命名、删除。
- OpenAI 兼容 `POST /v3/chat/completions`，`stream=true`。
- 配额/限流沿用 model-gateway 的 429，SSE 场景不伪装成功。

本期不做：graph 真实查询（M6）、自定义 agent（M7）、PDF 内联图片问答、会话分享/协作、消息编辑、跨会话记忆、计费结算、评测平台（M8）。

## 关键裁决（写代码前已定）

1. **2.6 的“不复刻会话模式”被本计划取代**。2.6 保留 Context 的模板/预算/权限语义；V2 对等要求五种模式可用，`graph` 与 `agent` 在 M4 返回 501，M6/M7 接入后打开。理由：用户要求“V2 能力只能多不能少”，且新模式无法替换旧会话语义。
2. **会话可跨多个空间**：`chat_sessions.space_ids bigint[]` 保存本次会话的知识范围。消息表通过父表推导 `space_id`，满足“或可通过父表推导的外键”；权限仍在每次检索时按 `space_ids` + ACL 现算，不缓存。会话表建 `(org_id, user_id, status)` 索引，不建 `(space_id, status)`（无单值 space 可索引），这是对“新表必须带 space_id”的有意例外，已登记本计划。
3. **历史表只追加、不物理删除会话**：删除会话置 `status='deleted'`；消息随会话不可见，不做级联删除。引用快照写入 `chat_messages.citations jsonb`（`references` 是 SQL 保留字），与 `evidences` 表互补，回答生成后不再重算。
4. **流式只加一条链路**：`ModelDriver.chatStream` 为 async generator，`ModelGatewayService.chatStream` 在**首个 delta 之前**允许 fallback；一旦输出 token 不再切换模型，避免半截答案来自两个模型。usage 在流结束时记录一次。
5. **先落库再输出**：收到用户问题先写 `chat_messages(role='user')` 与 `role='assistant', status='streaming'`，再向客户端推 delta；正常结束置 `completed`，客户端断连置 `aborted`，上游失败置 `failed`。未完成消息不会以 `completed` 出现在历史里。
6. **模式实现**：
   - `forest`：retrieval → context（qa 模板）→ chat，引用来自检索证据。
   - `forest_agent`：最多 2 轮补充检索（模型只输出检索查询或最终答案），总模型调用 ≤3，超时即停；引用合并去重。
   - `direct`：不检索，直接 chat；`references=[]`，`degraded=[]`。
   - `excel`：复用 `context` 的 `ExcelQaService`（`/v3/excel/ask` 语义），会话仅存问题与最终答案。
   - `graph`：`501 not_implemented`；`agent`：`501 not_implemented`，错误体带 `capability` 字段，前端据此置灰。
7. **OpenAI 兼容**：`/v3/chat/completions` 是 `forest`/`direct` 的薄适配层，请求字段对齐 OpenAI；响应 `choices[].message.content` 为答案，引用放顶层 `references`。`stream=true` 直接透传 SSE，`data: [DONE]` 结束。API Key 必须来自 tenancy，不接受 body 里的 org。
8. **Context 模板写死**：`qa`、`after_sales` 两个；未知 `task.type` 400，不兜底；`requirements` 只允许收窄到 `passage`；预算整条丢弃不截断，`max_tokens` 默认 8000 / 上限 32000。
9. **配额不重复实现**：model-gateway 已在 `chat` 场景检查 `model_quotas`、`requests_per_minute` 并抛 429；chat 只负责把错误映射成 HTTP/SSE error。SSE 建连前已鉴权、已建消息，失败时回 `failed` 事件并关闭。
10. **引用只出 `public_id`**：会话/消息/引用响应零自增主键；引用字段复用 `RetrievalEvidenceResponse`，另带 `passage_public_id`。跨 org/跨用户的会话 public id 一律 404。

## 数据模型（`database/migrations/v3.0_0011__create_chat.sql`）

| 表 | 关键列 | 说明 |
| --- | --- | --- |
| `chat_sessions` | `id`, `public_id`, `org_id`, `user_id`, `space_ids bigint[]`, `mode varchar(32)`, `title varchar(255)`, `status`, `created_by`, `created_at`, `updated_at` | 会话；`status ∈ active/deleted`；`(org_id, user_id, status, updated_at)` 索引 |
| `chat_messages` | `id`, `public_id`, `org_id`, `session_id`, `role`, `content text`, `status`, `mode`, `model_profile_id`, `citations jsonb`, `degraded text[]`, `tokens_in`, `tokens_out`, `error`, `created_at`, `updated_at` | `role ∈ user/assistant/system`；`status ∈ streaming/completed/aborted/failed`；`(session_id, id)` 索引 |
| `chat_feedback` | `id`, `public_id`, `org_id`, `message_id`, `user_id`, `rating`, `comment`, `created_at` | `rating ∈ like/dislike`；`uk_chat_feedback(message_id, user_id)` |
| `chat_favorites` | `id`, `public_id`, `org_id`, `message_id`, `user_id`, `created_at` | `uk_chat_favorites(message_id, user_id)` |

约束：外键只引用内部 id；`public_id varchar(16)` + 唯一索引；`citations`（不用保留字 `references`）只存已裁剪的引用快照（不含内部 id）。

## 任务

### 4.1 表、领域与仓储

**文件**

- 新增 `database/migrations/v3.0_0011__create_chat.sql`
- 新增 `packages/modules/chat/src/{domain/session.ts,domain/message.ts,application/ports.ts,infrastructure/postgres-chat.repository.ts}`
- 新增 `packages/modules/chat/tests/{schema.integration.test.ts,repository.integration.test.ts}`

**行为**

- 会话：创建（校验 `space_ids` 非空且属于调用者 org）、重命名、置顶暂不做、软删除、列表按 `updated_at desc, id desc`。
- 消息：追加、流式状态机（`streaming → completed|aborted|failed`）、按会话分页（`before_id` + `limit`）。
- 反馈/收藏：同 user 同 message 幂等 upsert；读自己的数据，跨用户 404。
- 仓储方法（签名以内部 id 为准）：
  ```ts
  createSession(input: { orgId: number; userId: number; spaceIds: number[]; mode: ChatMode; title: string }): Promise<ChatSession>;
  listSessions(input: { orgId: number; userId: number; beforeId?: number; limit: number }): Promise<ChatSession[]>;
  findSession(orgId: number, sessionId: number): Promise<ChatSession | undefined>;
  renameSession(orgId: number, userId: number, sessionId: number, title: string): Promise<boolean>;
  deleteSession(orgId: number, userId: number, sessionId: number): Promise<boolean>;
  appendMessage(input: MessageValues): Promise<ChatMessage>;
  updateMessage(orgId: number, messageId: number, patch: MessagePatch): Promise<void>;
  listMessages(input: { orgId: number; sessionId: number; beforeId?: number; limit: number }): Promise<ChatMessage[]>;
  upsertFeedback(...): Promise<Feedback>;
  addFavorite(...): Promise<boolean>; removeFavorite(...): Promise<boolean>; listFavorites(...): Promise<ChatMessage[]>;
  ```

**测试**：迁移建表与索引；软删后列表不可见；跨 org 查询返回空；消息状态非法值被 CHECK 拒绝；收藏重复插入不报错。

**命令**

```bash
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/chat test
```

**提交**：`feat(chat): add sessions and messages storage`

### 4.2 模型网关流式补全

**文件**

- 改 `packages/modules/model-gateway/src/application/{ports.ts,model-gateway-service.ts}`
- 改 `packages/integrations/src/model-gateway/{openai-compatible.ts,types.ts}`
- 改 `packages/modules/model-gateway/tests/*`、`packages/integrations/tests/model-gateway.test.ts`

**签名**

```ts
export interface ChatStreamChunk { delta: string; tokensOut: number | null }
export interface ModelDriver {
  chatStream(input: { baseUrl: string; apiKey: string; model: string; messages: ChatMessage[];
    temperature?: number; maxTokens?: number; signal?: AbortSignal }): AsyncGenerator<ChatStreamChunk>;
}
export class ModelGatewayService {
  chatStream(request: ChatRequest & { signal?: AbortSignal }): AsyncGenerator<ChatStreamChunk>;
}
```

**行为**

- 解析 `text/event-stream`，拼接 `choices[0].delta.content`，忽略空 delta 与 `[DONE]`；非 2xx 抛 `ModelDriverError`。
- fallback 只在未产出任何 delta 前发生；产出后错误直接抛出，由 chat 标记 `failed`。
- `signal` 透传到 fetch；中止时不记录成功，`usage.recordCall` 记 `failed`/`aborted` 不重复。
- 非流式 `chat` 保持不变，现有测试不回归。

**测试**：fake SSE 服务器/驱动返回多段 delta；首 delta 前失败切 fallback；首 delta 后失败不切换；abort 停止读取；usage 只记一次。

**提交**：`feat(model-gateway): add streaming chat`

### 4.3 Context 组装与接口

**文件**

- 新增 `packages/modules/context/src/{domain/templates.ts,application/context-service.ts,interfaces/context.routes.ts}`
- 改 `packages/modules/context/src/{module.ts,index.ts,application/ports.ts,package.json}`
- 新增 `packages/contracts/src/api/context.ts`、重新导出
- 新增 `packages/modules/context/tests/{context-service.test.ts,context-api.test.ts}`

**签名**

```ts
export interface ContextRetrievalPort {
  query(input: RetrievalInput): Promise<RetrievalOutput>;
}
export class ContextService {
  resolve(input: { orgId: number; spaceIds: number[]; subject: AclSubject;
    task: { type: "qa" | "after_sales"; subjects: Array<{ type: string; name: string }>; requirements?: "passage"[] };
    maxTokens?: number }): Promise<ContextPackage>;
}
```

**行为**

- 模板：`qa` 关键词 `文档 知识库`，权重 `0.6*score + 0.4*recency`；`after_sales` 关键词 `售后 产品`，权重 `0.8*score + 0.2*type_match`；新增模板必须带测试。
- 去重 `(type, refId)`；排序权重降序、同分 `refId` 升序；预算按 `tokenCount` 整条跳过；`dropped_items` 如实计数。
- `spaceIds` 由路由层 `SpaceDirectory.resolve` + permission `filterSpaces` 处理；不可见空间丢弃并带 `skipped_spaces`。
- 响应字段对齐 2.6：`items[]`、`total_tokens`、`dropped_items`、`degraded[]`、`trace_id`；item 带 `passage_public_id`、`document_version_public_id`、`evidence[]`。

**测试**：未知 task.type 400；requirements 非法 400；token 预算严格丢弃；去重；排序稳定；无权限空间不进入 items；degraded 透传；响应零数字主键。

**命令**

```bash
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm --filter @corekg/context test
```

**提交**：`feat(context): assemble task context packages`

### 4.4 Chat 服务（非流式森林/直答）

**文件**

- 新增 `packages/modules/chat/src/application/{chat-service.ts,answer-service.ts,prompt.ts}`
- 新增 `packages/modules/chat/src/domain/mode.ts`
- 新增 `packages/modules/chat/tests/{chat-service.test.ts,answer-service.test.ts}`

**行为**

- `createSession` 默认标题取问题前 30 字；未指定 `space_ids` 400。
- `ask`：校验会话属于调用者；写 user message；按 mode 取上下文。
  - `forest`：`ContextService.resolve(qa)` → 拼 system prompt（要求引用 `[n]`）→ `gateway.chat`。
  - `direct`：不检索，引用空。
  - 答案落 assistant message（`completed`），引用快照 = context items 的 evidence + passage public id。
- 模型不可用/超配额：message 置 `failed`，错误原样上抛（429/503），不生成假答案。
- `forest_agent` 在此任务只留接口，4.6 实现。

**测试**：forest 带引用、direct 无引用；会话越权 404；模型失败落 failed 且不再尝试第二次写库；degraded 透传；引用快照可读回。

**提交**：`feat(chat): answer with retrieved context`

### 4.5 SSE 流式接口

**文件**

- 改 `packages/modules/chat/src/interfaces/chat.routes.ts`（新增）
- 改 `packages/modules/chat/src/module.ts`、`index.ts`、`package.json`
- 新增 `packages/contracts/src/api/chat.ts`、重新导出
- 新增 `packages/modules/chat/tests/chat-stream.test.ts`

**接口**

`POST /v3/chat/sessions/:sessionPublicId/messages`（tenancy Bearer）

```json
{"question":"...","mode":"forest","stream":true}
```

SSE 事件：

```
event: message   data: {"message_public_id":"...","role":"assistant","status":"streaming"}
event: delta     data: {"content":"..."}
event: references data: {"items":[...]}
event: done      data: {"message_public_id":"...","status":"completed","usage":{"in":1,"out":2},"degraded":[]}
event: error     data: {"code":"quota_exceeded","message":"...","trace_id":"..."}
```

**行为**

- 请求先落 user + assistant `streaming` 消息，再写 SSE 头；客户端断开通过 `request.raw.on("close")` 触发 `AbortController`，消息置 `aborted`。
- `done` 前必须落库 `completed`；`error` 后置 `failed`，不再发送 `done`。
- 非流式 `stream=false` 复用同一服务，返回普通 JSON。
- `graph`/`agent` 返回 501（body 含 `capability`）。

**测试**：事件顺序；断连不产生 `completed`；上游错误只发 `error`；429 在首字节前返回普通 JSON（不发 SSE）；非流式字段一致。

**提交**：`feat(chat): stream answers over SSE`

### 4.6 模式：Excel、有界 forest_agent

**文件**

- 改 `packages/modules/context/src/{module.ts,index.ts}`（导出 ExcelQaService 供 chat 复用）
- 新增 `packages/modules/chat/src/application/{excel-mode.ts,agent-mode.ts}`
- 新增 `packages/modules/chat/tests/{excel-mode.test.ts,agent-mode.test.ts}`

**行为**

- `excel`：请求带 `sheet_public_ids[]`；委托 `ExcelQaService.ask`；答案引用 Sheet/行号；结果结构与 `/v3/excel/ask` 一致；不调用 `ContextService`。
- `forest_agent`：最多 3 次模型调用。第 1 次输出 `{"action":"search","query":"..."}` 或 `{"action":"answer","content":"..."}`；search 后追加 retrieval（top_k=10）再让模型决定；命中上限或超时强制出答案；引用合并去重；`degraded` 追加 `agent_round_limit`（新增标记）。
- `graph`/`agent`：501，不假装降级。

**测试**：excel 权限/404/空结果；agent 两轮内停止、拒绝非法 JSON 后直接回答、引用去重；graph/agent 501。

**提交**：`feat(chat): add excel and bounded agent modes`

### 4.7 OpenAI 兼容入口

**文件**

- 新增 `packages/modules/chat/src/interfaces/openai.routes.ts`
- 新增 `packages/modules/chat/tests/openai.test.ts`
- 改 `packages/contracts/src/api/chat.ts`

**接口**：`POST /v3/chat/completions`

```json
{"model":"corekg","messages":[{"role":"user","content":"..."}],
 "stream":false,"space_public_ids":["..."],"mode":"forest"}
```

**行为**

- 取最后一条 user 消息；无 `space_public_ids` 时按 `direct` 处理；`stream=true` 输出 `chat.completion.chunk` 形态的 SSE，最后 `data: [DONE]`；引用放在每个 chunk 的 `references`（最后一块）。
- 非流式返回 `{id, object:"chat.completion", choices:[{message:{role:"assistant",content}}], references, degraded, usage, trace_id}`。
- 错误体沿用 4.1 约定；不接受 `org_id`。

**测试**：非流式/流式快照；无 user 消息 400；API Key scope 越权 404；`[DONE]` 恰好一次。

**提交**：`feat(chat): add OpenAI compatible completions`

### 4.8 历史、反馈、收藏与删除

**文件**

- 改 `packages/modules/chat/src/interfaces/chat.routes.ts`、`application/chat-service.ts`
- 新增 `packages/modules/chat/tests/chat-history.test.ts`

**接口**

- `GET /v3/chat/sessions?cursor=&limit=`
- `GET /v3/chat/sessions/:publicId`
- `PATCH /v3/chat/sessions/:publicId` `{title}`
- `DELETE /v3/chat/sessions/:publicId`
- `GET /v3/chat/sessions/:publicId/messages?before_id=&limit=`
- `POST /v3/chat/messages/:publicId/feedback` `{rating, comment?}`
- `POST /v3/chat/messages/:publicId/favorite` / `DELETE .../favorite`
- `GET /v3/chat/favorites`

**行为**：游标分页（`created_at,id` / `before_id`）；删除幂等；反馈可改；收藏列表按 `created_at desc`；所有响应零自增主键；跨用户/跨 org 404。

**测试**：分页无重复/无遗漏；删除后详情 404；反馈重复提交更新；收藏幂等；响应递归无数字 id。

**提交**：`feat(chat): expose history and feedback`

### 4.9 装配、配额与健康

**文件**

- 改 `backend/corekg/src/modules.ts`、`package.json`
- 改 `packages/framework/src/http/server.ts`（如需要，SSE flush 辅助）
- 新增 `packages/modules/chat/tests/chat-api.test.ts`

**行为**

- 装配：chat 依赖 retrieval（ContextService）、model-gateway（chat/chatStream）、context（Excel）、tenancy（authenticator/SpaceDirectory）、permission（authorizer）。
- 配额：429 从 gateway 透传；SSE 建连前失败返回普通 429；建连后失败发 `error`。
- `/healthz` 增加 `chat: {streaming:true}` 只读标记，不做上游探测（避免外部依赖拖垮健康检查）。
- 内部/外部路由只在 `DATABASE_URL` 存在时注册。

**测试**：无 Bearer 401；配额 429；健康字段；模块关闭时不注册路由。

**提交**：`feat(chat): wire chat into the service`

### 4.10 验收与文档

**动作**

- 跑验收矩阵，写入本文件“验收记录”。
- 回写设计：2.6 的“不复刻模式”改由本计划裁决；`V3_4.1_知识API.md` 路由表补 `/v3/chat/*` 与 `/v3/context/resolve` 状态；`V3_2.6` 补流式与消息状态机。
- 更新 `docs/plans/2026-12-04-v3-v2-parity.md` M4 勾选与 `decisions/2026-12-04-v3-baseline.md` §10。
- 真实模型凭据缺失时，用 fake gateway 验证流程，真实上游调用记 skip。

**命令**

```bash
pnpm lint
pnpm typecheck
TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3 pnpm test --force
pnpm build
```

**提交**：`docs(m4): record chat and context acceptance`

## 验收矩阵

| 验收项 | 证明 |
| --- | --- |
| 会话列表/详情/流式消息/引用/收藏/点赞/重命名/删除 | 4.5、4.8 路由测试 |
| 答案带出处且可回溯版本 | forest 用例断言 `references[].passage_public_id` / `document_version_public_id` |
| 五种模式按开关可用 | forest/direct/excel/forest_agent 用例；graph/agent 501 |
| OpenAI 兼容流式 | 4.7 SSE 快照与 `[DONE]` |
| 无权限内容不进入 Context | context-service 用例 |
| 预算严格生效 | 4.3 预算用例 |
| 超限 429 | 4.9 配额用例 |
| 断连不泄漏未完成消息 | 4.5 abort 用例，历史只出现 `aborted` |
| 响应零自增主键 | 各路由递归断言 |
| 普通 `pnpm test` 不依赖本机数据 | DB 用例用 `TEST_DATABASE_URL` 守卫 |

## 风险与已知限制

- 真实 Embedding/Rerank/Chat 凭据缺失时只验证到 fake 层；上游真实 SSE 兼容性（不同厂商的 `delta` 结构）未验证。
- 会话跨空间用数组存储，无法建 `(space_id,status)` 索引；权限靠每次检索现算，查询量级为单用户会话列表，可接受。
- `forest_agent` 是固定轮次 ReAct，不是通用规划器；超轮次直接回答并标 `agent_round_limit`。
- 引用快照只在生成时写入，后续文档重新索引不会更新旧答案的引用；这是快照语义，不是缺陷。
- OpenAI 兼容层不做 tool calls、多模态与 logprobs；V2 也未支持，超出本期。
- 流式回答的 token 统计只取上游 `usage.completion_tokens`；缺失时为 0，未做字符估算，`usage` 按 0 上报。

## 验收记录（2026-12-04）

环境：本机 PG 17 + pgvector 0.8.2；`TEST_DATABASE_URL=postgres://corekg:123456@127.0.0.1:5434/corekg_v3`。

命令与结果：

```text
pnpm lint        # 通过
pnpm typecheck   # 30/30 workspace 任务通过
pnpm test --force (TEST_DATABASE_URL 已设)  # 30/30 任务通过
  @corekg/chat           41 tests（10 files，含 DB schema/repository）
  @corekg/context        20 tests
  @corekg/retrieval      27 tests
  @corekg/passage        33 tests
  @corekg/model-gateway  35 tests
  @corekg/integrations   31 passed / 2 skipped（外部对象存储未起）
pnpm build       # 30/30 workspace 任务通过
```

对应验收矩阵：

| 验收项 | 实测 |
| --- | --- |
| 会话/消息/引用/收藏/点赞/重命名/删除 | `chat-history.test.ts`、`chat-stream.test.ts`；分页游标用 `public_id`，重复删除 204、详情 404 |
| 答案带出处且可回溯版本 | `chat-service.test.ts` / `answer-service.test.ts` 断言 `references[].ref_public_id`、`document_version_public_id` |
| 模式开关 | forest/direct/excel/forest_agent 通过；`graph`/`agent` 501（`capability` 字段） |
| OpenAI 兼容流式 | `openai.test.ts`：3 个 chunk、引用在末块、`[DONE]` 恰好一次 |
| 无权限内容不进 Context | context 路由与 service 用例；excel sheet 越界 404 |
| 预算严格生效 | 整条跳过 + `dropped_items` 计数用例 |
| 超限 429 | `chat-stream.test.ts` 首字节前返回普通 JSON 429；首字节后发 `error` 事件 |
| 断连不泄漏未完成消息 | abort 用例：无 `done`，消息落 `aborted` |
| 零自增主键 | 会话/消息/反馈响应断言不含 `"id":` |
| 普通 `pnpm test` 不依赖本机数据 | DB 用例 `skipIf(!TEST_DATABASE_URL)`；`turbo.json` 声明 `globalEnv` 以透传测试库地址 |

已知偏差：

- 流式 `tokens_in` 为 0（网关流不返回 prompt tokens）；`tokens_out` 取上游 usage。
- Excel 与 `forest_agent` 非增量：先算完整答案，再发一个 `delta`，事件契约与其他模式一致。
- 真实模型/对象存储/MinerU 未配置，上游真实 SSE 兼容性仍属外部跳过项。
