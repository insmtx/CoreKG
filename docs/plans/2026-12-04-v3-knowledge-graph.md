# V3 知识图谱实施计划（3.1–3.7）

> 日期：2026-12-04
> 范围：实体与关系、事实与事件、本体、抽取、消歧、发布审核、图存储与查询，以及 `insgraph` 的对外路由与 MCP/SDK 图谱工具。
> 依据：`docs/design/V3_3.1_实体与关系.md` ～ `V3_3.7_图存储与查询.md`、`V3_4.1_知识API.md`、`V3_4.2_MCP与SDK.md`、`docs/decisions/2026-12-04-v3-baseline.md`。
> 前置：`docs/plans/2026-12-04-v3-implementation.md` 的第 4 条（权限）、第 5 条（任务/事件）、第 6 条（模型网关）、第 10 条（Passage/证据）。

> **For agentic workers:** 按任务顺序执行，每个任务先写测试再写实现。提交前跑该任务列出的命令；全部任务完成后跑 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## 实施核对状态（2026-12-15，基于 main `07f285ca5`）

> 本计划保留 2026-12-04 原始任务清单；下方为对照当前代码的静态核对结果，未运行测试/集成验收。完整差异见各 `docs/design/V3_3.*` 的“当前实现状态”。

| 任务 | 状态 | 实际落地 | 与计划的偏差 / 后置 |
| --- | --- | --- | --- |
| 1 跨服务鉴权 | 部分完成 | `createTenancyAuthenticator` 支持 JWT + API Key，`insgraph` 复用 tenancy | `backend/insgraph/src/modules.ts` 还注册了完整 `createTenancyModule`，因此会暴露 tenancy 登录/成员路由，未满足“只装配 authenticator、不暴露登录路由”判据 |
| 2 权限读条件下推 | 部分完成 | `permission` 有 `createPostgresReadFilter` | 未见 semantic 实体/关系/事实/事件/图查询仓储调用 `ReadFilter`；`visibility=restricted` 行级过滤未实现 |
| 3 空间目录 | 完成 | `SpaceDirectory.resolve` 按 org + public_id，跨 org 404 | — |
| 4 迁移 `v3.1_0001` | 完成并演进 | 本体/实体/别名/关系/事实/事件表与最小平台本体；后续新增 `v3.1_0002`–`0005` | 本体 Tag/Edge 按 baseline §11 不补 `public_id`，版本按 §11 就地 bump |
| 5 semantic 骨架 | 完成 | `@corekg/semantic` 领域/应用/基础设施/接口分层 | — |
| 6 实体/关系/事实/事件 | 部分完成 | CRUD 服务与路由、归一化/合并解析/关系类型校验、space ACL；facts/events 经 curation 审核发布/撤销 | 直接创建仍落 `proposed`，无 `PATCH`/`DELETE` 路由；列表尚未接入 `ReadFilter`/`visibility=restricted` 行级过滤 |
| 7 本体校验 | 部分完成 | `OntologyService` 校验 entity/relation/fact，平台最小本体与图谱 Tag/Edge 服务 | 无 `/v3/ontologies*` 通用路由、`/validate`、`/publish`；校验器已内部使用 |
| 8 消歧 | 部分完成 | 候选表/合并/拒绝/拆分/只追加审计；`/v3/resolutions/*`、`/v3/entities/:id/split`；直接路由已补 space ACL | 仅 `exact_name` blocking 的 `generate` 且无路由；无 7 级级联、自动合并、后台重指向 |
| 9 发布审核 | 部分完成 | `review_tasks`/`publish_records`、人工 approve/reject、批量发布、撤销、发布记录；entity/relation/fact/event 四类发布/撤销、facts 冲突检测、`evidence_links` 绑定；图谱作用域路由 | 全部人工无置信度策略/manager 自审限制；无 `fact.deprecated` 事件 |
| 10 图查询端口 | 部分完成 | `GraphQueryService` + PG 递归 CTE；`/v3/graphs/:id/{nodes,relations,query}` 与节点详情/邻居；depth≤3、limit≤500、as_of 过滤 relations | 仓储 SQL 未接 `ReadFilter`/`visibility=restricted`；无 `statement_timeout`；响应 `{nodes,edges}` 无 `truncated`/`trace_id`；超 limit 返回 400 |
| 11 insgraph 路由与装配 | 完成（有偏差） | 装配 gateway/tenancy/permission/semantic/extraction/curation；图谱/事实接口与 corekg 分离 | 路由前缀按图谱改为 `/v3/graphs/:id/...`，无 `/v3/graph/query`；insgraph 暴露完整 tenancy 路由；通用本体路由缺失 |
| 12 抽取批次与候选 | 部分完成 | `extraction_runs`/`candidates`、`ExtractionService`/runner、`passage.created` 自动触发与显式补抽、job `graph.extract`、Zod 严格校验、证据补写、幂等重跑、entity/relation/fact/event 四类候选 | 无 `/v3/extractions/{id}/retry`、无 prompt/model 入参、无 `max_input_chars`/`budget_exceeded` 中止逻辑；路由为 `/v3/graphs/:id/extractions` 与只读 `/v3/extractions/:id[/candidates]` |
| 13 worker 消费者 | 完成 | TS worker 注册 `graph.extract`（queue `extract`）并执行 runner；注册 `passage.created` 的 extraction 消费者，按事件 org/space 定位非归档图谱、幂等建 run 并入队，跨 space/无图谱忽略 | 事件消费者复用 outbox inbox 幂等，失败按 outbox 重试/dead letter |
| 14 契约/SDK/MCP | 完成（有偏差） | contracts `graph/fact/entity`、SDK `CoreKgClient` + `queryGraph`/`listFacts`/`listEntities`/`getEvidence`/`retrieve`/`resolveContext`/`createMcpTools`；MCP 26 工具含 5 个新工具 | `query_graph` 参数为 `{graph,start,...}` 走 `/v3/graphs/{id}/query`；`listEntities` 仅 SDK；响应无 `trace_id` |
| 15 端到端验收 | 部分完成 | M6 G6 记录（2026-12-05）用假模型跑通纯文本/扫描件单文档闭环与权限负向；facts/events 审发与自动抽取已有单测/集成测试 | 未覆盖自动发布、restricted 行级 ACL；M6 浏览器/端到端本轮未重跑；知识库插件化 pipeline 已按 Plan 1 落地 |

## 一、范围与前置

本计划只做知识图谱。以下能力不属于本计划，按现行计划在其他条目落地：

| 能力 | 落点 |
| --- | --- |
| `organizations` / `knowledge_spaces` / API Key | 第 3 条 |
| `roles` / `role_bindings` / `resource_acl` / `Check` / `VisibleIDs` | 第 4 条 |
| `jobs` / `outbox_events` / 事件信封 | 第 5 条 |
| 模型网关与 `model_profiles` | 第 6 条 |
| `documents` / `evidences` / `passages` | 第 7、10 条 |
| 检索、Context 的图谱 item | 3.7 落地后另开，不在本计划 |

**硬前置**（缺一项就停在该任务，不写临时替代）：

- API Key 鉴权可被第二个服务复用（本计划任务 1 补）。
- 权限模块能导出可下推的读条件（本计划任务 2 补）。
- `knowledge_spaces` 可按 `org_id + public_id` 解析（本计划任务 3 补）。
- `passages`、`document_versions`、`evidences` 已建表（任务 12/13 依赖）。
- `jobs` 与 `passage.created` 事件可用（任务 13 依赖）。

## 二、批次与执行顺序

| 批次 | 任务 | 产出 | 可并行 |
| --- | --- | --- | --- |
| A 前置 | 1、2、3 | 跨服务鉴权、权限读条件、空间解析 | 1 与 3 可并行；2 依赖权限模块 |
| B 存储 | 4 | `v3.1_0001`：本体/实体/关系/事实/事件 + 最小平台本体 | 否 |
| C 领域 | 5、6、7 | semantic 包骨架、写入服务、本体校验 | 5 后 6/7 可并行 |
| D 治理 | 8、12、9 | 消歧、抽取候选、发布审核 | 8 与 12 可并行；9 依赖 8、12 |
| E 查询 | 10、11 | `GraphQueryPort` + 递归 CTE、`insgraph` 路由 | 6 之后；11 依赖 10 |
| F 抽取 | 13 | worker 消费者 | 依赖 12 与第 10 条 |
| G 接入 | 14、15 | contracts/SDK/MCP、端到端验收 | 依赖 9、11、13 |

执行中每个任务单独提交；迁移脚本一旦应用就不再修改。

## 三、跨任务固定约束

