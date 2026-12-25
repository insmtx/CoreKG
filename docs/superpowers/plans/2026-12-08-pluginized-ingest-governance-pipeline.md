# 处理链插件化 v1（pipeline core）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **2026-12-25 取代注**：pipeline 已成为唯一入库链路（`PIPELINE_ENABLED` 与旧 `document.parsed → passage-index` 链路删除）；处理链相关插件门控（`processing.workflow`、阶段插件、`parser.*`、`chunker.*`）与空壳 manifest（`processing.workflow`、`transform.multimodal/asr`、`chunker.*`）已删除，Workflows 入口常驻。本计划涉及开关/双路径/处理链门控的描述为历史快照，不代表现行行为。现行设计：`docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`。

**Goal:** 把写死的 parse→passage 前置链改成由 `ProcessingProfile` 驱动、带持久化 run/step 账本与事件编排的插件流水线；本计划交付可跑通 parser→index→publish（excel 为 parser→publish）的核心链路、`PipelineStarter` 与 profile/run API，治理模块另立计划。

**Architecture:** 新增 `pipeline` 模块拥有 profile、run/step 账本、`PipelineStarter`、编排与 dispatcher；插件契约放 `@corekg/framework`；`processing` 注册 `parser-router`，`passage` 注册 `passage.index` 与 `passage.publish`（调用 `PassageService.publishVersion`），`document` 只注入 `PipelineStarter` 不实现 publish。事件做阶段间传输（`pipeline.step.requested/completed/failed`），账本是顺序/幂等/重放的真相源；重活仍走现有 `jobs`，不新增队列。`StageConfigResolver` 钩子预留给 Plan 2 的治理规则快照。

**Tech Stack:** TypeScript (strict)、Kysely + PostgreSQL、Vitest、fastify、现有 `@corekg/framework` 的 jobs/outbox/storage。

**Spec:** `docs/superpowers/specs/2026-12-08-pluginized-ingest-governance-design.md`

## Global Constraints

- 只从包名公开入口导入；不跨模块深层 import，跨阶段只走事件或注入 Port。
- 新表带 `org_id`、`space_id`，建 `(space_id, status)` 索引；迁移只增不改。
- 一次用例一个事务；不引入第二套队列/事件/存储。
- 事件 envelope：step 事件 `aggregate_type='pipeline_step'`、`aggregate_id=<step_id>`、`aggregate_version=1`；run 事件 `aggregate_type='pipeline_run'`、`aggregate_id=<run_id>`。
- `document.parsed` / `passage.created` / `document.deleted` 名称与关键字段不变。
- 权限复用 `space` 的 `read`/`write`，不扩 `ResourceType`。
- 所有命令以根 `package.json`/各包 `package.json` 为准；完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- 保存 profile 时未知 `plugin@version`、kind 不匹配、`supports` 与 `contentKind` 冲突必须 400，不能留到运行期。
- 同一 `document_version_id + profile_version` 重复启动/重投递不能产生两个 run 或重复推进。
- 阶段 job 耗尽重试时 run 不能永久 `running`：必须由阶段发 `pipeline.step.failed`。
- 跑中切换 profile/规则只能影响新 run，旧 run 用编译时快照。
- 跨 space 访问 profile/run 必须 403，不能先取后滤。
- excel 版本不得进入 transform/index；仍能发布。

---

### Task 0: 从 template 起 `pipeline` 包

**Files:**
- Create: `packages/modules/pipeline/package.json`、`tsconfig.json`、`tsconfig.build.json`、`src/index.ts`
- Modify: `docs/design/V3_0_模块索引.md`、`docs/V3_仓库目录划分.md`、`packages/modules/README.md` 或邻近 `AGENTS.md`（按仓库约定先登记新包；governance 行可一并登记为 Plan 2 后置）

**Interfaces:**
- Produces: `@corekg/pipeline` 可被 `pnpm --filter @corekg/pipeline test` 运行

- [ ] **Step 1: 复制 template 骨架**

以 `packages/modules/template` 为模板复制到 `packages/modules/pipeline`；`package.json` 的 `name` 改 `@corekg/pipeline`，补 `"test": "vitest run"` 与 `devDependencies` 里的 `vitest`/`vite`（与其它模块一致，版本照 `packages/modules/processing/package.json`）。`src/index.ts` 先留空导出。

- [ ] **Step 2: 安装并验证可运行**

Run: `pnpm install && pnpm --filter @corekg/pipeline typecheck`
Expected: PASS（空包可编译）

- [ ] **Step 3: 提交**

```bash
git add packages/modules/pipeline
git commit -m "chore(pipeline): scaffold module from template"
```

---

### Task 1: 插件契约与注册表（framework）

**Files:**
- Create: `packages/framework/src/plugins/types.ts`
- Create: `packages/framework/src/plugins/registry.ts`
- Create: `packages/framework/src/plugins/host.ts`
- Modify: `packages/framework/src/index.ts`（在 jobs/outbox 导出附近追加）
- Test: `packages/framework/tests/plugins-registry.test.ts`

**Interfaces:**
- Produces: `PluginKind`、`PluginManifest`（`configSchema: ZodType`）、`StepRequest`、`PluginHandler`、`PluginRegistry`、`InMemoryPluginRegistry`、`createPluginRegistry()`、`PluginHost`、`InProcessPluginHost`

- [ ] **Step 1: 写失败测试**

