# V3 实施计划（TypeScript + Singer，知识库 v1）

> 日期：2026-12-04
> 范围：知识库主链路（M1 地基 + M2 文档/检索 + 4.1/4.3/4.4 + 5.2–5.4），**不含知识图谱（3.x）、MCP/SDK（4.2）、Agent 生态**；图谱见 `docs/plans/2026-12-04-v3-knowledge-graph.md`。
> 技术栈：TypeScript + Singer Framework，按根 `AGENTS.md` 与 `docs/V3_SingerFramework规范.md` 执行。
> 取代：`docs/plans/2026-12-02-v3-refactor.md`（Go/GORM 版，已标历史）与 `docs/plans/2026-12-02-v3-knowledge-todo.md`（已废弃）中的步骤。**旧文档只作行为参考，不照抄。**
> 范围决定：V3 按新项目起步，**不做存量迁移**（不迁 `companies/users/forest_file`、不迁 ES chunk、不回填旧表）。5.1 迁移方案删除。

## 一、批次与依赖

编号是文档顺序；执行按依赖，同一批次可并行。

| 批次 | 条目 | 说明 |
| --- | --- | --- |
| A 地基 | 1 → 2 → 3 → 3.1 → 4 → 5 → 6 | 1、2 先落；3 落库后 3.1 与 4 才有主体与空间可判；5、6 只依赖 2 |
| B 入库 | 7 → 8 / 9（并行）→ 10 | 8 依赖 7 的 `documents`；9 只依赖 7；10 依赖 9 与 6 |
| C 消费 | 11 → 12 → 13 | 12、13 依赖 11 |
| D 接入 | 14、15 | 依赖 13 |
| E 运营 | 16、17 | 依赖 11、13 |

跨条固定检查：

- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全过才算完成。
- 新表带 `org_id`、`space_id`（或可推导父外键）、`(space_id, status)` 索引、`public_id` + `uk_*_public_id`。
- SQL 脚本 `database/migrations/v3.0_0001__*.sql`，只增不改；V3 独立 database，不需要与 V2 编号避让。
- `public_id` 只出现在 HTTP/MCP/SDK 边界；域服务签名只收 `bigint` 内部 ID。
- 共享 PG 实例；V3 用独立 database `corekg_v3`。ES / NATS 命名空间 `ke_v3_`、`v3.` 只在后置适配器启用时使用。
- 公共能力只进 `packages/framework` / `packages/integrations`；业务只进 `packages/modules/<domain>`。

## 二、工作项

### 第 1 条 工程骨架与工具链

**目标**：把已存在的 monorepo 骨架补成可长期开发的基线：依赖边界可检查、模块模板可复制、CI 本地可复现。

**依赖**：无。

**产出**

- `packages/framework/src/`：`config`（Zod 校验）、`http`（Fastify 装配）、`logging`（Pino）、`context`（AsyncLocalStorage 的 trace/身份）、`db`（Kysely + 事务）、`db/migrate`（启动自动迁移）、`id`（12 位 base62 生成/校验）。
- `packages/contracts/src/`：`api/`、`events/`、`errors.ts`、`pagination.ts`。
- `eslint.config.*`：`eslint-plugin-boundaries` 规则，禁止 `domain → infrastructure/interfaces`、跨模块深层导入。
- `backend/corekg/src/modules.ts`、`backend/insgraph/src/modules.ts`：模块注册表与 `modules.enabled` 开关骨架。
- 根 `Makefile`、`.github/workflows/ci.yml`（lint/typecheck/test/build）。

**接口 / 契约**

- `createId(): string`、`isPublicId(s: string): boolean`。
- `withTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>`。
- `migrate(): Promise<void>`：advisory lock + `v3_schema_migrations(version, checksum, applied_at)`，按文件名顺序执行缺失的 `v3.*.sql`；checksum 不一致失败。服务启动、监听前自动调用；没有独立 CLI 命令。
- 模块模板：`packages/modules/<domain>/src/{domain,application,infrastructure,interfaces}/` + `src/index.ts` 公开边界。

**验收**