- 新表一律带 `org_id`、`space_id`（本体表按 3.3 例外）、`public_id varchar(16)` + `uk_*_public_id`，并建 `(space_id, status)` 索引。
- 内部 ID 用 `bigint`；域服务签名只收 `Id`（内部 ID），HTTP 边界只收 `public_id`。
- 状态值统一：`proposed / reviewing / verified / published / rejected / conflicted / deprecated`。图查询只看 `published`。
- 可见性列统一 `visibility varchar(16) default 'space'`，取值 `space / restricted`；权限过滤必须下推到 SQL，禁止先取后滤。
- 迁移号段用 `v3.1_*`，与知识库主链路的 `v3.0_*` 分开，避免并行开发争号。
- 时间列一律 `timestamptz`；有效期半开区间 `[valid_from, valid_to)`。
- 不引入新依赖：`kysely`、`zod`、`fastify`、`vitest` 已在仓库。
- 单元测试不连库；集成测试用 `TEST_DATABASE_URL` 守卫，缺环境时 `describe.skip`，不提交依赖本机数据的测试。

集成测试统一建 `packages/modules/semantic/tests/support/db.ts`：

```ts
import { afterAll, beforeAll } from "vitest";
import { createDb, runMigrations, type Db } from "@corekg/framework";
import { join } from "node:path";

const url = process.env.TEST_DATABASE_URL;
export const describeDb = url === undefined ? describe.skip : describe;

export function useTestDb(): () => Db {
  let db: Db;
  beforeAll(async () => {
    if (url === undefined) return;
    db = createDb(url);
    await runMigrations(db, join(import.meta.dirname, "../../../../../database/migrations"));
  });
  afterAll(async () => { if (url !== undefined) await db.destroy(); });
  return () => db;
}
```

每个测试文件用随机后缀建自己的 org/space，避免并行测试互相踩数据。

---

## 四、任务

### 任务 1 跨服务鉴权

> **2026-12-15 核对**：`createTenancyAuthenticator` 已复用；但 `insgraph` 当前还注册了 `createTenancyModule`，会暴露登录/成员路由，与本任务“只装配 authenticator”判据不符。

**目标**：`insgraph` 复用 `tenancy` 已有的 JWT / API Key 鉴权，不复制第二份校验逻辑，也不暴露 tenancy 的登录与成员路由。

**依赖**：第 3.1 条（`AuthService.authenticate` 已实现）。

**文件**

- `packages/shared/src/index.ts`：新增 `AuthenticatedCaller`；`ResourceType` 增加 `entity`、`fact`。
- `packages/modules/tenancy/src/module.ts`：把 `buildServices` 提为模块级 `createServices(db, deps, serviceIdentitySecret)`；导出 `createTenancyAuthenticator(db, deps?)`。
- `packages/modules/tenancy/src/index.ts`：导出 `createTenancyAuthenticator`、`Authenticator` 类型。
- `packages/modules/tenancy/tests/authenticator.test.ts`。

**接口**

```ts
// shared
export interface AuthenticatedCaller {
  orgId: number;
  userId: number;
  uinId: number;
  employeeId: number;
  sysRole?: string;
  apiKeyId?: number;
}

// tenancy
export interface Authenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): Principal;
}
export function createTenancyAuthenticator(db: Db, deps?: TenancyModuleDeps): Authenticator;
```

- `createTenancyAuthenticator` 复用 `AuthService.authenticate`：JWT 走 `tokens.verify` + `findPrincipalByUinId`，API Key 走 `findPrincipalByKeyHash`；两者都已实现，不重写。
- 只返回 `authenticate` / `principalOf`，不注册路由、不 seed。
- 未配置 provider 时用 `unavailable` 兜底（鉴权路径不发送短信/邮件）。
- tenancy 的 `Principal` 结构上满足 `AuthenticatedCaller`；需要转换时由装配层做，不让 `semantic` 依赖 tenancy 类型。

**测试**

- 无 `Authorization` 头、非 `Bearer` 前缀、过期 JWT、未知 API Key → 401。
- 有效 JWT 与有效 API Key 都能解析出 `orgId/userId/apiKeyId`。
- `principalOf` 在 `authenticate` 之前调用 → 401。
- 同一请求重复读取不重复查库（计数桩）。

**完成判据**

- [ ] `backend/insgraph` 只装配 `createTenancyAuthenticator` 时，`/v3/auth/login/*`、`/v3/members` 等路由不存在（当前不满足：装配了完整 `createTenancyModule`）。
- [ ] `corekg` 现有鉴权测试仍通过（本轮未重跑，不能据此判通过）。

---

### 任务 2 权限读条件下推

> **2026-12-15 核对**：`permission` 的 `createPostgresReadFilter` 已存在；semantic 的实体/关系/事实/事件/图查询仓储尚未接入它。

**目标**：给 `semantic` 一个可复用的 SQL 读条件，避免在图查询里重写 ACL 规则。

**依赖**：第 4 条（权限）。

**文件**

- `packages/modules/permission/src/application/ports.ts`：新增 `ReadFilter`。
- `packages/modules/permission/src/infrastructure/postgres-read-filter.ts`：实现。
- `packages/modules/permission/src/index.ts`：导出 `createPostgresReadFilter`、`ReadFilter`。
- `packages/modules/permission/tests/read-filter.test.ts`。

**接口**

```ts
// shared（任务 1 已加 AuthenticatedCaller 与 entity/fact）
// permission
export type ReadAlias = "e" | "r" | "f";
export interface ReadFilter {
  /** SQL boolean over the given alias. Must include space/org/ACL, never post-filter. */
  readableSql(
    resourceType: ResourceType,
    caller: AuthenticatedCaller,
    alias: ReadAlias,
  ): RawBuilder<boolean>;
}

export function createPostgresReadFilter(): ReadFilter;
```

- 主体展开（用户 + 部门/组 + API Key scope）在 `ReadFilter` 内部做；调用方不再拼 `aclRead`。
- `ReadFilter` 不接收 `spaceIds`：调用方在 CTE 里先限定 `space_id = ANY(...)`，`ReadFilter` 只处理资源级 ACL。

规则（与 1.3 一致，只在这一处实现）：

1. `visibility='space'` → 可见。
2. `visibility='restricted'` → 要求 `resource_acl` 命中 `allow`，或 `role_bindings` 的角色允许 `read`。
3. 显式 `deny` 永远优先。
4. `resource_acl.expires_at < now()` 视为不存在。
5. API Key 不在 `api_key_scopes` 的 space 内 → 不可见。

`ReadFilter` 不接收 `spaceIds`：调用方在 CTE 里先限定 `space_id = ANY(...)`，`ReadFilter` 只处理资源级 ACL。别名只允许 `e/r/f` 三个字面量，实现里用 `sql.ref` 固定映射，禁止拼接自由字符串。

**测试**

- 每条规则一个正例 + 一个负例（无授权、显式 deny、过期、Key 越 scope）。
- 生成的 SQL 不含字符串拼接的别名。

**完成判据**

- [ ] 同一条件被文档、Passage、实体、事实复用，没有第二份 ACL 规则（`ReadFilter` 已实现但 semantic 查询未接入）。

---

### 任务 3 空间目录

**目标**：`insgraph` 能把请求里的 `space_public_ids` 解析成内部 ID，并校验属于当前 org。

**依赖**：第 3 条。

**文件**

- `packages/modules/tenancy/src/application/ports.ts`：`findSpacesByPublicIds`。
- `packages/modules/tenancy/src/application/tenancy-service.ts`：`resolveSpaces`。
- `packages/modules/tenancy/src/infrastructure/postgres-tenancy.repository.ts`：一条 `where org_id = $1 and public_id = any($2)`。
- `packages/modules/tenancy/src/space-directory.ts`：`createSpaceDirectory(db)`。
- `packages/modules/tenancy/src/index.ts`：导出。
- `packages/modules/tenancy/tests/space-directory.test.ts`。

**接口**

```ts
export interface SpaceDirectory {
  /** Returns internal ids in the same order as input; unknown or cross-org ids throw not_found. */
  resolve(orgId: Id, publicIds: string[]): Promise<Id[]>;
}
export function createSpaceDirectory(db: Db): SpaceDirectory;
```

- 去重后解析；结果数量必须等于去重后的输入数量，否则 `not_found 404`（不泄露哪个不存在）。
- 空数组直接返回空数组，不做全空间兜底。

**完成判据**

- [x] 别的 org 的 space public_id → 404。
- [x] 输入顺序保持，供查询日志对照。

---

### 任务 4 迁移 `v3.1_0001__create_semantic.sql`

**目标**：一次建齐本体、实体、别名、关系、事实、事件与最小平台本体。

**依赖**：第 3 条（`organizations`、`knowledge_spaces`）；任务 7 的表结构定义。

**文件**

- `database/migrations/v3.1_0001__create_semantic.sql`。

**核心 DDL**