```ts
// packages/framework/tests/plugins-registry.test.ts
import { describe, expect, it } from "vitest";
import { createPluginRegistry } from "../src/plugins/registry.js";

const manifest = {
  name: "demo", version: "1.0.0", kind: "parser" as const,
  configSchema: z.object({}), inputs: ["source"], outputs: ["ir"], supports: ["text" as const],
};

describe("InMemoryPluginRegistry", () => {
  it("registers and resolves by name@version", () => {
    const registry = createPluginRegistry();
    registry.register(manifest, { handle: async () => {} });
    expect(registry.get("demo@1.0.0")?.manifest.name).toBe("demo");
    expect(registry.get("demo@2.0.0")).toBeUndefined();
  });
  it("rejects duplicate name@version", () => {
    const registry = createPluginRegistry();
    registry.register(manifest, { handle: async () => {} });
    expect(() => registry.register(manifest, { handle: async () => {} })).toThrow(/duplicate/);
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/framework test -- plugins-registry`
Expected: FAIL，找不到 `../src/plugins/registry.js`

- [ ] **Step 3: 实现类型与注册表**

`types.ts` 定义 `PluginKind = 'source'|'parser'|'transform'|'index'|'publisher'`；`PluginManifest` 字段：`name, version, kind, configSchema: ZodType, inputs: string[], outputs: string[], supports: Array<'text'|'excel'>`；`StepRequest` 字段：`runId, stepId, stepNo, orgId, spaceId, kind, plugin, pluginVersion, config, inputs`；`PluginHandler.handle(step): Promise<void>`。
`registry.ts` 用 `Map<string, {manifest, handler}>`，键 `${name}@${version}`，重复注册抛 `duplicate plugin <key>`；`createPluginRegistry()` 返回 `PluginRegistry`。
`host.ts` 定义 `PluginHost.execute(manifest, handler, step)`，v1 `InProcessPluginHost` 直接调用 handler，为后续沙箱/远程实现留接口。`configSchema` 直接使用 Zod schema（不引 ajv/JSON Schema 导出）。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/framework test -- plugins-registry`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/framework/src/plugins packages/framework/src/index.ts packages/framework/tests/plugins-registry.test.ts
git commit -m "feat(framework): plugin manifest and registry contract"
```

---

### Task 2: pipeline.* 事件 Schema

**Files:**
- Modify: `packages/contracts/src/events/registry.ts`
- Test: `packages/contracts/tests/events-pipeline.test.ts`（按现有 events 测试位置就近创建）

**Interfaces:**
- Produces: `parseEvent` 能校验 `pipeline.run.started`、`pipeline.step.requested`、`pipeline.step.completed`、`pipeline.step.failed`、`pipeline.run.completed`、`pipeline.run.failed`、`pipeline.run.blocked`、`document.unpublished`（blocked/unpublished 的消费方在 Plan 2 接入）

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { parseEvent } from "../src/events/index.js";

const base = {
  event_id: "e1", event_version: 1, aggregate_type: "pipeline_step",
  aggregate_id: "12", aggregate_version: 1, org_id: "1", space_id: "2",
  occurred_at: new Date().toISOString(), trace_id: "t1",
};