- [ ] `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全绿。
- [ ] 故意写一条 `domain` 反向 import `infrastructure` 的文件会被 ESLint 拦截。
- [ ] `backend/corekg` 能在 `modules.enabled=[]` 时启动并响应 `/healthz`。
- [ ] 空库启动自动建 `v3_schema_migrations` 并执行全部 `v3.*.sql`；二次启动不重复执行。
- [ ] 改动已应用脚本的 checksum 后启动失败，错误信息带脚本名。

**不做**：不引 Nx/Turborepo 以外的新构建系统。代码生成器延后到第二个业务包之前，先复用 `packages/modules/template`。

---

### 第 2 条 领域契约与 ID 边界

**目标**：冻结跨模块共享的基础类型与 ID 约定，后续所有模块只按此实现。

**依赖**：第 1 条。

**产出**

- `packages/contracts/src/api/`：`PublicId`、`CursorPage<T>`、`ApiError`、统一错误码。
- `packages/shared/src/`：`Id = number`、`Visibility`、`AclAction`、`ResourceType`、`SubjectType`。
- `packages/framework/src/id/`：生成、校验、唯一冲突重试 3 次。
- `docs/design/V3_1.1_身份与租户.md`、`V3_1.2_空间与组织.md`、`V3_1.4_证据与溯源.md` 的冻结清单作为契约来源。

**接口 / 契约**

```ts
type Visibility = { orgId: number; spaceId: number; visibility: 'space' | 'restricted'; aclRead: number[]; truncated: boolean }
type ApiError = { code: string; message: string; trace_id: string; details?: Record<string, unknown> }
type CursorPage<T> = { items: T[]; nextCursor: string | null }
```

- 对外只出 `public_id`；内部事件、外键、缓存 key 全用 `bigint`。
- 错误码固定：`invalid_argument 400`、`unauthenticated 401`、`permission_denied 403`、`not_found 404`、`conflict 409`、`rate_limited 429`、`not_implemented 501`、`degraded 200`。
- 时间 RFC3339；每个响应带 `trace_id` 并回写 `X-Trace-Id`。

**验收**

- [ ] `createId()` 生成的 ID 唯一、12 位、可被 `isPublicId` 识别；冲突重试有单测。
- [ ] 契约测试断言：任何 `/v3` 响应 JSON 不出现内部自增主键。
- [ ] `Visibility` 在 `packages/shared` 只有一份定义，模块不得各自复制。

**不做**：不做多语言 ID 方案；不做雪花 ID。

---

### 第 3 条 身份、空间与审计

**目标**：落 `Organization → Workspace → Knowledge Space` 与用户/Key/审计表，作为隔离与授权边界。V3 新项目，**直接建新表，不映射 V2 `companies/forest`**。

**依赖**：第 2 条。

**产出**

- `database/migrations/v3.0_0001__create_core.sql`：`organizations`、`users`、`api_keys`、`knowledge_workspaces`、`knowledge_spaces`、`space_grants`、`audit_logs`。
- `packages/modules/tenancy/`：用户、org、API Key、`whoami` / `introspect`，以及 org → workspace → space 三级归属与成员。
- `audit_logs` 表本批建；`audit` 包与查询接口后置到第 7 条接入审计时（模块索引定 v1 可后置）。
- `backend/corekg/src/modules.ts` 装配。

**接口 / 契约**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/internal/v3/identity/whoami` | user/org/roles/spaces |
| POST | `/internal/v3/identity/introspect` | 服务间校验 token |
| GET | `/internal/v3/identity/members` | 组织成员分页 |
| POST/GET | `/v3/workspaces` | 创建/列表 |
| POST/GET | `/v3/spaces` | 创建/列表 |
| POST | `/v3/spaces/{id}/members` | 写第 4 条的 `role_bindings`（权限表落地后启用） |
| POST | `/v3/spaces/{id}/grants` | 跨空间授权 |
| GET | `/v3/audit-logs`、`/v3/audit-logs/{id}` | 审计查询 |

- `api_key_scopes(key_id, space_id, action)` 唯一 `uk_api_key_scopes(key_id, space_id, action)`。
- `knowledge_spaces` 不带 `forest_id`：新项目没有兼容列。
- 空间归档 `status='archived'`，检索默认排除。
- `audit_logs` 只追加；破坏性操作的审计与业务写同事务。

**验收**

- [ ] 每个 org 自动有一个 `name='default'` workspace。
- [ ] 成员的增删改只写 `role_bindings`，不存在第二张成员表。
- [ ] 删除文档/切换版本能查到审计记录（接入点在第 7 条）。

**不做**：不自建 OAuth Server；不做组织/空间迁移工具。

---

### 第 3.1 条 账号与登录

**目标**：按 V2 行为重写登录与初始化，落地多组织身份（UIN）、成员、部门、员工档案、登录配置与 V2 兼容令牌。身份表是第 4 条权限判定与后续所有业务的主体来源。

**依赖**：第 2 条（契约）、第 3 条（org/workspace/space）。

**产出**

- `database/migrations/v3.0_0002__create_auth.sql`：`users`/`api_keys` 调整 + `user_identifications`、`employees`、`departments`、`employee_departments`、`external_identities`、`jwt_settings`、`login_settings`、`integration_settings`、`refresh_tokens`、`verification_codes`、`auth_attempts`、`pending_registrations`、`oauth_states`、`cli_auth_sessions`。
- `packages/modules/tenancy/`：登录、初始化、成员、部门、员工档案、登录配置、API Key、whoami/introspect。
- `packages/integrations/`：阿里云短信、SMTP、微信 OAuth、GitHub OAuth 适配器；实现 `tenancy` 声明的 Port。
- `backend/corekg/src/modules.ts`：注入 integrations 适配器。
- `frontend/web/`：React + 路由的登录参数管理页。
- 完整设计以 `docs/design/V3_1.1_身份与租户.md` 为准。

**接口 / 契约**

- 公开：`/v3/auth/settings`、`/v3/auth/login/{password,email-code,phone-code,oauth/:provider}`、`/v3/auth/register`、`/v3/auth/register/oauth`、`/v3/auth/choose-uin`、`/v3/auth/password/reset/{request,confirm}`、`/v3/auth/cli/{start,poll}`、`/v3/bootstrap/{status}`。
- 登录后：`/v3/auth/{me,logout,password/change,uins,switch}`、`/v3/api-keys`、`/v3/members`、`/v3/departments`。
- 管理：`/v3/admin/{login-settings,jwt-settings,integrations}`。
- 服务间：`/internal/v3/identity/{whoami,introspect}`、`/internal/v3/auth/obo-token`（要求 HMAC）。
- 令牌：HS256，claims `c/t/e/i/a/l` + 标准 `iat/exp`；refresh 16 位 / 5 分钟；无吊销。
- 错误码沿用第 2 条，新增 `conflict 409`。