```sql
-- 本体：platform/industry 全局（org_id 为空），customer 带 org_id，均不带 space_id。
CREATE TABLE ontologies (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  layer varchar(16) NOT NULL,
  org_id bigint REFERENCES organizations(id),
  name varchar(64) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ontologies_layer CHECK (layer IN ('platform', 'industry', 'customer')),
  CONSTRAINT ck_ontologies_scope CHECK (
    (layer IN ('platform', 'industry') AND org_id IS NULL) OR
    (layer = 'customer' AND org_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX uk_ontologies_public_id ON ontologies(public_id);
CREATE UNIQUE INDEX uk_ontologies_scope_name
  ON ontologies(layer, org_id, name, version) NULLS NOT DISTINCT;

CREATE TABLE ontology_classes (
  id bigserial PRIMARY KEY,
  ontology_id bigint NOT NULL REFERENCES ontologies(id),
  parent_id bigint REFERENCES ontology_classes(id),
  name varchar(64) NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_ontology_classes_name ON ontology_classes(ontology_id, name);
CREATE INDEX idx_ontology_classes_parent ON ontology_classes(parent_id);

CREATE TABLE ontology_properties (
  id bigserial PRIMARY KEY,
  class_id bigint NOT NULL REFERENCES ontology_classes(id),
  name varchar(64) NOT NULL,
  type varchar(16) NOT NULL,
  required boolean NOT NULL DEFAULT false,
  enum_values jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ontology_properties_type CHECK (type IN ('string', 'number', 'time', 'bool'))
);
CREATE UNIQUE INDEX uk_ontology_properties_name ON ontology_properties(class_id, name);

-- subject_class_id / object_class_id 为 NULL 表示任意类。
CREATE TABLE ontology_relations (
  id bigserial PRIMARY KEY,
  ontology_id bigint NOT NULL REFERENCES ontologies(id),
  name varchar(64) NOT NULL,
  subject_class_id bigint REFERENCES ontology_classes(id),
  object_class_id bigint REFERENCES ontology_classes(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_ontology_relations_name ON ontology_relations(ontology_id, name);

CREATE TABLE ontology_rules (
  id bigserial PRIMARY KEY,
  ontology_id bigint NOT NULL REFERENCES ontologies(id),
  expr text NOT NULL,
  severity varchar(16) NOT NULL DEFAULT 'error',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ontology_rules_severity CHECK (severity IN ('error', 'warning'))
);

CREATE TABLE entities (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  class_id bigint NOT NULL REFERENCES ontology_classes(id),
  canonical_name text NOT NULL,
  normalized_name text NOT NULL,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  visibility varchar(16) NOT NULL DEFAULT 'space',
  merged_into bigint REFERENCES entities(id),
  version integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  confidence numeric(4, 3),
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_entities_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_entities_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_entities_public_id ON entities(public_id);
CREATE UNIQUE INDEX uk_entities_space_class_name
  ON entities(space_id, class_id, normalized_name) WHERE merged_into IS NULL;
CREATE INDEX idx_entities_space_status ON entities(space_id, status);
CREATE INDEX idx_entities_org_status ON entities(org_id, status);

CREATE TABLE entity_aliases (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  entity_id bigint NOT NULL REFERENCES entities(id),
  alias text NOT NULL,
  normalized_alias text NOT NULL,
  source varchar(32) NOT NULL DEFAULT 'extraction',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_entity_aliases_public_id ON entity_aliases(public_id);
CREATE UNIQUE INDEX uk_entity_aliases_space_alias ON entity_aliases(space_id, normalized_alias);
CREATE INDEX idx_entity_aliases_entity ON entity_aliases(entity_id);

CREATE TABLE relations (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  subject_id bigint NOT NULL REFERENCES entities(id),
  relation_type_id bigint NOT NULL REFERENCES ontology_relations(id),
  object_id bigint NOT NULL REFERENCES entities(id),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  confidence numeric(4, 3),
  visibility varchar(16) NOT NULL DEFAULT 'space',
  version integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_relations_valid CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT ck_relations_distinct CHECK (subject_id <> object_id),
  CONSTRAINT ck_relations_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_relations_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_relations_public_id ON relations(public_id);
CREATE INDEX idx_relations_space_subject ON relations(space_id, subject_id, status);
CREATE INDEX idx_relations_space_object ON relations(space_id, object_id, status);
CREATE INDEX idx_relations_validity ON relations(space_id, subject_id, valid_from, valid_to);
CREATE INDEX idx_relations_space_status ON relations(space_id, status);

CREATE TABLE facts (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  subject_id bigint NOT NULL REFERENCES entities(id),
  predicate varchar(64) NOT NULL,
  object_type varchar(16) NOT NULL,
  object_value text NOT NULL,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  confidence numeric(4, 3),
  visibility varchar(16) NOT NULL DEFAULT 'space',
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_facts_object_type CHECK (object_type IN ('string', 'number', 'time', 'bool')),
  CONSTRAINT ck_facts_valid CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT ck_facts_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_facts_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_facts_public_id ON facts(public_id);
CREATE INDEX idx_facts_space_subject_predicate
  ON facts(space_id, subject_id, predicate, valid_from, valid_to);
CREATE INDEX idx_facts_space_status ON facts(space_id, status);

CREATE TABLE fact_values (
  fact_id bigint PRIMARY KEY REFERENCES facts(id) ON DELETE CASCADE,
  value_type varchar(16) NOT NULL,
  text_value text,
  number_value numeric,
  time_value timestamptz,
  bool_value boolean,
  CONSTRAINT ck_fact_values_type CHECK (value_type IN ('string', 'number', 'time', 'bool')),
  CONSTRAINT ck_fact_values_exactly_one CHECK (
    (value_type = 'string' AND text_value IS NOT NULL
      AND number_value IS NULL AND time_value IS NULL AND bool_value IS NULL) OR
    (value_type = 'number' AND number_value IS NOT NULL
      AND text_value IS NULL AND time_value IS NULL AND bool_value IS NULL) OR
    (value_type = 'time' AND time_value IS NOT NULL
      AND text_value IS NULL AND number_value IS NULL AND bool_value IS NULL) OR
    (value_type = 'bool' AND bool_value IS NOT NULL
      AND text_value IS NULL AND number_value IS NULL AND time_value IS NULL)
  )
);

CREATE TABLE events (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  event_type varchar(64) NOT NULL,
  subject_id bigint NOT NULL REFERENCES entities(id),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  confidence numeric(4, 3),
  visibility varchar(16) NOT NULL DEFAULT 'space',
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_events_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_events_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_events_public_id ON events(public_id);
CREATE INDEX idx_events_space_subject_time ON events(space_id, subject_id, occurred_at);
CREATE INDEX idx_events_space_status ON events(space_id, status);
```

**最小平台本体（同脚本，幂等由“迁移只执行一次”保证）**

```sql
INSERT INTO ontologies (public_id, layer, name, version)
VALUES ('ont000000001', 'platform', 'core', 1);

WITH o AS (SELECT id FROM ontologies WHERE layer = 'platform' AND name = 'core' AND version = 1)
INSERT INTO ontology_classes (ontology_id, name, description)
SELECT o.id, v.name, '' FROM o, (VALUES
  ('Person'), ('Organization'), ('Location'), ('Product'), ('Event')
) AS v(name);

WITH o AS (SELECT id FROM ontologies WHERE layer = 'platform' AND name = 'core' AND version = 1)
INSERT INTO ontology_properties (class_id, name, type, required)
SELECT c.id, v.name, v.type, v.required
FROM o
JOIN ontology_classes c ON c.ontology_id = o.id AND c.name IN ('Person', 'Organization', 'Product')
CROSS JOIN (VALUES
  ('name', 'string', TRUE), ('description', 'string', FALSE)
) AS v(name, type, required);

WITH o AS (SELECT id FROM ontologies WHERE layer = 'platform' AND name = 'core' AND version = 1)
INSERT INTO ontology_relations (ontology_id, name, subject_class_id, object_class_id)
SELECT o.id, v.name, s.id, t.id
FROM o
CROSS JOIN (VALUES
  ('EMPLOYED_BY', 'Person', 'Organization'),
  ('MEMBER_OF', 'Person', 'Organization'),
  ('OWNS', 'Organization', 'Product'),
  ('LOCATED_IN', NULL, 'Location'),
  ('RELATED_TO', NULL, NULL)
) AS v(name, subject_class, object_class)
LEFT JOIN ontology_classes s ON s.ontology_id = o.id AND s.name = v.subject_class
LEFT JOIN ontology_classes t ON t.ontology_id = o.id AND t.name = v.object_class;
```

**测试**

- 空库跑 `runMigrations` 成功；二次运行不重复执行。
- 平台本体 5 个类、5 个关系、必填属性存在。
- `uk_entities_space_class_name` 对 `merged_into IS NULL` 生效，合并后原名可复用。
- `fact_values` 两个值列同时非空 → 违反约束。

**完成判据**

- [x] 迁移脚本只含 forward-only DDL，不含 `DROP` / `ALTER TYPE` / `RENAME`。
- [x] 所有对外表都有 `public_id` 唯一索引与 `(space_id, status)` 索引（本体 Tag/Edge 按 baseline §11 例外）。

---

### 任务 5 semantic 包骨架与领域模型

**目标**：建立 `@corekg/semantic` 的公开边界与纯领域规则。

**依赖**：任务 4。

**文件**

```text
packages/modules/semantic/
├── package.json                 # @corekg/semantic
├── tsconfig.json / tsconfig.build.json
├── src/
│   ├── index.ts
│   ├── module.ts
│   ├── domain/status.ts
│   ├── domain/entity.ts
│   ├── domain/relation.ts
│   ├── domain/fact.ts
│   ├── domain/event.ts
│   ├── domain/ontology.ts
│   ├── domain/resolution.ts
│   └── domain/graph.ts
└── tests/
```