describe("pipeline events", () => {
  it("accepts step requested", () => {
    expect(parseEvent({ ...base, event_type: "pipeline.step.requested",
      payload: { run_id: "3", step_id: "12", step_no: 2, kind: "parser", plugin: "parser-router", plugin_version: "1.0.0" } }).event_type)
      .toBe("pipeline.step.requested");
  });
  it("rejects missing step_no", () => {
    expect(() => parseEvent({ ...base, event_type: "pipeline.step.requested", payload: { run_id: "3" } })).toThrow();
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/contracts test -- events-pipeline`
Expected: FAIL，未知事件类型

- [ ] **Step 3: 在 `eventRegistry` 追加**

`pipeline.run.started`：`{ run_id, document_version_id, profile_id, profile_version }`；`pipeline.step.requested`：`{ run_id, step_id, step_no, kind, plugin, plugin_version }`；`pipeline.step.completed`：`{ run_id, step_id, step_no, outputs, plugin, plugin_version }`；`pipeline.step.failed`：`{ run_id, step_id, step_no, error, retryable }`；`pipeline.run.completed`：`{ run_id, document_version_id }`；`pipeline.run.failed`：`{ run_id, error }`；`pipeline.run.blocked`：`{ run_id, error }`；`document.unpublished`：`{ document_id, version_id, reason }`。id 用 `internalIdSchema`，计数用 `z.number().int().nonnegative()`；step 事件 envelope 的 `aggregate_id` 必须用 `step_id`，run 事件用 `run_id`。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/contracts test -- events-pipeline`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/contracts/src/events/registry.ts packages/contracts/tests/events-pipeline.test.ts
git commit -m "feat(contracts): pipeline pipeline.* event schemas"
```

---

### Task 3: 迁移（profile + run/step ledger）

**Files:**
- Create: `database/migrations/v3.2_0001__create_processing_profiles.sql`
- Create: `database/migrations/v3.2_0002__create_pipeline.sql`
- Test: `packages/modules/pipeline/tests/migrations.test.ts`

**Interfaces:**
- Produces: 表 `processing_profiles`、`pipeline_runs`、`pipeline_steps`；列 `document_versions.profile_version`

- [ ] **Step 1: 写表结构与回滚无关的迁移**

`v3.2_0001` 建 `processing_profiles`（字段与索引照 spec §4.8）。`v3.2_0002` 建 `pipeline_runs`、`pipeline_steps`（`ck_pipeline_steps_kind` 含 `source/parser/transform/index/publisher`），并 `ALTER TABLE document_versions ADD COLUMN profile_version int NOT NULL DEFAULT 0;`。`v3.2_0003__create_governance.sql` 属 Plan 2，本计划不建；迁移编号可留空。

- [ ] **Step 2: 写守卫的迁移测试**

```ts
import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { fileURLToPath } from "node:url";
import { createDb, destroyDb, runMigrations } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const migrationsDir = fileURLToPath(new URL("../../../../database/migrations", import.meta.url));
describe.skipIf(!url)("pipeline migrations", () => {
  it("creates tables", async () => {
    const db = createDb(url!);
    await runMigrations(db, migrationsDir);
    const rows = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema='public' and table_name in ('processing_profiles','pipeline_runs','pipeline_steps')
    `.execute(db);
    expect(rows.rows).toHaveLength(3);
    await destroyDb(db);
  });
});
```

- [ ] **Step 3: 运行（有环境则验，无则 skip）**

Run: `pnpm --filter @corekg/pipeline test -- migrations`
Expected: PASS 或 skipped（未设 `TEST_DATABASE_URL`）

- [ ] **Step 4: 提交**

```bash
git add database/migrations/v3.2_0001__create_processing_profiles.sql database/migrations/v3.2_0002__create_pipeline.sql packages/modules/pipeline/tests/migrations.test.ts
git commit -m "feat(db): processing profiles and pipeline run ledger"
```

---

### Task 4: profile 校验与计划编译（纯函数）

**Files:**
- Create: `packages/modules/pipeline/src/domain/profile.ts`
- Create: `packages/modules/pipeline/src/domain/plan.ts`
- Test: `packages/modules/pipeline/tests/plan.test.ts`

**Interfaces:**
- Consumes: `PluginRegistry`、`PluginKind`
- Produces: `StageSpec`、`ProcessingProfile`、`PipelinePlan`、`validateProfileStages(stages, contentKind, registry)`、`compilePlan(profile): PipelinePlan`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { createPluginRegistry } from "@corekg/framework";
import { validateProfileStages } from "../src/domain/profile.js";
import { compilePlan } from "../src/domain/plan.js";

function registry() {
  const r = createPluginRegistry();
  r.register({ name: "parser-router", version: "1.0.0", kind: "parser", configSchema: z.object({ chain: z.array(z.enum(["mineru", "plaintext", "excel"])).min(1) }), inputs: ["source"], outputs: ["ir"], supports: ["text", "excel"] }, { handle: async () => {} });
  r.register({ name: "passage.index", version: "1.0.0", kind: "index", configSchema: z.object({ chunkerVersion: z.string().min(1), modelProfileId: z.number().int().positive().optional() }), inputs: ["ir"], outputs: ["passages"], supports: ["text"] }, { handle: async () => {} });
  r.register({ name: "passage.publish", version: "1.0.0", kind: "publisher", configSchema: z.object({}), inputs: ["passages"], outputs: [], supports: ["text", "excel"] }, { handle: async () => {} });
  return r;
}

describe("validateProfileStages", () => {
  it("accepts parser→index→publisher", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["mineru", "plaintext"] } },
      { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "heading-v1" } },
      { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
    ], "text", registry())).not.toThrow();
  });
  it("rejects unknown plugin", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "nope@1", config: {} },
      { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
    ], "text", registry())).toThrow(/unknown plugin/);
  });
  it("rejects invalid plugin config", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: [] } },
      { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
    ], "text", registry())).toThrow(/invalid config/);
  });
  it("rejects index in excel profile", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["excel"] } },
      { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "heading-v1" } },
      { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
    ], "excel", registry())).toThrow(/supports/);
  });
});