详细任务拆解与测试步骤见 `docs/plans/2026-12-04-v3-account-login.md`。

**验收**

- [x] env 种子与空库 Web 向导均可初始化；重复调用不重复建 org。
- [x] 密码、邮箱码、短信码、微信、GitHub、CLI 设备码、OBO 在配置齐全时可用；缺配置返回 501（真实 provider 需配置后联调，测试用 fake 端口）。
- [x] 多组织登录返回 UIN 列表，`choose-uin` 与 `switch` 正确换 UIN。
- [x] JWT 可被 V2 网关按 `c/t/e/i/l/a` 解析；标准网关按 `exp` 拒绝过期。
- [x] 自助注册建 org + admin + 默认 workspace；成员/部门/档案可用；跨 org 404。
- [x] 无默认密码；登录失败不泄露用户是否存在；限流与验证码冷却生效。
- [x] 管理页可配置登录方式、标题/logo/app_id、JWT 过期与 provider 密钥。

**不做**：客户/销售、配额、公众号/企微消息回调、外部 OAuth token 绑定、SSO/OIDC、V2 数据迁移、Redis、令牌吊销。

---

### 第 4 条 权限模型与下推

**目标**：用 RBAC + 资源 ACL 覆盖文档读取、检索、Context、证据返回，产出存储无关的 `Visibility` 契约。

**依赖**：第 3 条（主体与空间）、第 2 条（契约）。

**产出**

- `database/migrations/v3.0_0002__create_authz.sql`：`roles`、`role_permissions`、`role_bindings`、`resource_acl`、`policy_rules`、`api_key_scopes`。
- `packages/modules/permission/`：`Check`、`VisibleIDs`、`ExpandSubject`。
- `packages/shared` 的 `Visibility` 由本模块产出，各后端适配器消费。
- 完整表结构与判定规则以 `docs/design/V3_1.3_权限.md` 为准。

**接口 / 契约**

```ts
Check(subject: Subject, resource: ResourceRef, action: AclAction): Promise<Decision>
VisibleIDs(subject: Subject, spaceIds: number[], action: AclAction, resourceType: ResourceType): Promise<VisibleSet>
```

- 判定真源只有 PG：`role_bindings` + `resource_acl` + `api_key_scopes`。
- 优先级：显式 `deny` > 显式 `allow` > 角色 allow > 默认拒绝。
- 跨空间默认拒绝；`space_grants` 只扩大可见 space 集合，不复制 ACL。
- 单文档主体 > 1000 时 `Visibility.truncated=true`，检索侧必须回退 `VisibleIDs`。
- 检索/图/计数一律下推，**先取后滤视为缺陷**。

**验收**

- [ ] 单测覆盖：无授权拒绝、显式 deny 压过 allow、跨空间拒绝、Key 越 scope 拒绝。
- [ ] 只在 PG 上（不启 ES / 图）判定与过滤完全可用。
- [ ] `Check` 与 `VisibleIDs` 各一条 SQL，压测 < 1ms 后再决定是否加缓存。
- [ ] 第 7/10/11/12/13 条每个接入点各带一条负向测试。

**不做**：不引 OPA/Casbin；不做策略 DSL 编辑器；不做缓存（先测）。

---

### 第 5 条 任务与事件基础设施

**目标**：一套以 PG 为准的异步执行与 Outbox 事件能力，不依赖 NATS。

**依赖**：第 3 条（trace/身份）、第 2 条。

**产出**

- `database/migrations/v3.0_0003__create_jobs_events.sql`：`jobs`、`outbox_events`、`event_consumer_inbox`。
- `packages/framework/src/jobs/`：提交、领取、心跳/租约、重试、取消、死信；DB 队列适配在 `packages/integrations`。
- `packages/framework/src/event-bus/`：Outbox Publisher（200ms 轮询、租约认领）、进程内消费者、`event_consumer_inbox` 重放。
- `packages/contracts/src/events/`：事件信封与类型清单。