`package.json` 依赖：`@corekg/framework`、`@corekg/shared`、`@corekg/contracts`、`fastify`、`kysely`、`zod`。脚本与 `packages/modules/tenancy` 一致（`build` / `typecheck` / `test`）。

**接口**

```ts
export type KnowledgeStatus =
  | "proposed" | "reviewing" | "verified" | "published"
  | "rejected" | "conflicted" | "deprecated";

export type Visibility = "space" | "restricted";

/** 全角→半角、大小写、连续空白都收敛在这里；落库与查询必须调用它。 */
export function normalizeEntityName(value: string): string;

export interface Entity {
  id: Id; publicId: string; orgId: Id; spaceId: Id; classId: Id;
  canonicalName: string; normalizedName: string;
  properties: Record<string, unknown>;
  visibility: Visibility; mergedInto: Id | null;
  version: number; status: KnowledgeStatus; confidence: number | null;
}

export interface Relation {
  id: Id; publicId: string; orgId: Id; spaceId: Id;
  subjectId: Id; relationTypeId: Id; objectId: Id;
  properties: Record<string, unknown>;
  validFrom: Date; validTo: Date | null;
  visibility: Visibility; version: number; status: KnowledgeStatus;
}

export type FactValue =
  | { type: "string"; value: string }
  | { type: "number"; value: number }
  | { type: "time"; value: Date }
  | { type: "bool"; value: boolean };

export interface Fact {
  id: Id; publicId: string; orgId: Id; spaceId: Id;
  subjectId: Id; predicate: string;
  value: FactValue;
  validFrom: Date; validTo: Date | null; recordedAt: Date;
  visibility: Visibility; status: KnowledgeStatus;
}

/** 半开区间 [from, to)；to 为空表示至今。 */
export function isValidAt(validFrom: Date, validTo: Date | null, asOf: Date): boolean;
export function intervalsOverlap(
  aFrom: Date, aTo: Date | null, bFrom: Date, bTo: Date | null,
): boolean;
```

- 领域层不 import `framework`（ESLint 边界禁止），只 import `shared` 的类型。
- `normalizeEntityName` 实现：`value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()`。
- 关系与事实的有效期都是半开区间；`valid_to <= valid_from` 由数据库约束兜底，领域函数只做判断。

**测试**

- 全角/半角、大小写、首尾空白、连续空白、空串。
- `isValidAt`：左闭右开、`valid_to=null`、边界时刻。
- `intervalsOverlap`：相邻不重叠、完全包含、交叉。

**完成判据**

- [ ] `pnpm --filter @corekg/semantic typecheck` 通过（本轮未重跑，不能据此判通过）。
- [x] 领域层没有任何 `framework` / `kysely` / `fastify` import。

---

### 任务 6 实体、关系、事实、事件的写入与查询

**目标**：落地 3.1 与 3.2 的应用服务、仓储与 HTTP 路由。

**依赖**：任务 4、5。

**文件**

```text
src/application/ports.ts            # EntityRepository / RelationRepository / FactRepository / EventRepository
src/application/entity-service.ts
src/application/relation-service.ts
src/application/fact-service.ts
src/application/event-service.ts
src/infrastructure/postgres-entity.repository.ts
src/infrastructure/postgres-relation.repository.ts
src/infrastructure/postgres-fact.repository.ts
src/infrastructure/postgres-event.repository.ts
src/application/publish-targets.ts
src/interfaces/entity.routes.ts
src/interfaces/relation.routes.ts
src/interfaces/fact.routes.ts
src/interfaces/event.routes.ts
src/module.ts
src/index.ts
tests/entity-service.test.ts
tests/fact-service.test.ts
tests/integration/*.integration.test.ts
```

**接口**

```ts
export class EntityService {
  constructor(private readonly repo: EntityRepository, private readonly ontology: OntologyValidator) {}
  create(input: CreateEntityInput): Promise<Entity>;
  get(orgId: Id, publicId: string): Promise<Entity>;
  list(input: { orgId: Id; spaceId: Id; q?: string; cursor?: string; limit?: number }): Promise<{ items: Entity[]; nextCursor: string | null }>;
  resolve(entityId: Id): Promise<Id>;
}

export interface CreateEntityInput {
  orgId: Id; spaceId: Id; class: string;   // 本体类名，服务内解析为 class_id
  name: string; properties?: Record<string, unknown>;
  visibility?: Visibility; confidence?: number; createdBy: Id;
}
```

- `create`：先把 `class` 名解析成 `classId`，再按 `(spaceId, classId, normalizeEntityName(name))` 查；命中则 `resolve` 后返回，未命中插入；插入撞唯一键时读回，不抛 500。
- `resolve`：沿 `merged_into` 最多 5 跳，用 `visited` 集合检测环；超过或成环抛 `conflict 409`。
- `RelationService.create`：校验 `valid_to > valid_from`、`subject_id <> object_id`、关系类型来自本体且主体/客体类匹配。
- `FactService.create`：写入 `facts` 与 `fact_values` 同一事务；`object_value` 由类型化值格式化生成，不由调用方传入。
- `FactService.list({ asOf })`：`valid_from <= asOf AND (valid_to IS NULL OR valid_to > asOf)`，走复合索引。
- 查询默认只返回 `status='published'`；HTTP 写入一律 `proposed`，不接受客户端直接传 `published`。
- `createPublishTargets(db)`（`src/application/publish-targets.ts`）供 curation 在发布事务内调用，仍然由 semantic 写自己的表：

```ts
export type KnowledgeTarget = "entity" | "relation" | "fact" | "event";

export interface PublishTargets {
  create(trx: Db, input: {
    orgId: Id; spaceId: Id; targetType: KnowledgeTarget;
    payload: unknown; evidenceIds: Id[]; actorId: Id;
  }): Promise<{ id: Id; version: number }>;
  conflicts(input: { orgId: Id; targetType: KnowledgeTarget; payload: unknown }): Promise<boolean>;
  deprecate(trx: Db, input: { orgId: Id; targetType: KnowledgeTarget; targetId: Id }): Promise<void>;
}
```

- `create` 在传入事务内按 payload 幂等创建对象（同名实体复用，关系/事实不重复插入），并直接写 `status='published'`；它是唯一允许绕过“先 proposed”的内部发布入口。payload 先按 semantic 自己的 Zod schema 校验，非法直接抛 400。

**HTTP 路由**（`insgraph` 装配；任务 11 统一挂载）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST/GET | `/v3/entities` | 创建 / 列表（`space_id`、`q`、`cursor`） |
| POST/GET | `/v3/relations` | 创建 / 列表（`space_id`、`subject_id`、`as_of`） |
| POST/GET | `/v3/facts` | 创建 / 列表（`space_id`、`subject_id`、`predicate`、`as_of`） |
| POST/GET | `/v3/events` | 创建 / 列表（`space_id`、`subject_id`、`from`、`to`） |

- 请求体只收 public id 与业务字段；`org_id` 从 `authenticator.principalOf(request)` 取。
- 路由层只做字段校验（非空、长度、枚举），业务规则在 application。
- 分页统一 `{ items, nextCursor }`，排序 `id desc`，不用 `public_id` 排序。

**测试**

- `create` 幂等：并发两次同名，只产生一个实体，两次返回同一 `publicId`。
- 归一化不同写法（全角/大小写/空格）命中同一实体。
- 解析链 5 跳内可跟随；成环抛 `conflict`（合并入口在任务 8）。
- 关系 `valid_to <= valid_from` → 400。
- 关系类型的主体/客体类不匹配 → 400。
- 事实类型化值写错列 → 数据库约束失败，不静默。
- 集成：`as_of` 在有效期边界返回正确结果；`proposed` 不出现在查询结果。

**完成判据**

- [x] 写入路径没有第二条直接 SQL 入口；所有写都过 application 服务。
- [x] 响应不含内部自增主键。

---

### 任务 7 本体校验

> **2026-12-15 核对**：校验服务已落地并被实体/关系服务调用；`/v3/ontologies*` 通用路由与 `/validate`、`/publish` 未实现，本体维护改为图谱作用域 tags/edges 路由，版本按 baseline §11 就地 bump。

**目标**：实体/关系/事实在发布前按本体校验，未命中进入审核而不是静默写入。

**依赖**：任务 4、5。

**文件**

- `src/application/ontology-service.ts`
- `src/infrastructure/postgres-ontology.repository.ts`
- `src/interfaces/ontology.routes.ts`
- `tests/ontology-service.test.ts`

**接口**

```ts
export interface OntologyValidator {
  validateEntity(input: { orgId: Id; classId: Id; properties: Record<string, unknown> }): Promise<ValidationResult>;
  validateRelation(input: { orgId: Id; relationTypeId: Id; subjectClassId: Id; objectClassId: Id }): Promise<ValidationResult>;
  validateFact(input: { orgId: Id; subjectClassId: Id; predicate: string; value: FactValue }): Promise<ValidationResult>;
}

export interface ValidationResult {
  ok: boolean;
  errors: Array<{ code: "unknown_class" | "unknown_property" | "type_mismatch" | "missing_required" | "class_mismatch"; field: string }>;
}
```