describe("compilePlan", () => {
  it("keeps stage order and version", () => {
    const plan = compilePlan({ id: 1, publicId: "p", orgId: 1, spaceId: 2, name: "default", version: 3, contentKind: "text", stages: [], isDefault: true });
    expect(plan.profileVersion).toBe(3);
    expect(plan.stages).toHaveLength(0);
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/pipeline test -- plan`
Expected: FAIL，模块不存在

- [ ] **Step 3: 实现**

`profile.ts`：`validateProfileStages` 规则——`parser` 必须首个且恰好一个；`publisher` 必须末个且恰好一个；`index` 至多一个且只允许 `text`；每个 `plugin@version` 必须能在 registry 找到，`manifest.kind` 与 `kind` 相等，`manifest.supports` 含 `contentKind`，并且用 `manifest.configSchema.safeParse` 校验每个 stage 的 `config`（失败抛 `profile_invalid: invalid config ...`）；`excel` 只允许 `parser`+`publisher`。违规抛 `profile_invalid: <reason>`。`plan.ts`：`compilePlan` 原样复制 ordered stages 与 `profileVersion`；`StageConfigResolver` 类型放 plan/ports，默认 identity，供 Plan 2 在编译期解析规则快照。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/pipeline test -- plan`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/pipeline/src/domain packages/modules/pipeline/tests/plan.test.ts
git commit -m "feat(pipeline): profile validation and plan compilation"
```

---

### Task 5: run/step 状态机（纯函数）

**Files:**
- Create: `packages/modules/pipeline/src/domain/run.ts`
- Test: `packages/modules/pipeline/tests/run-state.test.ts`

**Interfaces:**
- Produces: `RunStatus`、`StepStatus`、`PipelineStep`、`nextPending(steps)`、`advanceAfterComplete(steps, stepNo)`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { advanceAfterComplete, nextPending, type PipelineStep } from "../src/domain/run.js";

const step = (no: number, status: PipelineStep["status"]): PipelineStep =>
  ({ id: no, stepNo: no, kind: "parser", plugin: "p", pluginVersion: "1", config: {}, status });

describe("advanceAfterComplete", () => {
  it("returns next pending step no", () => {
    expect(advanceAfterComplete([step(1, "succeeded"), step(2, "pending")], 1)).toEqual({ next: 2 });
  });
  it("returns terminal when none left", () => {
    expect(advanceAfterComplete([step(1, "succeeded")], 1)).toEqual({ next: undefined });
  });
  it("nextPending returns lowest pending", () => {
    expect(nextPending([step(2, "pending"), step(1, "succeeded")])?.stepNo).toBe(2);
  });
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/pipeline test -- run-state`
Expected: FAIL

- [ ] **Step 3: 实现**

`run.ts` 定义 `RunStatus = 'running'|'succeeded'|'blocked'|'failed'|'canceled'`、`StepStatus = 'pending'|'running'|'succeeded'|'skipped'|'failed'|'blocked'`、`PipelineStep`、`nextPending` 按 `stepNo` 升序取第一个 `pending`、`advanceAfterComplete` 返回下一个 pending 或 `{ next: undefined }`。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/pipeline test -- run-state`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/pipeline/src/domain/run.ts packages/modules/pipeline/tests/run-state.test.ts
git commit -m "feat(pipeline): run and step state machine"
```

---

### Task 6: Postgres 仓储（profile/run/step）

**Files:**
- Create: `packages/modules/pipeline/src/application/ports.ts`
- Create: `packages/modules/pipeline/src/infrastructure/postgres-pipeline.repository.ts`
- Test: `packages/modules/pipeline/tests/pipeline-repository.test.ts`（`TEST_DATABASE_URL` 守卫）

**Interfaces:**
- Produces: `PipelineRepository`（方法见下）与 `PostgresPipelineRepository`

- [ ] **Step 1: 定义 Port**

```ts
export interface PipelineRepository {
  insertProfile(trx: Trx, input: InsertProfileInput): Promise<ProcessingProfile>;
  findProfileByPublicId(spaceId: number, publicId: string): Promise<ProcessingProfile | undefined>;
  findDefaultProfile(spaceId: number, contentKind: "text" | "excel"): Promise<ProcessingProfile | undefined>;
  listProfiles(spaceId: number): Promise<ProcessingProfile[]>;
  nextProfileVersion(trx: Trx, spaceId: number, name: string): Promise<number>;
  setDefault(trx: Trx, spaceId: number, contentKind: "text" | "excel", profileId: number): Promise<void>;
  createRun(trx: Trx, input: CreateRunInput): Promise<PipelineRun>;
  createSteps(trx: Trx, runId: number, stages: StageSpec[]): Promise<PipelineStep[]>;
  findRunByPublicId(spaceId: number, publicId: string): Promise<PipelineRun | undefined>;
  findRunByVersion(versionId: number, profileVersion: number): Promise<PipelineRun | undefined>;
  findSteps(runId: number): Promise<PipelineStep[]>;
  markStepRunning(trx: Trx, stepId: number): Promise<void>;
  markStepCompleted(trx: Trx, stepId: number, output: unknown): Promise<void>;
  markStepFailed(trx: Trx, stepId: number, error: string): Promise<void>;
  markStepBlocked(trx: Trx, stepId: number, error: string): Promise<void>;
  finishRun(trx: Trx, runId: number, status: RunStatus, error: string): Promise<void>;
}
```

- [ ] **Step 2: 写守卫的仓储测试**

断言：插入 profile 后 `findDefaultProfile` 能取；`createRun`+`createSteps` 后 `findSteps` 返回按 `stepNo` 有序；`markStepCompleted` 后状态为 `succeeded` 且 `output_ref` 写入。

- [ ] **Step 3: 实现仓储**

Kysely 查询映射到 `processing_profiles`/`pipeline_runs`/`pipeline_steps`；`findDefaultProfile` 过滤 `is_default AND status='active'`；`setDefault` 先把同 space/contentKind 的 `is_default` 置 false 再置目标 true（同一事务）。`markStepRunning/Completed/Failed` 与 `finishRun` 用条件更新（仅允许当前状态跃迁），供编排幂等；`createRun` 冲突 `(document_version_id, profile_version)` 时返回已有 run。

- [ ] **Step 4: 运行测试（无环境则 skip）**

Run: `pnpm --filter @corekg/pipeline test -- pipeline-repository`
Expected: PASS 或 skipped

- [ ] **Step 5: 提交**

```bash
git add packages/modules/pipeline/src/application/ports.ts packages/modules/pipeline/src/infrastructure/postgres-pipeline.repository.ts packages/modules/pipeline/tests/pipeline-repository.test.ts
git commit -m "feat(pipeline): postgres profile and run repository"
```

---

### Task 7: ProfileService + 路由

**Files:**
- Create: `packages/modules/pipeline/src/application/profile-service.ts`
- Create: `packages/modules/pipeline/src/interfaces/profile.routes.ts`
- Modify: `packages/modules/pipeline/src/module.ts`、`src/index.ts`
- Test: `packages/modules/pipeline/tests/profile-service.test.ts`

**Interfaces:**
- Consumes: `PipelineRepository`、`PipelineRegistry`
- Produces: `ProfileService.create/createVersion/activate/list/get/effective`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { createPluginRegistry } from "@corekg/framework";
import { ProfileService } from "../src/application/profile-service.js";

it("rejects invalid stages on create", async () => {
  const service = new ProfileService({ db: fakeDb, repository: fakeRepo, registry: createPluginRegistry() });
  await expect(service.create({ orgId: 1, spaceId: 2, actorId: 3, name: "default", contentKind: "text", stages: [{ kind: "parser", plugin: "nope@1", config: {} }] })).rejects.toThrow();
});
```

（`fakeDb`/`fakeRepo` 用最小内存桩，测试文件内定义。）

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/pipeline test -- profile-service`
Expected: FAIL

- [ ] **Step 3: 实现**

`create`：`validateProfileStages`（含每个 stage config 的 Zod 校验）→ `withTransaction` 内 `nextProfileVersion` → `insertProfile`；首个 profile 或缺默认时自动 `isDefault=true`。`createVersion`：按现有 profile 的 name 生成新 version，`validate` 后插入，不自动切默认（PUT 语义，旧版本不可变）。`activate`：`setDefault`。`effective`：`findDefaultProfile`，无则返回 `undefined`；内建 default 的懒建归 Task 8 `PipelineStarter.start`，不放在 API 读路径。路由用 fastify，鉴权复用 `space` `read/write`（`authorizer.require`），非法输入 400、跨 space 403；测试至少覆盖非法 stage/config 与跨 space 拒绝。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/pipeline test -- profile-service`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/pipeline/src/application/profile-service.ts packages/modules/pipeline/src/interfaces/profile.routes.ts packages/modules/pipeline/src/module.ts packages/modules/pipeline/src/index.ts packages/modules/pipeline/tests/profile-service.test.ts
git commit -m "feat(pipeline): profile service and routes"
```

---

### Task 8: 编排器（事件推进）

**Files:**
- Create: `packages/modules/pipeline/src/application/orchestrator.ts`
- Test: `packages/modules/pipeline/tests/orchestrator.test.ts`

**Interfaces:**
- Consumes: `PipelineRepository`、`OutboxWriter`、`PluginRegistry`、`StageConfigResolver`、`DocumentVersionPort`（写 `document_versions.profile_version` 与查询版本上下文）
- Produces: `PipelineOrchestrator.handleCompleted(event)`、`handleFailed(event)`、`start(input)`；`PipelineStarter` Port 实现；`StageConfigResolver` 默认 identity

- [ ] **Step 1: 写失败测试**

```ts
it("emits next requested after completed", async () => {
  const outbox = new FakeOutbox();
  const orch = new PipelineOrchestrator({ repository: fakeRepoWithSteps, outbox });
  await orch.handleCompleted({ run_id: "1", step_id: "11", step_no: 1 });
  expect(outbox.events.map((e) => e.event_type)).toContain("pipeline.step.requested");
});
it("finishes run when last step completes", async () => {
  const outbox = new FakeOutbox();
  await new PipelineOrchestrator({ repository: fakeRepoOneStep, outbox }).handleCompleted({ run_id: "1", step_id: "11", step_no: 1 });
  expect(outbox.events.map((e) => e.event_type)).toContain("pipeline.run.completed");
});
it("fails run on step failed", async () => {
  const outbox = new FakeOutbox();
  await new PipelineOrchestrator({ repository: fakeRepo, outbox }).handleFailed({ run_id: "1", step_id: "11", step_no: 1, error: "boom" });
  expect(outbox.events.map((e) => e.event_type)).toContain("pipeline.run.failed");
});
it("start is idempotent for same version+profile", async () => {
  // 两次 start 只创建一个 run / 一组 steps；第二次返回已有 run
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/pipeline test -- orchestrator`
Expected: FAIL

- [ ] **Step 3: 实现**

`start(input)`（`PipelineStarter` 实现，导出给组合根）：按 `contentKind` 找默认 profile；没有则用内建默认 stages 懒建 `processing_profiles` 行；经 `PluginRegistry` 校验并用 `StageConfigResolver.resolve`（默认 identity）生成每个 step 的 config 快照与 `config_hash`（SHA-256）；事务内创建 run+steps、写 `document_versions.profile_version`、append `pipeline.run.started` 与首个 `pipeline.step.requested`，同时将该 step 标 `running`。若 `(document_version_id, profile_version)` 已存在 run，直接返回已有 run，不重复建 steps/发事件。
`handleCompleted`：事务内只对当前 run/step 的 `pending|running` 条件更新 `markStepCompleted` → `findSteps` → `advanceAfterComplete`；有 next 则 `markStepRunning` + append `pipeline.step.requested`（`aggregate_id=nextStep.id`，payload 带 step_id/plugin/config）；无 next 则 `finishRun('succeeded')` + append `pipeline.run.completed`。`handleFailed`：只对非终态 run 生效；`markStepFailed` + `finishRun('failed')` + `pipeline.run.failed`（`step.failed` 已是终态，不按 retryable 重启）。重复/乱序事件命中已终态或非当前 step 时直接忽略，不重复推进。所有事件在业务事务内由 `PostgresOutboxWriter` 追加。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/pipeline test -- orchestrator`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/pipeline/src/application/orchestrator.ts packages/modules/pipeline/tests/orchestrator.test.ts
git commit -m "feat(pipeline): event-driven orchestrator with durable ledger"
```

---

### Task 9: dispatcher（step.requested → 插件 handler）

**Files:**
- Create: `packages/modules/pipeline/src/application/dispatcher.ts`
- Test: `packages/modules/pipeline/tests/dispatcher.test.ts`

**Interfaces:**
- Consumes: `ConsumerRegistry`、`PluginRegistry`、`PluginHost`、`PipelineRepository`、`OutboxWriter`
- Produces: `registerPipelineDispatcher(consumers, plugins, deps)`

- [ ] **Step 1: 写失败测试**

```ts
it("routes to the matching plugin handler", async () => {
  const consumers = new ConsumerRegistry();
  const plugins = createPluginRegistry();
  const seen: string[] = [];
  plugins.register({ name: "p", version: "1", kind: "parser", configSchema: z.object({}), inputs: [], outputs: [], supports: ["text"] }, { handle: async (s) => { seen.push(`${s.runId}:${s.stepNo}`); } });
  registerPipelineDispatcher(consumers, plugins, deps);
  const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
  await handler({ ...eventBase, event_type: "pipeline.step.requested", payload: { run_id: "1", step_id: "9", step_no: 2, kind: "parser", plugin: "p", plugin_version: "1" } });
  expect(seen).toEqual(["1:2"]);
});
it("records terminal failure on unknown plugin instead of retrying forever", async () => {
  const consumers = new ConsumerRegistry();
  registerPipelineDispatcher(consumers, createPluginRegistry(), deps);
  const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
  await handler({ ...eventBase, event_type: "pipeline.step.requested", payload: { run_id: "1", step_id: "9", step_no: 1, kind: "parser", plugin: "x", plugin_version: "1" } });
  expect(deps.outbox.events.map((e) => e.event_type)).toContain("pipeline.step.failed");
});
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/pipeline test -- dispatcher`
Expected: FAIL

- [ ] **Step 3: 实现**

`registerPipelineDispatcher(consumers, plugins, deps)` 注册 consumer 名 `pipeline-dispatcher` 到 `pipeline.step.requested`；从 payload 拼 `${plugin}@${plugin_version}` 查 registry，找不到时在事务内标记 step failed 并 append `pipeline.step.failed`（`aggregate_id=step_id`）后正常返回，避免 outbox 无限重试/死信导致 run 永远 `running`；找到则通过 `PluginHost.execute` 调用 handler。handler 自身抛出的瞬时错误继续抛出，由 outbox 重试。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/pipeline test -- dispatcher`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/pipeline/src/application/dispatcher.ts packages/modules/pipeline/tests/dispatcher.test.ts
git commit -m "feat(pipeline): step dispatcher"
```

---

### Task 10: passage 拆分 index/publish

**Files:**
- Modify: `packages/modules/passage/src/application/passage-service.ts`
- Test: `packages/modules/passage/tests/index-build.test.ts`

**Interfaces:**
- Produces: `PassageService.buildVersion({ versionId, actorId?, publish?: boolean })`，`publish=false` 时只切块/embedding/证据/置 indexed，不 `SwitchCurrent`、不作废旧版本、不发 `passage.created`
- Produces: `PassageService.publishVersion({ versionId, actorId? })`：text 版本切当前版本、作废旧版本、发 `passage.created`；excel 版本仅切当前版本（无 passages，不发 `passage.created`）；旧版本失效统一在这里完成，`document` 不再有第二套 publish

- [ ] **Step 1: 写失败测试**

断言：`buildVersion({ publish: false })` 后 `setIndexStatus` 到 `indexed`，但不调用 `switchCurrentVersion`、不发 `passage.created`；随后 `publishVersion` 才调用 `switchCurrentVersion` 并发 `passage.created`。（用现有测试的内存桩，参照 `tests/` 现有 passage-service 测试。）

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/passage test -- index-build`
Expected: FAIL，尚无 `publish` 参数与 `publishVersion`

- [ ] **Step 3: 实现**

把 `buildVersion` 中"switch + invalidate previous + emit passage.created"移到新 `publishVersion`；`buildVersion` 增加 `publish?: boolean`（默认 `true` 保持旧行为，pipeline 传 `false`）。`publishVersion` 复用 `findVersionContext` + `switchCurrentVersion` + `invalidateVersion` + `emit('passage.created')`（excel 仅走 `switchCurrentVersion`，不写证据/不发 `passage.created`）。证据写入留在 `buildVersion`。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/passage test -- index-build`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/passage/src/application/passage-service.ts packages/modules/passage/tests/index-build.test.ts
git commit -m "refactor(passage): split index build from publish"
```

---

### Task 11: document `PipelineStarter` 接入

**Files:**
- Modify: `packages/modules/document/src/application/ports.ts`
- Modify: `packages/modules/document/src/application/document-service.ts`（`enqueueParse`）
- Modify: `packages/modules/document/src/module.ts`（`DocumentModuleDeps` 注入 `pipelineStarter`）
- Test: `packages/modules/document/tests/pipeline-starter.test.ts`

**Interfaces:**
- Produces: `PipelineStarter.start(input)` Port，`enqueueParse` 在注入 starter 时改调它；未注入时沿用 `parseQueue`（老路径）
- 不新增 `PublishService`：publish 归 `passage.publish`（Task 10/13）

- [ ] **Step 1: 写失败测试**

断言：`DocumentService.create` 与 `addVersion` 在注入 `pipelineStarter` 时调用 `starter.start` 且不再调用 `parseQueue.enqueue`；未注入时仍走 `parseQueue.enqueue`。

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/document test -- pipeline-starter`
Expected: FAIL

- [ ] **Step 3: 实现**

`ports.ts` 加 `PipelineStarter { start(input:{ orgId; spaceId; documentId:number; versionId:number; mimeType:string; fileName:string; contentKind:'text'|'excel' }): Promise<void> }`（contentKind 可由 mime/fileName 路由，或由 starter 内部解析）。`DocumentService` 构造参数加可选 `pipelineStarter`；`enqueueParse` 优先用它，覆盖 `create` 与 `addVersion` 两条路径（source 同步经 `addVersion` 复用）。`createDocumentIngest`/`createDocumentModule` 透传该依赖；不给 `document` 加 publish 逻辑。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/document test -- pipeline-starter`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/document/src/application packages/modules/document/src/module.ts packages/modules/document/tests/pipeline-starter.test.ts
git commit -m "feat(document): accept pipeline starter port for ingest"
```

---

### Task 12: processing 注册 parser-router 插件

**Files:**
- Create: `packages/modules/processing/src/plugins/parser-router-plugin.ts`
- Modify: `packages/modules/processing/src/index.ts`
- Modify: `packages/modules/processing/src/application/parse-service.ts`（enqueue 接收可选 `pipeline:{runId, stepId, stepNo, chain}`；`complete`/`completeExcel`/`fail` 发 `pipeline.step.completed`/`failed`）
- Test: `packages/modules/processing/tests/parser-router-plugin.test.ts`

**Interfaces:**
- Produces: `parserRouterManifest`、`createParserRouterHandler(deps)`；handler 读 `step.config.chain` 与版本 mime，提交 `parse`/`parse_excel` job，payload 带 `runId/stepId/stepNo`；manifest `supports: ['text','excel']`、configSchema 校验 `chain: ('mineru'|'plaintext'|'excel')[]`

- [ ] **Step 1: 写失败测试**

断言：handler 用 pdf mime 时提交 `parse` 且 payload 含 `runId/stepId/stepNo`；用 `text/plain` 时同样提交；用 `text/csv`/excel 时提交 `parse_excel`；chain 不支持该 mime 时直接失败并发 `pipeline.step.failed`；completeExcel 也发 `pipeline.step.completed`。

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/processing test -- parser-router-plugin`
Expected: FAIL

- [ ] **Step 3: 实现**

`parser-router-plugin.ts` 导出 manifest（`kind:'parser'`、`supports:['text','excel']`、Zod `configSchema`）与 handler；内部复用 `routeParser`，但受 `step.config.chain` 限制（不在链内的解析器视为不支持；mime 路由到 excel 时只接受 `chain` 含 `excel`）。`ParseService.enqueue` 接收 pipeline 元数据并写入 job payload（pipeline 路径 idempotency key 用 `parse:{runId}:{stepNo}`，老路径保留 `parse:{versionId}`）；`complete`/`completeExcel` 在事务里额外 append `pipeline.step.completed`（payload 含 `step_id`、`plugin: 'parser-router'`、`plugin_version`、`outputs:{ir_uri}`），`fail` 直接 append `pipeline.step.failed`（终态），并保留 `document.parsed`/`document.parsed_failed`。Python 回调失败是终态，不发重试。需同步扩展 `ParseJob`/processing repository 的 payload 读取以带回 `runId/stepId/stepNo`。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/processing test -- parser-router-plugin`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/processing/src/plugins packages/modules/processing/src/application/parse-service.ts packages/modules/processing/src/index.ts packages/modules/processing/tests/parser-router-plugin.test.ts
git commit -m "feat(processing): parser-router plugin and step events"
```

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/processing test -- parser-router-plugin`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/processing/src/plugins packages/modules/processing/src/application/parse-service.ts packages/modules/processing/src/index.ts packages/modules/processing/tests/parser-router-plugin.test.ts
git commit -m "feat(processing): parser-router plugin and step events"
```

---

### Task 13: passage index + publish 插件注册

**Files:**
- Create: `packages/modules/passage/src/plugins/index-plugin.ts`
- Create: `packages/modules/passage/src/plugins/publish-plugin.ts`
- Modify: `packages/modules/passage/src/index.ts`
- Test: `packages/modules/passage/tests/index-plugin.test.ts`、`publish-plugin.test.ts`

**Interfaces:**
- Produces: `passageIndexManifest` + handler（提交 `index` job，payload 带 `versionId/runId/stepId/stepNo`）；`passagePublishManifest` + handler（调 `PassageService.publishVersion` 并发 `pipeline.step.completed`）
- manifests：`kind` 分别为 `index`/`publisher`，`configSchema` 用 Zod（index 校验 `chunkerVersion`/`modelProfileId`，publish 接受空对象）；publish `supports: ['text','excel']`

- [ ] **Step 1: 写失败测试**

断言：passage index handler 提交 `index` job 且 payload 含 `versionId/runId/stepId/stepNo`；`buildVersion({publish:false})` 完成后（job handler）发 `pipeline.step.completed`（`aggregate_id=stepId`）；publish handler 调 `publishVersion` 后发 `pipeline.step.completed`，失败时发 `pipeline.step.failed`。

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/passage test -- index-plugin`
Expected: FAIL

- [ ] **Step 3: 实现**

passage index handler：`PostgresJobQueue.submit({ queue:'index', jobType:'document.index', idempotencyKey:`index:${runId}:${stepNo}`, payload:{ versionId, runId, stepId, stepNo } })`（同一版本换 profile 生成新 run 时 key 不同，不会命中旧成功 job）；老路径 `PassageIndexEnqueuer` 保持 `index:${versionId}:v1`；`INDEX_JOB_TYPE` 的 worker handler 在 `buildVersion({publish:false})` 完成后发 `pipeline.step.completed`（带 `step_id`），只在 `job.attempts >= job.maxAttempts` 的失败分支发 `pipeline.step.failed`（中间重试不终结 run）。publish handler：调用 `PassageService.publishVersion({versionId, actorId})` 后在同一事务/紧随事务写 `outputs` 并 append `pipeline.step.completed`；报错发 `pipeline.step.failed`。两个 manifest 的 `kind` 分别为 `index`/`publisher`。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/passage test -- index-plugin`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/modules/passage/src/plugins packages/modules/passage/src/index.ts packages/modules/passage/tests/index-plugin.test.ts packages/modules/passage/tests/publish-plugin.test.ts
git commit -m "feat(passage): index and publish plugins"
```

---

### Task 14: 组合根装配与灰度开关

**Files:**
- Modify: `backend/corekg/src/modules.ts`
- Modify: `backend/workers/ts/src/handlers.ts`
- Modify: `backend/workers/ts/src/main.ts`（如默认队列需覆盖 parse/index）
- Modify: `packages/modules/pipeline/src/module.ts`
- Modify: `packages/modules/passage/src/application/consumers.ts`（旧 `document.parsed → index` 消费按开关注册）
- Test: `backend/workers/ts/tests/assembly.test.ts`

**Interfaces:**
- Consumes: 各模块导出的 manifest 与 handler 工厂
- Produces: `createPipelineModule({ registry, ... })`；`PIPELINE_ENABLED` 决定 register 路由/consumer 与 `PipelineStarter` 注入

- [ ] **Step 1: 写失败测试**

断言：`createPluginRegistry()` 在装配后包含 `parser-router@1.0.0`、`passage.index@1.0.0`、`passage.publish@1.0.0`；`PIPELINE_ENABLED=true` 时 `document` 使用 `PipelineStarter` 且旧 `document.parsed → index` 消费未注册；`PIPELINE_ENABLED=false` 时回退旧 `parseQueue` 与旧消费、不注册 pipeline consumer。

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @corekg/workers test -- assembly`
Expected: FAIL

- [ ] **Step 3: 实现**

corekg：用 `createPluginRegistry()` 只注册 manifests（`parserRouterManifest`/`passageIndexManifest`/`passagePublishManifest`），传给 pipeline 模块供保存期校验；不注册 consumers/handlers；但需构造 `PipelineStarter` 注入到所有 `DocumentService`/`createDocumentIngest` 构造点（`backend/corekg/src/modules.ts` 现有两处 + document module 一处），使 API 上传也能创建 run。workers：注册 manifests + handlers（parser/index/publish），`registerPipelineDispatcher` + `PipelineOrchestrator` 消费者，传给 pipeline 模块；同样注入 `PipelineStarter` 到其 document ingest；`PIPELINE_ENABLED=false` 时跳过 pipeline consumer 注册、document 回退 `parseQueue`、passage 注册旧 `document.parsed` 消费；开启时跳过旧消费。两者的 `JOB_QUEUES` 需包含 `parse`/`parse_excel`/`index`（或部署配置明确覆盖），默认值变更需同步部署文档。两者都从组合根注入，避免模块互相 import。

- [ ] **Step 4: 运行测试**

Run: `pnpm --filter @corekg/workers test -- assembly`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add backend/corekg/src/modules.ts backend/workers/ts/src/handlers.ts packages/modules/pipeline/src/module.ts backend/workers/ts/tests/assembly.test.ts
git commit -m "feat: wire pipeline registry and orchestrator with feature flag"
```

---

### Task 15: 端到端（守卫）集成测试

**Files:**
- Create: `tests/integration/tests/pipeline.test.mjs`（按现有黑盒测试格式）
- Modify: `tests/integration/run.mjs`（在 `ORDER`/名称映射登记 `pipeline`）

**Interfaces:**
- Consumes: 通过 `tests/integration` 的 compose 启动的 corekg + workers；`PIPELINE_ENABLED=true` 与相应 `JOB_QUEUES`

- [ ] **Step 1: 写 e2e**

上传一个 `text/plain` 文档 → 轮询直到 `pipeline_run` `succeeded` → 断言 `pipeline_steps` 顺序为 parser→index→publish 且均 `succeeded` → `document_versions.index_status='indexed'` → 检索能命中该内容。再上传一个 excel 文件 → 断言 run 阶段为 parser→publish（无 index）且成功后当前版本切换。必要时直接查 PG 断言账本（沿用 integration 现有 SQL 辅助方式）。

- [ ] **Step 2: 运行（需 `tests/integration/.env`）**

Run: `pnpm test:integration -- --only=pipeline`
Expected: PASS（无环境时按现有约定 skip）

- [ ] **Step 3: 提交**

```bash
git add tests/integration/tests/pipeline.test.mjs tests/integration/run.mjs
git commit -m "test: pipeline ingest end-to-end"
```

---

## 后续计划（不在本计划内）

- **Plan 2：governance 模块**——`v3.2_0003__create_governance.sql`（`governance_rules`/`governance_findings`）、`pipelines` 的 `StageConfigResolver` 注入治理规则快照解析、文档级 transform 插件（PII/normalize/classify/quality）与配置校验、findings 审核接口、语料级 dedup/quality consumer 与发布后撤回（`document.unpublished`）、`pipeline.run.blocked` 终态。等本计划落地、契约稳定后再写。
- 观测、`/v3/pipeline-runs/{id}/retry`、profile 按目录/mime 覆盖、沙箱 `PluginHost`：各自后续。

## 自审记录

- Spec 覆盖：插件契约、profile、run/step、编排、dispatcher、parser/index/publish、灰度、权限（space）、事件 envelope 均有任务。
- 已裁决：`configSchema` v1 用 Zod schema（不引 ajv/JSON Schema）；`config_hash` 在 Task 8 `start` 时对 `step.config` 做 SHA-256 写入；publisher 统一由 `passage.publish` 调用 `PassageService.publishVersion`（Task 10/11/13），`document` 不实现 PublishService；excel v1 进入账本（parser + publish，Task 12/13/15）；`PipelineStarter` 由 Task 8 实现并由 Task 11/14 注入。
- 已知后置：`/v3/pipeline-runs/{id}/retry` 接口与重跑失败步逻辑 Plan 1 暂不暴露 HTTP，但账本复用语义已固定（同 run 重跑）；语料级治理与 `pipeline.run.blocked` 属 Plan 2。