**接口 / 契约**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/internal/v3/jobs` | 提交（带幂等键） |
| GET | `/internal/v3/jobs/{id}` | 状态/进度 |
| POST | `/internal/v3/jobs/{id}/cancel` | 协作式取消 |
| GET | `/internal/v3/jobs/dead-letters` | 死信列表 |

- 状态机：`pending → running → succeeded | failed → retrying → dead_letter`，允许 `canceled`。
- 队列：`parse / index / extract / source_sync`；各自并发上限与超时（解析 30min、索引 10min、同步 30min）。ES / 图投影适配器启用后再加 `project`。
- 领取：`SELECT ... FOR UPDATE SKIP LOCKED`；租约超时回收。
- 事件信封：`event_id, event_type, event_version, aggregate_id, aggregate_version, org_id, space_id, occurred_at, trace_id, payload`。
- 事件类型唯一权威清单见 `docs/design/V3_1.6_事件.md`；只允许新增可选字段，删改语义必须升 `event_version`。每个事件在 `packages/contracts/src/events/` 有 Zod schema + 样例，生产端写 outbox 前校验，消费端解析失败进死信。
- 消费者按 `aggregate_id + aggregate_version` 幂等 upsert，不建去重表。

**验收**

- [ ] 同一幂等键重复提交只产生一个任务。
- [ ] 清单里每个事件都有 Zod schema 与样例，缺一个验收不过。
- [ ] Worker 崩溃后任务被回收重试，且不重复写数据。
- [ ] 业务提交成功但事件未发出时，重启后能补发。
- [ ] 重复投递不产生重复投影；乱序旧版本被丢弃。
- [ ] 不启 NATS 全链路可跑；NATS 驱动只留接口。

**不做**：不引 Temporal/Airflow；不做跨区域事件复制；不做 job 步骤断点。

---

### 第 6 条 模型网关

**目标**：统一 Chat / Embedding / Rerank 的接入、选路、维度校验、重试与调用日志。

**依赖**：第 2 条。

**产出**

- `database/migrations/v3.0_0004__create_model_gateway.sql`：`model_providers`、`model_profiles`、`model_calls`。
- `packages/modules/model-gateway/`：`Chat`、`Embed`、`Rerank`、场景选路、主备降级。
- `packages/integrations/model-gateway/`：OpenAI 兼容 driver。
- `secret_ref` 只存环境变量名/配置 key，不落明文。

**接口 / 契约**

```ts
Chat(req: ChatRequest): Promise<ChatResult>
Embed(req: { profileId: number; texts: string[] }): Promise<{ vectors: number[][]; failedIndices: number[] }>
Rerank(req: { profileId: number; query: string; documents: string[]; topN: number }): Promise<RankedResult>
```

- `model_profiles(org_id, scene) WHERE is_primary` 部分唯一；换模型 = 新增 `version` 行。
- Embedding 单批 ≤64 条，失败按条重试一次。
- `dimensions` 与 profile 不一致直接 400，不允许写坏索引。

**验收**

- [ ] 所有调用可在 `model_calls` 追溯模型、场景、耗时、token、fallback、trace。
- [ ] 维度不匹配被拒绝。
- [ ] 主 profile 超时/5xx 自动切备并标记。

**不做**：不做模型微调与推理部署；不做 HTTP 包装（第 13 条挂路由）。

---

### 第 7 条 文档与版本

**目标**：文档、版本、目录树的唯一真源；版本切换与删除语义可追溯。

**依赖**：第 3 条（space）、第 2 条。

**产出**

- `database/migrations/v3.0_0005__create_documents.sql`：`documents`、`document_versions`、`document_nodes`、`evidences`、`evidence_links`。
- `packages/modules/document/`：创建、版本上传、`SwitchCurrent`、软删、`Purge`。
- `packages/modules/evidence/`：写入、失效（`content_hash` 去重与每日校验在第 10 条补齐）。
- 对象存储写入走 `packages/integrations/object-storage`。

**接口 / 契约**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v3/documents` | 创建（上传后） |
| GET | `/v3/documents/{id}` | 详情含版本列表 |
| GET | `/v3/documents/{id}/versions` | 版本列表 |
| POST | `/v3/documents/{id}/versions` | 上传新版本 |
| DELETE | `/v3/documents/{id}` | 软删除 |
| POST | `/v3/documents/{id}/purge` | 彻底删除（管理员 + reason） |
| GET | `/v3/documents/tree` | 目录树 |
| POST | `/v3/nodes` | 建目录节点 |
| PATCH/DELETE | `/v3/nodes/{id}` | 改名/移动、软删 |

- 上传不设大小上限、不做 mime 白名单；不支持的类型由第 9 条解析器明确失败。

- `documents.status: active/deleted`；`document_versions.parse_status: uploaded→parsing→parsed|failed`；`index_status: pending→indexing→indexed|failed`。
- `uk_document_versions_hash(document_id, content_hash)`：同内容不产生第二版本。
- `documents.current_version_id` 不加外键，由 `SwitchCurrent` 维护。
- 新版本索引成功后才切换；切换同事务发 `index.switched`。
- 软删同事务把 `evidences` 置 `invalid` 并发 `document.deleted`；`Purge` 顺序 `evidence_links → evidences → document_versions → document_nodes → documents`。
- 读路径必须自带 `status='active'`，不依赖索引清理。

**验收**

- [ ] 重复上传同 hash 返回已有版本（`created=false`）。
- [ ] 目录树接口能建/改名/移动节点，移动不改文档归属。
- [ ] 未索引的新版本不会成为 current；切换后旧版本 `superseded` 且检索不命中。
- [ ] 软删后证据全部 `invalid`，读取返回 `not_found`。
- [ ] `Purge` 24h 内被拒，`force` 必带原因，审计可查。

**不做**：不做在线协同编辑与文档锁；不做回收站恢复；不做对象存储清理（只记账）。

---

### 第 8 条 数据源

**目标**：六类来源统一经 `sources` 进入文档链路，同步状态可追溯。V3 首次纳入独立 Source 模块。

**依赖**：第 7 条（`documents`）、第 5 条（`source_sync` 队列）、第 3 条（space）。

**产出**

- `database/migrations/v3.0_0006__create_sources.sql`：`sources`、`source_versions`、`sync_records`、`source_cursors`。
- `packages/modules/source/`：来源 CRUD、同步编排、增量游标、去重。
- `packages/integrations/source-connectors/`：`file`、`web`、`database`、`business_record`、`api`、`manual` 六个适配器。
- 前端上传入口改为创建 `file` source（或直接建 document，`source_id` 可空）。

**接口 / 契约**