- 可见本体 = `layer in ('platform','industry')` 或 `layer='customer' and org_id=$org`。
- 关系的主体/客体类校验沿 `parent_id` 向上找祖先，允许父类声明、子类使用。
- 客户本体的同名类覆盖平台类：优先 `customer`，其次 `industry`，最后 `platform`。
- 校验失败不写正式图谱；抽取候选标 `reviewing`，人工处理。

**路由**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v3/ontologies` | 按层列出 |
| POST | `/v3/ontologies/{id}/validate` | 校验实体/关系/事实 |
| POST | `/v3/ontologies/{id}/publish` | 发布新版本（新版本 = 新行） |

**测试**

- 缺少必填属性 → `missing_required`。
- 属性类型不符 → `type_mismatch`。
- 关系主体类是声明类的子类 → 通过；无关类 → `class_mismatch`。
- 客户本体对同名平台类生效。

**完成判据**

- [ ] 每类校验至少一个正例与一个负例（本轮未核对测试覆盖/未重跑）。
- [x] 平台本体不需要 `org_id` 也能被所有组织引用。

---

### 任务 8 消歧（3.5）

> **2026-12-15 核对**：候选/合并/拒绝/拆分与审计已落地；`generate` 只有 `exact_name` blocking 且未暴露路由，无级联匹配与自动合并。

**目标**：候选对生成、人工合并/拒绝、拆分与只追加审计。

**依赖**：任务 6。

**文件**

- `database/migrations/v3.1_0002__create_resolution.sql`
- `src/application/resolution-service.ts`
- `src/infrastructure/postgres-resolution.repository.ts`
- `src/interfaces/resolution.routes.ts`
- `tests/resolution-service.test.ts`

**表**

```sql
CREATE TABLE resolution_candidates (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  entity_a bigint NOT NULL REFERENCES entities(id),
  entity_b bigint NOT NULL REFERENCES entities(id),
  score numeric(4, 3) NOT NULL,
  method varchar(32) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_resolution_candidates_order CHECK (entity_a < entity_b)
);
CREATE UNIQUE INDEX uk_resolution_candidates_public_id ON resolution_candidates(public_id);
CREATE UNIQUE INDEX uk_resolution_candidates_pair ON resolution_candidates(space_id, entity_a, entity_b);
CREATE INDEX idx_resolution_candidates_space_status ON resolution_candidates(space_id, status);

CREATE TABLE entity_merges (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  canonical_id bigint NOT NULL REFERENCES entities(id),
  merged_id bigint NOT NULL REFERENCES entities(id),
  merged_by bigint NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_entity_merges_public_id ON entity_merges(public_id);
CREATE UNIQUE INDEX uk_entity_merges_merged ON entity_merges(merged_id);
CREATE INDEX idx_entity_merges_space_status ON entity_merges(space_id, created_at);

CREATE TABLE entity_splits (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  source_entity_id bigint NOT NULL REFERENCES entities(id),
  split_ids bigint[] NOT NULL,
  operator bigint NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_entity_splits_public_id ON entity_splits(public_id);
CREATE INDEX idx_entity_splits_space_time ON entity_splits(space_id, created_at);
```

**接口**

```ts
export class ResolutionService {
  candidates(input: { orgId: Id; spaceId: Id; limit: number }): Promise<ResolutionCandidate[]>;
  merge(input: { orgId: Id; candidatePublicId: string; actorId: Id; reason: string }): Promise<void>;
  reject(input: { orgId: Id; candidatePublicId: string; actorId: Id; reason: string }): Promise<void>;
  split(input: { orgId: Id; sourcePublicId: string; names: string[]; actorId: Id; reason: string }): Promise<void>;
}
```

- 自动候选只允许“规范化精确匹配 + 同 class + 同 space”；其余全部人工。
- 候选生成用 blocking：`(space_id, class_id, lower(left(normalized_name, 3)))`，禁止 O(n²)。
- `merge` 同一事务写 `entity_merges` + `entities.merged_into`；失败一起回滚。
- `split` 新增实体并从 `merged_into` 回退；`entity_splits` 只追加，不改历史。
- 合并后关系不重写；查询通过 `resolve` 跟随。

**路由**

| 方法 | 路径 |
| --- | --- |
| GET | `/v3/resolutions/candidates` |
| POST | `/v3/resolutions/{id}/merge` |
| POST | `/v3/resolutions/{id}/reject` |
| POST | `/v3/entities/{id}/split` |

**测试**

- 同一对实体重复生成候选 → 唯一键去重。
- 合并后旧 ID 可解析到新实体。
- 合并记录与实体同事务：模拟第二步失败，两者都不落库。
- 成环合并被拒绝。

**完成判据**

- [ ] 自动合并只发生在一个精确匹配分支（当前无自动合并路径，仅人工确认）。
- [x] 合并/拆分审计只追加，不更新既有行。

---

### 任务 9 发布与审核（3.6）

> **2026-12-15 核对**：已落地 entity/relation/fact/event 人工审核、批量发布、撤销与发布记录，facts 冲突检测与 evidence_links 绑定已补齐；仍无自动发布策略、manager/禁自审与 `fact.deprecated` 事件。

**目标**：四类对象共用一套状态机、审核队列与发布记录；冲突不自动覆盖。

**依赖**：任务 6、8、12（`review_tasks.candidate_id` 引用 `v3.1_0003` 的 `candidates`）。

**文件**

- `database/migrations/v3.1_0004__create_curation.sql`
- `packages/modules/curation/`（新包）：`application/review-service.ts`、`application/publish-policy.ts`、`infrastructure/postgres-review.repository.ts`、`interfaces/review.routes.ts`、`module.ts`
- `packages/modules/curation/tests/*`
- `backend/insgraph/src/modules.ts` 注册（任务 11）

**表**

```sql
CREATE TABLE review_tasks (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  candidate_id bigint NOT NULL REFERENCES candidates(id),
  priority smallint NOT NULL DEFAULT 100,
  assignee bigint REFERENCES users(id),
  status varchar(16) NOT NULL DEFAULT 'pending',
  decision varchar(16),
  reason text,
  decided_by bigint REFERENCES users(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_review_tasks_status CHECK (status IN ('pending', 'approved', 'rejected')),
  CONSTRAINT ck_review_tasks_decision CHECK (decision IN ('approve', 'reject', 'conflict'))
);
CREATE UNIQUE INDEX uk_review_tasks_public_id ON review_tasks(public_id);
CREATE UNIQUE INDEX uk_review_tasks_candidate ON review_tasks(candidate_id);
CREATE INDEX idx_review_tasks_space_status ON review_tasks(space_id, status, priority);

CREATE TABLE publish_records (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  target_type varchar(16) NOT NULL,
  target_id bigint NOT NULL,
  target_version integer NOT NULL,
  action varchar(16) NOT NULL,
  published_by bigint NOT NULL REFERENCES users(id),
  evidence_ids bigint[] NOT NULL DEFAULT '{}',
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_publish_records_target CHECK (target_type IN ('entity', 'relation', 'fact', 'event')),
  CONSTRAINT ck_publish_records_action CHECK (action IN ('publish', 'deprecate'))
);
CREATE UNIQUE INDEX uk_publish_records_public_id ON publish_records(public_id);
CREATE INDEX idx_publish_records_target ON publish_records(target_type, target_id, created_at);
```

**接口**

```ts
export type ReviewTarget = "entity" | "relation" | "fact" | "event";

export interface PublishPolicy {
  /** 0.90+ 自动发布；0.70–0.90 人工；0.50–0.70 低优先；<0.50 拒绝。 */
  decide(input: { confidence: number; sensitive: boolean; validation: ValidationResult }):
    { action: "auto_publish" | "manual_review" | "low_priority_review" | "reject" };
}

export interface PublishPolicyPort {
  canPublish(caller: AuthenticatedCaller, spaceId: Id): Promise<boolean>;
}

/** 由 semantic 实现并在装配层传入；curation 不直接写 semantic 的表。 */
export interface PublishTargetsPort {
  create(trx: Db, input: {
    orgId: Id; spaceId: Id; targetType: ReviewTarget;
    payload: unknown; evidenceIds: Id[]; actorId: Id;
  }): Promise<{ id: Id; version: number }>;
  conflicts(input: { orgId: Id; targetType: ReviewTarget; payload: unknown }): Promise<boolean>;
  deprecate(trx: Db, input: { orgId: Id; targetType: ReviewTarget; targetId: Id }): Promise<void>;
}

export class ReviewService {
  approve(input: { orgId: Id; reviewPublicId: string; actor: AuthenticatedCaller; reason: string }): Promise<void>;
  reject(input: { orgId: Id; reviewPublicId: string; actor: AuthenticatedCaller; reason: string }): Promise<void>;
  /** 自动发布路径：不建 review_tasks，直接走 targets.create + publish_records。 */
  publishCandidate(input: { orgId: Id; candidatePublicId: string; actor: AuthenticatedCaller; reason: string }): Promise<void>;
  deprecate(input: { orgId: Id; targetType: ReviewTarget; targetPublicId: string; actor: AuthenticatedCaller; reason: string }): Promise<void>;
}
```

- `approve` 与 `publishCandidate` 同一事务：先 `targets.conflicts`，再 `targets.create(trx, ...)`，最后写 `publish_records(action='publish')`；`approve` 额外更新 `review_tasks`。写入部分共用同一个 `trx`，任一步失败全部回滚。
- `deprecate` 同一事务：`targets.deprecate(trx, ...)` + `publish_records(action='deprecate')`，不删行。
- 冲突检测：facts 同 `subject+predicate` 有效区间重叠且值不同；relations 同 `subject+relation_type+object` 有效期重叠且 `properties` 不同 → `conflicted`，不自动覆盖。
- `PublishPolicyPort` 由 `insgraph` 装配时用权限模块的 `Check(subject, space, 'publish')` 实现；未接权限时默认拒绝，不默认放行。
- 1.8 审计不阻塞：`publish_records` 自身就是发布审计。

**路由**

| 方法 | 路径 |
| --- | --- |
| GET | `/v3/reviews` |
| POST | `/v3/reviews/{id}/approve` |
| POST | `/v3/reviews/{id}/reject` |
| POST | `/v3/publish/{type}/{id}/deprecate` |

**测试**

- 置信度四档路由。
- `proposed` 对象经 `approve` 后变 `published`，并有一条 `publish_records`。
- 冲突事实 → `conflicted`，旧值不变。
- 无发布权限 → 403；自己抽取的候选不能自审（比较 `extraction_runs.created_by`，可配置项默认开启）。
- `deprecate` 后图查询不再返回该对象。

**完成判据**

- [ ] 正式图谱中不存在 `proposed` 对象（图查询只读 published；但 `/v3/entities` 与 `/v3/relations` 创建默认落 `proposed` 且无发布路径）。
- [ ] 四类对象都能发布与撤销（当前仅 entity/relation）。

---

### 任务 10 图查询端口与递归 CTE（3.7）

> **2026-12-15 核对**：PG 递归 CTE 查询与 depth/limit/as_of 已实现；SQL 未接 `ReadFilter`/`visibility=restricted`，无 `statement_timeout`，响应为 `{nodes,edges}`。

**目标**：v1 不依赖 AGE / Nebula，直接在 PG 上做带权限的邻域与多跳查询。

**依赖**：任务 2、6。

**文件**

- `src/application/ports.ts`：`GraphQueryPort`、`SpaceDirectory`、`ReadFilter`（本地结构类型）。
- `src/application/graph-service.ts`：深度/上限校验、`as_of` 校验、权限上下文组装。
- `src/infrastructure/graph/postgres-graph.repository.ts`：递归 CTE。
- `src/interfaces/graph.routes.ts`。
- `tests/graph-service.test.ts`、`tests/integration/graph-query.integration.test.ts`。

**接口**

```ts
export interface GraphQueryInput {
  orgId: Id;
  spaceIds: Id[];
  caller: AuthenticatedCaller;
  startEntityIds: Id[];
  depth: number;            // 1..3
  edgeTypes?: Id[];         // ontology_relations.id
  asOf?: Date;
  limit: number;            // 1..500
}

export interface GraphNode {
  id: Id; publicId: string; classId: Id;
  name: string; properties: Record<string, unknown>;
}
export interface GraphEdge {
  id: Id; publicId: string; relationTypeId: Id;
  subjectId: Id; objectId: Id;
  properties: Record<string, unknown>;
  validFrom: Date; validTo: Date | null;
}
export interface GraphResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
  projectionLagMs: number;  // v1 恒为 0
}