```ts
interface SourceConnector {
  readonly type: SourceType
  validateConfig(config: unknown): void
  list(input: { config: unknown; cursor: unknown; limit: number }):
    Promise<{ items: ExternalItem[]; nextCursor: unknown; exhausted: boolean }>
  fetch(item: ExternalItem): Promise<{ bytes: Buffer; mime: string; revision?: string }>
}

type ExternalItem = { externalId: string; title: string; revision?: string; deleted?: boolean }
```

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST/GET | `/v3/sources` | 创建/列表 |
| GET/PATCH/DELETE | `/v3/sources/{id}` | 详情/修改/删除 |
| POST | `/v3/sources/{id}/sync` | 手动同步，返回 job |
| GET | `/v3/sources/{id}/records` | 同步记录 |

六类来源的本期实现：

| `source_type` | v1 行为 | 凭据 |
| --- | --- | --- |
| `file` | 上传文件，直接生成 document | 无 |
| `web` | 只抓单页与同域一层（`max_depth` 最大 1），存原始 HTML；不做整站与登录后页面 | 可选 Cookie/Header（`secret_ref`） |
| `database` | 只支持 PostgreSQL / MySQL 只读账号，按表/行映射成文档；支持游标增量 | `secret_ref` |
| `business_record` | 通用 HTTP JSON 映射（不绑定具体业务系统），一条记录一个文档版本 | 服务 token（`secret_ref`） |
| `api` | 通用 HTTP JSON 拉取，按路径映射文档字段；鉴权只支持 Bearer / Basic | `secret_ref` |
| `manual` | 人工录入标题 + 正文，直接建 document | 无 |

- 去重键 `(source_id, external_id)`；同键重复同步更新 `source_versions`，不新建文档。
- 增量靠 `source_cursors`（mtime/游标/etag）；每周一次全量兜底。
- 源端删除必须传播为 `document.deleted`，不允许静默忽略。
- 网页抓取做 SSRF 校验：禁内网/回环/元数据地址，重定向后再校验。
- 数据库连接只读、超时、行数上限；`config` 里的密码只存 `secret_ref`。

**验收**

- [ ] 六类来源各有一条端到端用例：建 source → sync → 生成 document → 可检索。
- [ ] 同步失败写 `sync_records` 并按第 5 条重试；连续失败进死信。
- [ ] 同 `external_id` 重复同步不产生重复文档。
- [ ] 源端删除后对应文档软删、检索不到。
- [ ] 网页来源拦截内网地址（负向测试）。

**不做**：不做业务系统实时 CDC；不做双向写回；不做 OAuth 授权码流程（凭据由 `secret_ref` 提供）。

---

### 第 9 条 解析与 Document IR

**目标**：可路由的解析管线，统一 Document IR，隔离具体解析器。保留 Python pipeline。

**依赖**：第 7 条（版本）、第 5 条（`parse` 队列）、第 6 条（模型网关）。

**产出**

- `backend/workers/pipeline/`：保留 MinerU/PDF 与纯文本解析，输出 `ir_version=1.0` 的 IR。
- `packages/modules/processing/`：Parser Router、Parser Registry、IR Schema 与校验、`parse.Enqueue`。
- `packages/contracts/src/ir/`：IR JSON Schema。
- `database/migrations/`：不需要新表，使用 `document_versions.parser_version`。

**接口 / 契约**

- `parse.Enqueue(documentVersionId)`：幂等键 `parse:{version_id}`；不支持的类型入队即失败（写 `last_error`），不进队列。
- 任务协议：`job_id + idempotency_key + attempt`；Python worker 用 `Claim` 拉取，回调 `TaskCallBack`。
- IR 校验：`ir_version=1.0`；`order` 从 1 连续；`id == "b"+order`；`type` 枚举内；`bbox` 4 个数且 `x1<=x2, y1<=y2`；`table/figure` 只出现在对应 type。
- Block 类型：`heading/paragraph/list/table/figure/chart/formula/code/caption/header/footer/unknown`。
- 部分失败：`parse_status=parsed` + IR `partial=true`；整份失败发 `document.parsed_failed`。

**验收**

- [ ] PDF 与纯文本端到端产出 IR，页码/bbox/顺序保留。
- [ ] 坏 IR 被整份拒绝，不落库。
- [ ] 换解析器不改下游代码。
- [ ] 不支持的类型明确失败，不产出空文档。
- [ ] `partial` 版本能被 3.4 识别并跳过（图谱侧）。

**不做**：不做 Office/图片/网页/CAD/音视频解析；Router 留位返回 `ErrParserUnavailable`。

---

### 第 10 条 Passage 与索引

**目标**：Passage 作为检索基本单位；向量空间可版本化；证据随 Passage 写入。

**依赖**：第 9 条（IR）、第 6 条（Embed）、第 4 条（Visibility）。

**产出**

- `database/migrations/v3.0_0007__create_passages_chunks.sql`：`passages`、`chunks`、`chunk_vectors`（可选），并补 `evidences.passage_id` 外键。
- `packages/modules/passage/`：分节、确定性切块、`IndexBackend` Port、PG 实现、`Build`、`InvalidateVersion`。
- `packages/modules/evidence/` 补齐 `content_hash` 去重与每日校验。
- `reembed` 不是 CLI：提交 `job_type='reembed'` 的内部任务（第 5 条 `jobs`），Worker 按 profile 分批补齐。

**接口 / 契约**

```ts
interface IndexBackend {
  upsert(versionId: number, passages: PassageDraft[], chunks: ChunkDraft[]): Promise<void>
  deleteByVersion(versionId: number): Promise<void>
  deleteByDocument(documentId: number): Promise<void>
}
```

- `passages`：一个 IR section 一行，保留 `block_refs`、`heading_path`、页码区间。
- `chunks`：`content_tsv` 生成列 + `pg_trgm`；`status: pending→embedded|lexical`，另有 `failed/invalid`。
- `chunk_vectors(chunk_id, profile_id, embedding vector(1024))` 只在装了 pgvector 时存在。
- `chunker_version` 从 `v1` 起；同 IR 同版本两次切块结果必须完全一致。
- 降级：无 pgvector 时启动成功、`/healthz` 报 `vector:false`、chunk 置 `lexical`；补装后 `reembed` 补齐。
- 证据类型：`document_passage/table_cell/figure/extractor_output/human_input`；`evidence_links` 表达证据间引用。

**验收**

- [ ] 仅用 PG 就能写入向量并检索，`EXPLAIN` 用到 HNSW 或 GIN。
- [ ] 无 pgvector 时迁移成功、服务启动、关键词可搜、`reembed` 可补齐。
- [ ] 换模型后 `passages.id` 不变，只新增 profile 的 chunk。
- [ ] 同 IR 同 `chunker_version` 两次切块输出一致。
- [ ] 每条 Passage 至少一条证据，`content_hash` 可校验。
- [ ] `acl_truncated=true` 触发 `VisibleIDs` 回退（负向测试）。

**不做**：不做 ES 后端（接口留位）；不做多向量/稀疏向量；不做 chunk 级 ACL 增量更新；不支持非 1024 维度。

---

### 第 11 条 检索

**目标**：Fast 模式的统一检索引擎：向量 + 关键词 → RRF → Passage 聚合 → 可选 rerank，带证据与降级标记。

**依赖**：第 10 条、第 4 条、第 6 条。

**产出**

- `packages/modules/retrieval/`：`Engine`、`Retriever` Port、RRF、预算、降级矩阵、证据装配。
- `packages/modules/retrieval/src/interfaces/http/`：`POST /internal/retrieval/query`（内部）。
- `packages/contracts/src/api/retrieval.ts`：对外请求/响应 schema。

**接口 / 契约**

- 内部：`POST /internal/retrieval/query` 收内部 `org_id`/`space_ids`/`public_id` 已解析后的内部 ID，只绑内网；多个 space 取可见并集。
- 对外：`POST /v3/retrieval/query` 由第 13 条实现，收 `space_public_ids`，组织只从 API Key 取。
- Fast 预算 2s；RRF k=60；按 `PassageID` 聚合；rerank 只送前 50。
- 降级：`rerank_unavailable`、`vector_unavailable`、`timeout_partial`、`all_retrievers_failed`（503）、`skipped_spaces`、`mode_fast_fallback`。
- 权限：`space_id + visibility + acl_read` 下推 SQL；`acl_truncated` 才允许回退 `VisibleIDs`。

**验收**

- [ ] Fast 端到端可用，每条结果带 `document_version_id` 与至少一条证据。
- [ ] 关 rerank / 关 pgvector 都能返回并标注。
- [ ] `adaptive|agentic` 回退 Fast 并标 `mode_fast_fallback`。
- [ ] 软删文档检索不到；无权限主体检索不到受限 chunk。
- [ ] 全部检索器失败才 503，不返回空结果冒充没找到。

**不做**：不做 Query Analyzer、Planner、Evaluator、Agentic 多轮；不做 Text2SQL。

---

### 第 12 条 上下文组装

**目标**：按任务组装 Context Package；一次一算，不落库。

**依赖**：第 11 条、第 4 条、第 10 条（证据）。

**产出**

- `packages/modules/context/`：模板注册表、去重、排序、token 预算。
- 模板：`qa`、`after_sales` 写死在代码里。
- 不建 `context_packages` / `context_templates` 表。

**接口 / 契约**

`POST /v3/context/resolve`

```json
{"space_public_ids":["AbC123xYz890"],
 "task":{"type":"after_sales","subjects":[{"type":"product","name":"X100"}],"requirements":["passage"]},
 "max_tokens":8000}
```

- 组织身份来自 API Key，请求体不接收 `org_id`；多个 space 取可见并集，任一可见即可。
- 未知 `task.type` 返回 400，不兜底；`requirements` 只能收窄模板，v1 唯一合法值是 `passage`。
- 模板权重写死：`qa` = 0.6×score + 0.4×recency，`after_sales` = 0.8×score + 0.2×type_match。
- 去重键 `(type, ref_id)`；排序 `Weight × Final` 降序，同分按 `ref_id` 升序。
- 预算按 `passages.token_count` 累加；**整条丢弃，不截断**；`max_tokens` 默认 8000、上限 32000。
- 本期 `items[].type` 只会出现 `passage`，不返回假图谱 item。

**验收**

- [ ] 知识库问答只依赖 `/v3/context/resolve` 或 `/v3/retrieval/query` 拿到段落 + 出处。
- [ ] 无权限内容不进入 Package。
- [ ] 每条 item 可回溯 `document_version_public_id` 与证据。
- [ ] `max_tokens` 严格生效，`dropped_items` 与实际一致。

**不做**：不做 Context 快照/复用；不做自动压缩模型；不组装实体/关系/事实 item。

---

### 第 13 条 知识 API