export interface GraphQueryPort {
  traverse(input: GraphQueryInput): Promise<GraphResult>;
}
```

**递归 CTE 要点**

```sql
WITH RECURSIVE seed AS (
  SELECT e.id, 0 AS depth, ARRAY[e.id] AS path
  FROM entities e
  WHERE e.id = ANY($startIds)
    AND e.org_id = $orgId
    AND e.space_id = ANY($spaceIds)
    AND e.status = 'published'
    AND <readFilter(e)>            -- 任务 2，别名 'e'
),
walk(entity_id, depth, path) AS (
  SELECT id, depth, path FROM seed
  UNION ALL
  SELECT r.object_id, w.depth + 1, w.path || r.object_id
  FROM walk w
  JOIN relations r ON r.subject_id = w.entity_id
  WHERE w.depth < $depth
    AND NOT (r.object_id = ANY(w.path))
    AND r.org_id = $orgId
    AND r.space_id = ANY($spaceIds)
    AND r.status = 'published'
    AND ($asOf IS NULL OR (r.valid_from <= $asOf AND (r.valid_to IS NULL OR r.valid_to > $asOf)))
    AND ($edgeTypes IS NULL OR r.relation_type_id = ANY($edgeTypes))
    AND <readFilter(r)>            -- 别名 'r'
  UNION ALL
  SELECT r.subject_id, w.depth + 1, w.path || r.subject_id
  FROM walk w
  JOIN relations r ON r.object_id = w.entity_id
  WHERE w.depth < $depth
    AND NOT (r.subject_id = ANY(w.path))
    AND r.org_id = $orgId
    AND r.space_id = ANY($spaceIds)
    AND r.status = 'published'
    AND ($asOf IS NULL OR (r.valid_from <= $asOf AND (r.valid_to IS NULL OR r.valid_to > $asOf)))
    AND ($edgeTypes IS NULL OR r.relation_type_id = ANY($edgeTypes))
    AND <readFilter(r)>
)
SELECT DISTINCT entity_id FROM walk LIMIT $limit + 1;
```

- 出边与入边分成两个 `UNION ALL` 分支，各自走 `(space_id, subject_id)` / `(space_id, object_id)` 索引；不用 `OR` 连接。
- `path` 数组防环；`LIMIT $limit + 1` 判断 `truncated`。
- 节点与边分两次查询（先用 walk 的 ID 集合，再取节点和两端都在集合内的边），避免重复解析大 JSON。
- 查询包在只读事务里，先 `set local statement_timeout = '3s'`；超时返回 `503 timeout`，不返回半截图。
- `as_of` 只作用于 relations；传 `depth > 3`、`limit > 500`、`start` 不是 entity → 400。
- HTTP 的 `start.public_id` 与 `edge_types`（本体关系名）在路由层解析成内部 ID；`GraphQueryPort` 只收内部 ID。

**测试**

- 单跳邻域、双向边、深度 2/3。
- 环图不死循环，`truncated` 正确。
- `proposed` 实体/关系不出现。
- 受限实体在不带 ACL 时不可见；带 allow 时可见；显式 deny 时不可见。
- `as_of` 边界：`valid_from` 当天可见、`valid_to` 当天不可见。
- 深度/上限越界 → 400。

**完成判据**

- [ ] 不装 AGE / Nebula / Neo4j，查询与权限过滤完全可用（查询可用，行级 ReadFilter/restricted 未实现）。
- [x] 只替换 `GraphQueryPort` 实现即可切换后端，路由与模块代码不改。

---

### 任务 11 `insgraph` 路由与装配

> **2026-12-15 核对**：`modules.ts` 实际装配 `gateway, tenancy, permission, semantic, extraction, curation`；接口路径以 3.0/3.x 当前实现状态为准，不再有 `/v3/graph/query`。

**目标**：让 `insgraph` 独立对外提供图谱/事实接口，`corekg` 不再保留占位。

**依赖**：任务 1、3、6、7、8、9、10。

**文件**

- `packages/modules/semantic/src/module.ts`：`createSemanticModule(deps)`。
- `packages/modules/curation/src/module.ts`：`createCurationModule(deps)`。
- `backend/insgraph/src/assembly.ts`：把 tenancy / permission / semantic / curation 接起来。
- `backend/insgraph/src/modules.ts`：导出 `modules`。
- `backend/insgraph/package.json`：新增 `@corekg/semantic`、`@corekg/curation`、`@corekg/tenancy`、`@corekg/permission` 的 `workspace:*` 依赖。
- `packages/contracts/src/api/graph.ts`、`packages/contracts/src/index.ts`。
- `backend/corekg/src/modules.ts`：确认不注册图谱路由。

**接口**

```ts
export interface SemanticModuleDeps {
  authenticator: (db: Db) => Authenticator;
  spaceDirectory: (db: Db) => SpaceDirectory;
  readFilter: (db: Db) => ReadFilter;
}
export function createSemanticModule(deps: SemanticModuleDeps): ModuleDefinition;

export interface CurationModuleDeps {
  authenticator: (db: Db) => Authenticator;
  spaceDirectory: (db: Db) => SpaceDirectory;
  publishPolicy: (db: Db) => PublishPolicyPort;
  targets: (db: Db) => PublishTargetsPort;   // semantic 的 createPublishTargets
}
export function createCurationModule(deps: CurationModuleDeps): ModuleDefinition;
```

- `Authenticator`、`SpaceDirectory`、`ReadFilter` 都由 `semantic` / `curation` 在自己的 application 层声明结构类型；装配层直接传入 tenancy / permission 的实现，不新增适配类。
- `createSemanticModule` 在 `register` 里用 `context.db` 构造仓储、服务与路由；`context.db` 为空时 warn 并跳过。
- `insgraph` 的模块顺序：`SemanticModule` → `CurationModule`；两者共用同一个 `authenticator(db)` 实例（装配层缓存一次），保证同一请求只解析一次主体。
- `backend/insgraph/src/assembly.ts` 只做端口接线，不写 SQL、不写业务规则；`targets` 传 semantic 的 `createPublishTargets`，`readFilter` 传 permission 的实现。
- 路由挂载：实体/关系/事实/事件/本体/图查询归 semantic；审核/发布归 curation。
- `corekg` 不注册 semantic/curation；`/v3/graph/*`、`/v3/facts` 自然 404，不返回 501。
- 任务 12 完成后，`assembly.ts` 追加 `createExtractionModule({ chat })`，`/v3/extractions` 归 `insgraph`；`chat` 由模型网关的公开 Port 提供。

**契约**

```ts
// packages/contracts/src/api/graph.ts
export interface GraphQueryRequest {
  space_public_ids: string[];
  start: { type: "entity"; public_id: string };
  depth?: number;
  edge_types?: string[];
  limit?: number;
  as_of?: string;
}
export interface GraphQueryResponse {
  nodes: Array<{ id: string; class: string; name: string; properties: Record<string, unknown> }>;
  edges: Array<{
    id: string; type: string; subject_id: string; object_id: string;
    properties: Record<string, unknown>; valid_from: string; valid_to: string | null;
  }>;
  projection_lag_ms: number;
  truncated: boolean;
  trace_id: string;
}
```

- 公开的 `class`、`type` 用本体名称，不用内部 ID。
- `trace_id` 从请求上下文取，不从请求体读。

**测试**

- 启动 `insgraph`，注册的模块名与路由清单符合预期。
- `corekg` 启动后 `/v3/graph/query` → 404。
- `insgraph` 不带 key → 401；别的 org 的 space → 404。
- 请求 `depth=4` → 400。

**完成判据**

- [ ] 两个服务共用 `/v3` 前缀，路由不重叠（图谱接口在 insgraph；但 insgraph 另挂了完整 tenancy 路由，需确认网关边界）。
- [ ] `pnpm --filter @corekg/insgraph typecheck` 通过（本轮未重跑，不能据此判通过）。

---

### 任务 12 抽取批次与候选（3.4）

> **2026-12-15 核对**：已落地 `passage.created` 自动触发与图谱显式补抽、entity/relation/fact/event 四类候选、严格 Zod、证据补写与幂等重跑；无 retry、无 `max_input_chars`/`budget_exceeded` 中止逻辑。

**目标**：一轮抽取产出 entity/relation/fact/event 四类候选，附证据，不直接写正式图谱。

**依赖**：第 5 条（jobs/事件）、第 6 条（模型网关）、第 10 条（Passage/证据）、任务 7。

**文件**

- `database/migrations/v3.1_0003__create_extraction.sql`
- `packages/modules/extraction/`：`domain/candidate.ts`、`application/extraction-service.ts`、`application/schema.ts`、`infrastructure/llm-extractor.ts`、`infrastructure/prompts.ts`、`infrastructure/postgres-extraction.repository.ts`、`interfaces/extraction.routes.ts`、`module.ts`
- `backend/workers/ts/src/main.ts`：注册 `extract` 队列消费者（若该文件尚未由第 5 条创建，本任务补最小启动器）。
- `tests/*`

`packages/modules/extraction/package.json` 依赖：`@corekg/framework`、`@corekg/shared`、`fastify`、`kysely`、`zod`；`ChatPort` 由装配层从模型网关注入，模块不直接连 provider。

**表**

```sql
CREATE TABLE extraction_runs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  document_version_id bigint NOT NULL REFERENCES document_versions(id),
  pipeline_version varchar(32) NOT NULL,
  model_profile_id bigint NOT NULL REFERENCES model_profiles(id),
  prompt_version varchar(32) NOT NULL,
  created_by bigint REFERENCES users(id),
  status varchar(16) NOT NULL DEFAULT 'pending',
  block_total integer NOT NULL DEFAULT 0,
  block_done integer NOT NULL DEFAULT 0,
  failed_blocks integer NOT NULL DEFAULT 0,
  failures jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_extraction_runs_status CHECK (status IN (
    'pending', 'running', 'succeeded', 'failed', 'budget_exceeded'
  ))
);
CREATE UNIQUE INDEX uk_extraction_runs_public_id ON extraction_runs(public_id);
CREATE UNIQUE INDEX uk_extraction_runs_version
  ON extraction_runs(document_version_id, pipeline_version, prompt_version);
CREATE INDEX idx_extraction_runs_space_status ON extraction_runs(space_id, status);

CREATE TABLE candidates (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  run_id bigint NOT NULL REFERENCES extraction_runs(id),
  target_type varchar(16) NOT NULL,
  payload jsonb NOT NULL,
  payload_hash varchar(64) NOT NULL,
  confidence numeric(4, 3) NOT NULL,
  evidence_ids bigint[] NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_candidates_target CHECK (target_type IN ('entity', 'relation', 'fact', 'event')),
  CONSTRAINT ck_candidates_status CHECK (status IN ('proposed', 'accepted', 'rejected', 'merged')),
  CONSTRAINT ck_candidates_confidence CHECK (confidence >= 0 AND confidence <= 1)
);
CREATE UNIQUE INDEX uk_candidates_public_id ON candidates(public_id);
CREATE UNIQUE INDEX uk_candidates_run_target_hash ON candidates(run_id, target_type, payload_hash);
CREATE INDEX idx_candidates_space_status ON candidates(space_id, status);
```

**接口**

```ts
export interface ExtractionRequest {
  orgId: Id; spaceId: Id;
  documentVersionId: Id;
  pipelineVersion: string;
  modelProfileId: Id;
  promptVersion: string;
}

export interface ExtractedCandidate {
  targetType: "entity" | "relation" | "fact" | "event";
  payload: unknown;
  confidence: number;
  evidenceIds: Id[];
}

export interface ChatPort {
  complete(input: {
    scene: "extraction"; modelProfileId: Id; system: string; prompt: string;
  }): Promise<{ content: string }>;
}

export interface ExtractorPort {
  extract(input: { passages: PassageSpan[]; modelProfileId: Id; promptVersion: string }):
    Promise<ExtractedCandidate[]>;
}

export function createExtractionModule(deps: { chat: (db: Db) => ChatPort }): ModuleDefinition;

export class ExtractionService {
  start(input: ExtractionRequest): Promise<{ runId: Id; reused: boolean }>;
  status(orgId: Id, publicId: string): Promise<ExtractionRun>;
}
```

**Zod schema（`application/schema.ts`）**

- 每类候选一个 `z.strictObject`，多余字段直接失败。
- 实体：`name`（1..200）、`class`、`aliases?`、`properties?`、`confidence`。
- 关系：`subject`、`relation_type`、`object`、`valid_from?`、`valid_to?`、`properties?`。
- 事实：`subject`、`predicate`、`value`（`string|number|time|bool` 判别联合）、`valid_from`、`valid_to?`。
- 事件：`event_type`、`subject`、`occurred_at`、`properties?`。
- `predicate` 用 `^[A-Za-z][A-Za-z0-9_]{0,63}$`。
- 失败样本写 `failures`，不静默丢弃；单批失败只累计 `failed_blocks`。

**执行约束**

- 已存在 `succeeded` 的同 `(document_version_id, pipeline_version, prompt_version)` → 直接复用，不重复调模型。
- `max_input_chars` 默认 200 万；超限整次 `budget_exceeded`，不产生半截候选。
- 按 Passage 分批 ≤4k token，并发 3；`payload_hash` 用规范化 JSON 的 SHA-256，保证重跑不翻倍。
- 抽取只写 `candidates`；实体/关系/事实/事件的落库由审核通过后调用 `semantic` 服务。

**路由**

| 方法 | 路径 |
| --- | --- |
| POST | `/v3/extractions` |
| GET | `/v3/extractions/{id}` |
| POST | `/v3/extractions/{id}/retry` |

**测试**

- 四类输出各一个正例；多字段、缺 `valid_from`、`confidence=1.5` → 解析失败进 `failures`。
- 同版本重跑复用已有 run。
- 同批重跑候选数量不翻倍。
- 超限输入 → `budget_exceeded`。

**完成判据**

- [x] `createExtractionModule` 已在 `insgraph` 注册，图谱抽取与查询路由可用（触发为 `/v3/graphs/:id/extractions`）。
- [x] 没有从抽取直接写 `entities` / `relations` / `facts` 的路径。
- [x] 每条候选至少一个 `evidence_id`；为空直接失败（runner 会补写 Passage 证据）。

---

### 任务 13 抽取 worker 消费者

> **2026-12-15 核对**：TS worker 消费 `graph.extract` job，并注册 `passage.created` 事件消费者（`packages/modules/extraction/src/application/consumers.ts`，注册名为 `extraction`）：按事件 `org_id/space_id` 定位非归档图谱，仅对当前 parsed 版本幂等建 run 并入队；非图谱 space/跨 space 版本忽略；显式触发保留补抽。

**目标**：`passage.created` 触发抽取，失败重试与幂等由 jobs/outbox 保证。

**依赖**：任务 12、第 5 条。

**文件**

- `packages/modules/extraction/src/interfaces/passage-created.consumer.ts`
- `backend/workers/ts/src/main.ts`
- `backend/workers/ts/package.json`：新增 `@corekg/extraction` 的 `workspace:*` 依赖。
- `packages/contracts/src/events/passage-created.ts`（若第 5 条未建）

**接口**

```ts
export const PassageCreatedConsumer: EventConsumer = {
  eventType: "passage.created",
  handle: async (event, deps) => { /* 解析 org/space/version，提交 extract job */ },
};
```

- 消费者只做入队，不在事件处理里跑模型；job 幂等键 `extract:{document_version_id}:{pipeline_version}:{prompt_version}`。
- 失败按 jobs 的重试策略退避；重复投递不产生第二个 run（唯一键兜底）。
- `corekg` 不直接调 `insgraph`；跨域只走事件。

**测试**

- 同一 `passage.created` 重复消费 → 一个 run。
- 事件 payload 缺 `document_version_id` → 死信，不崩溃进程。
- job 失败后重试仍复用同一 run。

**完成判据**

- [x] 不启 `insgraph` 也能消费事件并入队（TS worker 的 `passage.created` 消费者完成，单测与真实 PG 集成测试覆盖幂等与跨 space 隔离）。
- [x] 消费位点不因单条失败停住（outbox publisher 按事件/消费者记录 inbox 并重试，超限进 dead letter；job 由 TS worker 重试）。

---

### 任务 14 契约、SDK 与 MCP（4.2）

> **2026-12-15 核对**：契约/SDK/MCP 已落地；`query_graph` 参数与路径按图谱容器调整，`listEntities` 仅 SDK 导出。

**目标**：图谱与事实工具进 MCP/SDK，地址指向 `insgraph`；不复制 DTO。

**依赖**：任务 11。

**文件**

- `packages/contracts/src/api/graph.ts`、`fact.ts`、`entity.ts`（任务 11 已建 graph）。
- `packages/contracts/sdk/src/client.ts`：`corekgBaseURL`、`insgraphBaseURL` 必填。
- `packages/contracts/sdk/src/graph.ts`、`fact.ts`。
- `packages/contracts/tests/sdk.test.ts`。
- MCP 工具注册（`backend/corekg` 或独立 MCP 接口层，以第 4.2 条设计为准）。

**接口**

| Tool | 服务 | 路径 |
| --- | --- | --- |
| `retrieve` | corekg | `/v3/retrieval/query` |
| `resolve_context` | corekg | `/v3/context/resolve` |
| `get_evidence` | corekg | `/v3/evidences/{public_id}` |
| `query_graph` | insgraph | `/v3/graph/query` |
| `query_facts` | insgraph | `/v3/facts` |

- Tool 入参/出参与 HTTP 契约完全一致，不另设 DTO。
- 缺任一 base URL 时 SDK 启动报错，不回退到另一个服务。
- 错误码映射沿用 `packages/contracts/src/errors.ts`。

**测试**

- `query_graph` 请求/响应 round-trip 与 HTTP 契约一致。
- 只配 `corekgBaseURL` 调 `query_graph` → 启动即失败。
- 401/403/404/409/400 映射正确。

**完成判据**

- [x] 没有第二套图谱 DTO（图谱契约在 `packages/contracts/src/api`）。
- [x] MCP 工具不直连数据库。

---

### 任务 15 端到端验收

> **2026-12-15 核对**：M6 G6 已跑通 entity/relation 闭环与扫描件；四类候选、自动抽取、facts/events 审发已有单测/PG 集成测试；自动发布与 restricted ACL 未覆盖，本轮 M6 端到端未重跑。

**目标**：证明“抽取 → 审核 → 发布 → 带权限与时间的图查询”闭环成立。

**依赖**：任务 1–14。

**验收路径**

1. 建 org / workspace / space / API Key（第 3 条）。
2. 上传文档 → 解析 → Passage → 发 `passage.created`（第 7、10 条）。
3. worker 消费，产出四类候选；同一事件重复投递不产生第二个 run。
4. 审核通过低置信候选；高置信非敏感自动发布；发布记录可查。
5. 关系带 `valid_from/valid_to`，事实带 `valid_from/valid_to/recorded_at`。
6. `/v3/graph/query` 返回节点与边；`as_of` 过滤关系；`depth=4` → 400。
7. 受限实体对无授权主体不可见，对 allow 主体可见，对 deny 主体不可见。
8. `deprecate` 后图查询不再返回该对象。
9. `corekg` 不提供 `/v3/graph/query`、`/v3/facts`。
10. MCP `query_graph` / `query_facts` 走 `insgraph` 成功。

**命令**

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
TEST_DATABASE_URL=postgres://corekg:123456@localhost:5433/corekg_v3 pnpm test
```