**目标**：对外稳定的 `/v3` 知识入口，`public_id` 边界与统一错误码。

**依赖**：第 11 条、第 12 条、第 10 条、第 4 条。

**产出**

- `packages/contracts/api/openapi.json`（由 Fastify + Zod 生成，不手改）。
- `packages/modules/*/src/interfaces/http/`：四个 `/v3` 路由。
- `backend/corekg/src/modules.ts`：装配与路由挂载。
- golden 契约测试（Vitest 快照）。

**接口 / 契约**

| 方法 | 路径 | 状态 |
| --- | --- | --- |
| POST | `/v3/retrieval/query` | 本期 |
| POST | `/v3/context/resolve` | 本期 |
| GET | `/v3/evidences/{public_id}` | 本期 |
| GET | `/v3/spaces` | 本期（cursor 分页） |
| POST | `/v3/graph/query` | 501 占位 |
| GET | `/v3/facts` | 501 占位 |

- `org_id` 只来自 API Key，请求体多传直接忽略。
- 错误体固定 `{code,message,trace_id,details?}`，同时回 `X-Trace-Id`；客户端只看 `code`。
- 入参 `public_id` → 内部 `id` → 域服务；出参映射回 `public_id`。
- 响应零自增主键；每个响应带 `trace_id` 并回写 `X-Trace-Id`。
- Graph/Fact 返回 `501 not_implemented`，**不返回空列表**。
- 检索不分页，只认 `top_k`（默认 10，上限 100）；`/v3/spaces` 用 cursor（默认 20，上限 100）。

**验收**

- [ ] 四个 `/v3` 接口 golden 契约测试通过，响应零自增主键。
- [ ] 不带 key → 401；别的 org 的 `public_id` → 404。
- [ ] Graph/Fact → 501。
- [ ] 所有响应可回溯 `trace_id` 与证据。
- [ ] 旧 `keapi.Search` 行为不变（第 14 条验收）。

**不做**：不做 GraphQL；不做 Graph/Fact 实现；不做 MCP/SDK（4.2）；**本期只交付 API，不做前端页面**（上传/检索/引用展示另立项）。

---

### 第 14 条 旧接口适配

**目标**：旧客户端继续可用，内部转调新服务。

**依赖**：第 13 条、第 7 条、第 10 条。

**产出**

- `packages/modules/*/src/interfaces/http/legacy/`：旧 handler 适配。
- `database/migrations/v3.0_0008__create_legacy.sql` 中附 `id_mappings(legacy_type, legacy_id, new_id)`。
- `backend/corekg/src/modules.ts`：旧路由挂载与单接口开关。

**接口 / 契约**

| 旧接口 | 新接口 | 适配 |
| --- | --- | --- |
| `keapi.Search` | `/v3/retrieval/query` | 参数/结果转换 |
| `keapi.ListFile` | `/v3/documents` | 分页与 ID 映射 |
| `keapi.UploadFile` | `/v3/documents` + 版本 | 上传后建文档 |
| `keapi.CreateChat` | 保留 | 透传 |
| 旧 MCP 只读工具 | `/v3/retrieval/query` + `/v3/evidences` | 只读 |

- 只保这 5 个入口，其余旧接口直接 404，不写空实现。

- 适配层只做转换与 ID 映射，不写业务。
- 禁止 import V2 DAO/Model；ESLint Boundaries 拦截。
- 每个接口独立开关，可单接口回滚。

**验收**

- [ ] 旧接口关键路径回归 100% 通过。
- [ ] 新服务无旧模型 import。
- [ ] 下线清单与时间表可查。

**不做**：不保证清单外的旧接口；不写空实现。V3 不迁旧数据，所以没有双读双写阶段。

---

### 第 15 条 客户端网关

**目标**：统一鉴权、限流、配额、调用日志与版本路由。

**依赖**：第 13 条、第 3 条、第 2 条。

**产出**

- `packages/framework/src/http/plugins/`：鉴权、限流、配额、日志、trace。
- `packages/framework` 的 PG `cache_entries`：令牌桶（Redis 后置适配器）。
- `database/migrations/v3.0_0009__create_client_gateway.sql`：`api_call_logs`、`api_quotas`。
- 路由：`/v3` → 新服务；旧路径 → 第 14 条。

**接口 / 契约**

- 限流按 `key + path`；批量接口（上传/导入）单独桶。
- 配额按 `org + space + period`；超限只拒写与高成本读，不拒健康检查。
- 日志不记 query 原文与响应体，只记长度与 hash；Key 只记前缀。
- 超限 429 + `Retry-After`。

**验收**

- [ ] 超限返回 429 且带 `Retry-After`。
- [ ] 每次调用可追溯 key、空间、状态、耗时、trace。
- [ ] 旧客户端无感。

**不做**：不做计费结算。

---

### 第 16 条 评估与可观测

**目标**：检索/解析质量可量化并进 CI 门禁；全链路可追踪。

**依赖**：第 11 条、第 13 条、第 5 条。

**产出**

- `packages/modules/evaluation/`：runner、数据集、报告。
- `eval/datasets/*.jsonl`：`query/space_ids/filters/gold_ids/expected_evidence`；v1 基准集先做 100 条内部标注（检索 + 证据），不够就只当趋势不作门禁。
- `database/migrations/v3.0_0010__create_evaluation.sql`：`eval_runs`、`eval_results`（可选）。
- `packages/framework/src/observability/`：OTel SDK、指标、trace 注入。
- 告警规则进 `deployment/`。