**完成判据**

- [ ] 四项门禁全绿，且集成测试在真实 PG 16 上通过（本轮仅文档核对，未重跑）。
- [ ] 负向测试覆盖：无授权、显式 deny、跨空间、Key 越 scope、跨 org public_id（权限/读过滤存在测试，但尚未覆盖图查询行级 restricted/deny）。
- [x] 文档 `docs/design/V3_3.*` 与实际字段、接口、状态名一致（2026-12-15 已补当前实现状态与偏差）。

## 五、验收矩阵

| 设计条目 | 验收证据 |
| --- | --- |
| 3.1 实体与关系 | 幂等创建、归一化命中、合并解析、`as_of` 有效期 |
| 3.2 事实与事件 | 类型化值、冲突不覆盖、`as_of` 快照 |
| 3.3 本体 | 三层继承、最小平台本体、必填/类型/类匹配校验 |
| 3.4 抽取 | 四类候选、严格 Zod、预算中止、重跑幂等 |
| 3.5 消歧 | 候选去重、同事务合并、拆分只追加 |
| 3.6 发布审核 | 状态机、四类发布、撤销、冲突检测、发布审计 |
| 3.7 图存储与查询 | 递归 CTE、双向遍历、防环、深度/上限、权限下推、可替换 Port |
| 4.1 / 4.2 | `insgraph` 独立路由、SDK 双 base URL、MCP 工具 |

## 六、风险与回滚

- **递归 CTE 高扇出变慢**：v1 加 `statement_timeout=3s`、深度 3、结果 500 硬上限；压测不达标再上 AGE 适配器，不改 API。
- **本体词表不够**：最小平台本体只覆盖 Person/Organization/Product/Location/Event；客户行业词表未就绪时，未命中谓词进审核，不阻塞写入候选。
- **抽取成本**：按 Passage 分批 + 版本复用；同一版本不重复调模型。
- **权限规则漂移**：ACL 只由 permission 的 `ReadFilter` 实现一次；semantic 不写第二份条件，负向测试锁住。
- **迁移回滚**：forward-only；上线前备份，回滚走前滚修复，不写 down migration。

## 七、与现行计划的关系

- 本计划不重复第 1–13 条；只补图谱所需的前置（任务 1–3）与图谱主体（任务 4–15）。
- 第 11 条检索、第 12 条 Context 的图谱 item 在 3.7 落地后另开计划；本计划只保证 `/v3/graph/query` 与 `/v3/facts` 可用。
- 执行顺序：第 4 条 → 第 5 条 → 第 6 条 → 第 10 条 → 任务 1–8 → 任务 12 → 任务 9 → 任务 10–11 → 任务 13–15。

## 八、执行记录（2026-12-04）

已完成：任务 1、3、4、5、6、7（校验核心）、8。阻塞：任务 2（`packages/modules/permission` 不存在）、任务 9（需任务 12 的 `candidates`）、任务 10/11（需任务 2）、任务 12/13（需 jobs/outbox、model-gateway、documents/passages/evidences）、任务 14/15（下游）。

执行偏差：

- 任务 6 的 `module.ts` 依赖任务 7 的 `OntologyService`，否则只能写临时校验占位。因此先完成任务 7 的校验服务，再挂载任务 6 路由。
- `createPublishTargets` 从任务 6 移到任务 9：唯一消费者是 curation，`PublishTargetsPort` 与 payload 契约也在任务 9 定义；提前实现会冻结合同。
- 任务 7 的 `/v3/ontologies` 校验/发布路由移到任务 11：计划未给出请求/响应契约，且装配前无消费者；校验行为已由服务测试覆盖。
- 实体与事实的创建不再做本体校验：任务 7 要求“发布前校验，未命中进入审核”，创建产物是 `proposed`；关系仍按任务 6 校验关系类型与主体/客体类。
- 集成测试使用独立库 `corekg_v3_graph_test`（`TEST_DATABASE_URL` 守卫，缺环境 skip）。