**指标与门禁**

| 指标 | 目标 |
| --- | --- |
| Recall@10 | ≥ 90% |
| NDCG@10 | ≥ 0.80 |
| Evidence Citation Accuracy | ≥ 95% |
| 权限泄漏 | 0 |
| 检索 P95 | ≤ 2s |

- 关键指标：`retrieval_latency{mode}`、`retrieval_hits{retriever}`、`rerank_latency`、`embedding_calls{profile,status}`、`job_dead_letters`、`permission_denied_total`。
- 告警：死信 > 10、检索 P95 超预算、模型错误率 > 5%。
- 采样：入口 10%、错误 100%、解析/抽取全采样。

**验收**

- [ ] 每次检索策略变更自动出评估报告；Recall 降 > 2pt 或权限泄漏 > 0 阻断合入。
- [ ] 一次问答可串起检索 → 模型 → 证据完整链路。
- [ ] 死信与 P95 有告警。

**不做**：不做在线 A/B 平台；不自建日志平台。

---

### 第 17 条 部署

**目标**：模块化单体 + 独立 Worker，一个 API 镜像可全量部署，也可按模块开关裁剪。

**依赖**：第 5 条、第 13 条、第 14 条。

**产出**

- `deployment/build/`：`corekg`、`insgraph`、`workers/ts`、`workers/pipeline`、`web` 镜像（无独立 migrate 镜像）。
- `backend/workers/ts/src/main.ts`：按队列启动消费者。
- `backend/cli/corekg`：运维与调试命令，不执行迁移。
- `packages/framework/src/db/migrate`：advisory lock + `v3_schema_migrations(version, checksum)` 检查并执行缺失脚本；服务启动、监听前自动调用。
- `packages/framework/src/config`：`modules.enabled`、`worker.queues`、`BOOTSTRAP_*`。
- `deployment/env/`：PG + MinIO；Redis / ES / NATS 可选，不阻塞启动。

**接口 / 契约**

- 模块开关：`modules.enabled: [content, retrieval, semantic]`；只允许预置组合。
- Worker 队列：`parse / index / extract / source_sync`（ES / 图投影适配器启用后再加 `project`）。
- 迁移由 API / Worker 启动自动执行，不是独立服务也不是 CLI 命令；多副本由 advisory lock 串行化，失败拒绝启动。
- 空库首次启动按 `BOOTSTRAP_ORG_NAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` 做幂等 seed；`BOOTSTRAP_API_KEY` 可选；未配置管理员密码就跳过，另提供空库 Web 向导。
- PG 必须预装 `vector` 与 `pg_trgm`；缺 `vector` 降级、缺 `pg_trgm` 直接失败。
- 灰度按 space/租户切新检索；回滚切配置，保留旧镜像。

**验收**

- [ ] 社区版单容器跑通上传 → 检索 → 证据闭环。
- [ ] 空库首次启动自动建表并 seed；二次启动不重复执行已应用脚本；改过脚本 checksum 后启动失败并报脚本名。
- [ ] Worker 可按队列独立扩容。
- [ ] 灰度可按 space 切换并回滚。
- [ ] 无 pgvector 环境启动成功并标注降级。

**不做**：不做多集群与跨云调度；不做 K8s 以外的编排。

## 三、旧计划编号对照

| 旧计划（Go） | 新计划（TS） |
| --- | --- |
| 第 1 条 仓库骨架 | 第 1 条 |
| 第 2 条 领域契约 | 第 2 条 |
| 第 3 条 权限 | 第 4 条 |
| 第 4 条 任务与事件 | 第 5 条 |
| 第 5 条 模型网关 | 第 6 条 |
| 第 6 条 身份/空间 + 存量迁移 | 第 3 条（去掉迁移） |
| 第 7 条 文档版本 | 第 7 条 |
| 第 8 条 解析与 IR | 第 9 条 |
| 第 9 条 Passage 与索引 | 第 10 条 |
| 第 10 条 检索 | 第 11 条 |
| 第 11–14 条 图谱 | 不排期（图谱另立项） |
| 第 15 条 Context + API | 第 12 条 + 第 13 条 |
| 第 16 条 旧接口 + 网关 | 第 14 条 + 第 15 条 |
| 第 17 条 评估/观测/部署 | 第 16 条 + 第 17 条 |
| — | 第 8 条 数据源（新增，六类来源） |

## 四、知识库 v1 “能用”判据

```text
建 Source（六类任一）→ 同步 → 生成 Document/Version → 解析出 IR
→ 切 Passage/chunk → 写向量（或降级为关键词）→ 提问
→ 向量+关键词召回 → RRF → rerank → 返回段落 + 出处（文档/版本/页码/块）
→ 回答带引用，可点回原文
```

- [ ] 一次同步，`document_versions.index_status` 从 `parsed` 走到 `indexed`。
- [ ] 检索结果可点回原文（`document_version_id` + `page` + `block_id`）。
- [ ] 换 embedding 模型只新增 `model_profiles` 行，历史 Passage 的 `id` 不变。
- [ ] 删文档后检索立刻查不到（靠 `status` 过滤，不依赖索引清理）。
- [ ] 没有 pgvector 也能跑通（只有关键词召回）。
- [ ] 六类来源各有端到端用例。
- [ ] 权限负向测试覆盖：无授权、显式 deny、跨空间、Key 越 scope。
