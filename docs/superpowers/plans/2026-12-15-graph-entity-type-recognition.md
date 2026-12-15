# 图谱实体类型快捷识别 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在图谱编辑页通过“快捷识别”把自由文本交给大模型解析成实体类型，预览编辑后复用现有模板接口批量创建。

**Architecture:** `semantic` 模块新增统一识别场景注册与 `POST /v3/recognitions` 路由，经模型网关现有 `chat`（`extraction` 场景）调用模型并用 Zod 严格校验输出；`insgraph` 装配模型网关后注入 `semantic`。前端在 `GraphEditPage` 增加弹窗：粘贴 → 识别 → 可编辑预览（重名默认跳过）→ `importTemplate` 批量提交。

**Tech Stack:** TypeScript strict、Fastify、Zod、Vitest、React、Ant Design、pnpm workspace。

**Spec:** `docs/superpowers/specs/2026-12-15-graph-entity-type-recognition-design.md`

## Global Constraints

- 新代码只进 `backend/`、`frontend/`、`packages/`、`docs/`，遵守 Singer 分层：`interfaces → application → domain`，不新增基础设施通道。
- 模型调用复用模型网关现有 `chat`，第一版使用 `scene: "extraction"`，不新增模型场景/迁移。
- 模型输出用 Zod 严格校验；非法 JSON/字段不合格直接报错，不猜结果。
- 前端不复制后端业务校验，只做预览编辑与提交；不覆盖已有同名类型。
- 不要暂存/提交工作区里已有的无关改动（`GraphListPage.tsx`、`v3-graph-list.test.tsx`、另一个 spec）；每个任务的 `git add` 只列本任务文件。
- 完成后必须通过 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- 模型返回 Markdown 代码块包裹的 JSON：应能剥离围栏后正常解析；裸 JSON 也应通过。
- 模型返回非 JSON、缺字段或类型不合法：返回 502 `recognition_invalid_output`，不得返回半截 items。
- 粘贴内容为空白、超长或未知 scene：返回 400 `invalid_argument`，不调用模型。
- 已存在的同名类型（大小写/首尾空白差异）：预览默认不勾选，即使勾选也不会提交重名项；用户改名后可提交。
- 模型网关未配置 / 配额不足 / 调用失败：错误回传给前端展示，不吞掉、不创建任何类型。

---

### Task 1: 识别场景注册与解析服务

**Files:**
- Create: `packages/modules/semantic/src/application/recognition-service.ts`
- Test: `packages/modules/semantic/tests/recognition-service.test.ts`

**Interfaces:**
- Consumes: `@corekg/framework` 的 `AppError`、`@corekg/shared` 的 `Id`。
- Produces:
  - `RecognitionGateway.chat(input: { orgId: Id; scene: "extraction"; messages: Array<{ role: "system" | "user" | "assistant"; content: string }>; temperature?: number; maxTokens?: number }): Promise<{ content: string }>`
  - `RecognizedGraphTag = { name: string; description: string; properties: Array<{ name: string; type: "string" | "number" | "time" | "bool"; required: boolean }> }`
  - `RecognitionResult = { items: RecognizedGraphTag[] }`
  - `RecognitionService(gateway: RecognitionGateway).recognize(input: { orgId: Id; scene: string; input: string; context?: Record<string, unknown> }): Promise<RecognitionResult>`

- [ ] **Step 1: Write the failing test**

Test with a fake `RecognitionGateway` recording calls:
  - valid raw JSON `{"items":[{"name":"Material","description":"材料","properties":[]}]}` returns `{ items: [{ name: "Material", description: "材料", properties: [] }] }`; gateway called with `scene: "extraction"`, `temperature: 0`, messages containing `"Material"` in system/user.
  - fenced ` ```json\n{"items":[...]}\n``` ` parses the same.
  - missing `properties` defaults to `[]`; missing `description` defaults to `""`.
  - `"not json"` or `{"items":[{"name":""}]}` rejects with `AppError` code `recognition_invalid_output`, status `502`.
  - blank input rejects `AppError` `invalid_argument` 400 without calling gateway.
  - unknown scene rejects `AppError` `invalid_argument` 400 without calling gateway.

```ts
// packages/modules/semantic/tests/recognition-service.test.ts
import { describe, expect, it } from "vitest";
import { RecognitionService, type RecognitionGateway } from "../src/application/recognition-service.js";

function gatewayOf(content: string) {
  const calls: Parameters<RecognitionGateway["chat"]>[0][] = [];
  const gateway: RecognitionGateway = {
    async chat(input) {
      calls.push(input);
      return { content };
    },
  };
  return { gateway, calls };
}

describe("RecognitionService", () => {
  it("parses graph entity types from raw JSON", async () => {
    const { gateway, calls } = gatewayOf(
      JSON.stringify({ items: [{ name: "Material", description: "材料", properties: [] }] }),
    );
    const result = await new RecognitionService(gateway).recognize({
      orgId: 1,
      scene: "graph_entity_types",
      input: "Material 材料",
    });
    expect(result.items).toEqual([{ name: "Material", description: "材料", properties: [] }]);
    expect(calls[0]).toMatchObject({ orgId: 1, scene: "extraction", temperature: 0 });
    expect(JSON.stringify(calls[0]?.messages)).toContain("Material 材料");
  });

  it("strips a json code fence and applies defaults", async () => {
    const { gateway } = gatewayOf(
      '```json\n{"items":[{"name":"Process"}]}\n```',
    );
    const result = await new RecognitionService(gateway).recognize({
      orgId: 1,
      scene: "graph_entity_types",
      input: "Process",
    });
    expect(result.items).toEqual([{ name: "Process", description: "", properties: [] }]);
  });

  it("rejects invalid model output", async () => {
    const { gateway } = gatewayOf("not json");
    await expect(
      new RecognitionService(gateway).recognize({
        orgId: 1,
        scene: "graph_entity_types",
        input: "x",
      }),
    ).rejects.toMatchObject({ code: "recognition_invalid_output", status: 502 });
  });

  it("rejects blank input and unknown scene without calling the model", async () => {
    const { gateway, calls } = gatewayOf('{"items":[]}');
    const service = new RecognitionService(gateway);
    await expect(service.recognize({ orgId: 1, scene: "graph_entity_types", input: "  " }))
      .rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(service.recognize({ orgId: 1, scene: "other", input: "x" }))
      .rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    expect(calls).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/semantic test -- recognition-service`
Expected: FAIL，模块 `recognition-service.js` 不存在。

- [ ] **Step 3: Implement `recognition-service.ts`**

- 场景注册表 `SCENES: Record<string, Scene>`，仅有 `"graph_entity_types"`：
  - `buildMessages(input, context)`：system 提示词要求“从文本识别实体类型，仅输出严格 JSON `{\"items\":[{\"name\",\"description\",\"properties\":[{\"name\",\"type\",\"required\"}]}]}`；type 只能是 string/number/time/bool；只有用户明确列出属性名/类型时才填 properties，否则 []；保留原名称与说明，不扩展类型”；user 内容为输入文本（有 context 时附 JSON）。
  - `parse(content)`：去掉首尾空白及可选 ` ```json ... ``` ` / ` ``` ... ``` ` 围栏后 `JSON.parse`，用 Zod `strictObject` 校验 `items` 数组（最多 100 条）；`name` 1..64、`description` 默认 `""`、properties 默认 `[]` 且每项 `{ name: 1..64, type: enum, required: boolean default false }`；空 name 拒绝。解析/校验失败抛 `new AppError("recognition_invalid_output", 502, "model returned invalid recognition output")`。
- `recognize` 校验 `scene` 在注册表内、`input.trim()` 非空（否则 `new AppError("invalid_argument", 400, ...)`），调用 `gateway.chat({ orgId, scene: "extraction", messages, temperature: 0, maxTokens: 2000 })`，返回 `scene.parse(result.content)`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/semantic test -- recognition-service`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/modules/semantic/src/application/recognition-service.ts packages/modules/semantic/tests/recognition-service.test.ts
git commit -m "feat(semantic): add recognition scene registry and service"
```

---

### Task 2: 识别 HTTP 路由与 insgraph 模型网关装配

**Files:**
- Modify: `packages/modules/semantic/src/interfaces/schemas.ts`（新增 `recognizeBody`）
- Create: `packages/modules/semantic/src/interfaces/recognition.routes.ts`
- Modify: `packages/modules/semantic/src/module.ts`、`packages/modules/semantic/src/index.ts`
- Modify: `backend/insgraph/package.json`、`backend/insgraph/src/modules.ts`
- Modify: `frontend/web/vite.config.ts`
- Modify: `deployment/build/nginx.conf`、`deployment/build/README.md`
- Modify: `docs/design/V3_3.3_本体.md`
- Test: `packages/modules/semantic/tests/recognition.routes.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `RecognitionService`、`RecognitionGateway`；`interfaces/http.ts` 的 `parseBody`、`Authenticator`。
- Produces: `POST /v3/recognitions`，body `{ scene: "graph_entity_types", input: string (1..20000), context?: Record<string, unknown> }`（`z.strictObject`），返回 `{ items: RecognizedGraphTag[] }`；`SemanticModuleDeps` 新增必填 `gateway: () => RecognitionGateway`。

- [ ] **Step 1: Write the failing route test**

```ts
// packages/modules/semantic/tests/recognition.routes.test.ts
import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { RecognitionService, type RecognitionGateway } from "../src/application/recognition-service.js";
import { registerRecognitionRoutes } from "../src/interfaces/recognition.routes.js";
import type { Authenticator } from "../src/interfaces/http.js";

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};

function server(gateway: RecognitionGateway) {
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerRecognitionRoutes(app, {
    recognitions: new RecognitionService(gateway),
    authenticator,
  });
  return app;
}

describe("POST /v3/recognitions", () => {
  it("returns recognized graph entity types", async () => {
    const app = server({
      chat: async () => ({
        content: JSON.stringify({
          items: [{ name: "Material", description: "材料", properties: [] }],
        }),
      }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "Material 材料" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ name: "Material", description: "材料", properties: [] }],
    });
    await app.close();
  });

  it("rejects blank input and unknown fields with 400", async () => {
    const app = server({ chat: async () => ({ content: '{"items":[]}' }) });
    const blank = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "   " },
    });
    expect(blank.statusCode).toBe(400);
    const typo = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "x", scence: "y" },
    });
    expect(typo.statusCode).toBe(400);
    await app.close();
  });

  it("surfaces invalid model output as 502", async () => {
    const app = server({ chat: async () => ({ content: "oops" }) });
    const response = await app.inject({
      method: "POST",
      url: "/v3/recognitions",
      payload: { scene: "graph_entity_types", input: "x" },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ code: "recognition_invalid_output" });
    await app.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/semantic test -- recognition.routes`
Expected: FAIL，`recognition.routes.js` 不存在。

- [ ] **Step 3: Implement route and wiring**

- `schemas.ts`:
```ts
export const recognizeBody = z.strictObject({
  scene: z.enum(["graph_entity_types"]),
  input: z.string().trim().min(1).max(20000),
  context: z.record(z.string(), z.unknown()).optional(),
});
```
- `recognition.routes.ts`: `RecognitionRouteDeps { recognitions: RecognitionService; authenticator: Authenticator }`；`registerRecognitionRoutes(app, deps)` 注册 `POST /v3/recognitions`，`preHandler: authenticate`，`parseBody` 后用 `principalOf(request).orgId` 调 `recognitions.recognize`，直接返回结果。
- `module.ts`: `SemanticModuleDeps` 加 `gateway: () => RecognitionGateway`；register 中 `const recognitions = new RecognitionService(deps.gateway())` 并 `registerRecognitionRoutes(app, { recognitions, authenticator })`。
- `index.ts`: 导出 `RecognitionService` 及 `RecognitionGateway`、`RecognizedGraphTag`、`RecognitionResult` 类型，导出 `registerRecognitionRoutes`（如需供测试）和 `SemanticModuleDeps` 更新后不变。
- `backend/insgraph/package.json`: dependencies 加 `@corekg/integrations: workspace:*`、`@corekg/model-gateway: workspace:*`；执行 `pnpm install --lockfile-only` 更新锁文件。
- `backend/insgraph/src/modules.ts`: 仿照 `backend/corekg/src/modules.ts` 加模块级 holder `const modelGateway: { services?: ModelGatewayServices } = {}`；模块数组在 semantic 之前加入：
```ts
createModelGatewayModule({
  driver: new OpenAiCompatibleDriver(),
  authenticator: (db) => createTenancyAuthenticator(db),
  onServices: (services) => {
    modelGateway.services = services;
  },
}),
```
并在 `createSemanticModule` deps 加：
```ts
gateway: () => {
  const services = modelGateway.services;
  if (services === undefined) {
    throw new AppError("internal_error", 500, "model_gateway_not_ready");
  }
  return services.gateway;
},
```
- 路由分流：`frontend/web/vite.config.ts` 在 `'/v3'` 前加 `'/v3/recognitions': insgraphProxy`；`deployment/build/nginx.conf` 的 insgraph 前缀正则加 `recognitions`；`deployment/build/README.md` 的转发前缀列表加 `/v3/recognitions`。
- 文档：`docs/design/V3_3.3_本体.md` 当前实现状态与接口表补一行 `POST /v3/recognitions`（scene `graph_entity_types`，LLM 识别实体类型，不直接写库）。

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm --filter @corekg/semantic test -- recognition && pnpm --filter @corekg/insgraph typecheck`
Expected: 两个识别测试文件通过，insgraph typecheck PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/modules/semantic/src/interfaces/schemas.ts packages/modules/semantic/src/interfaces/recognition.routes.ts packages/modules/semantic/src/module.ts packages/modules/semantic/src/index.ts packages/modules/semantic/tests/recognition.routes.test.ts backend/insgraph/package.json backend/insgraph/src/modules.ts pnpm-lock.yaml frontend/web/vite.config.ts deployment/build/nginx.conf deployment/build/README.md docs/design/V3_3.3_本体.md
git commit -m "feat(insgraph): expose POST /v3/recognitions for graph entity types"
```

---

### Task 3: 前端快捷识别弹窗与批量创建

**Files:**
- Modify: `frontend/web/src/api/v3/domains/graph.ts`
- Create: `frontend/web/src/v3/pages/graph/RecognizeTagsModal.tsx`
- Modify: `frontend/web/src/v3/pages/graph/GraphEditPage.tsx`
- Test: `frontend/web/tests/v3-graph-recognition.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 `POST /v3/recognitions`；现有 `importTemplate(graphId, { tags, edges })`、`GraphProperty`。
- Produces:
  - graph api：`RecognizedGraphTag { name: string; description: string; properties: GraphProperty[] }`；`recognizeGraphEntityTypes(input: string): Promise<{ items: RecognizedGraphTag[] }>`（POST `/v3/recognitions`，body `{ scene: "graph_entity_types", input }`）。
  - `RecognizeTagsModal(props: { open: boolean; graphId: string; existingNames: string[]; onClose: () => void; onImported: () => Promise<void> })`。

- [ ] **Step 1: Write the failing UI test**

Mock `../src/api/v3/domains/graph`：
`getGraph` 返回 `{ public_id:'g1', name:'材料图谱', description:'', status:'active', space_id:'s1', ontology:{public_id:'o1',version:1}, created_at:'', updated_at:'' }`；
`listTags` 返回 `{ version:1, items:[{ tag_id:1, tag_name:'Material', description:'材料', properties:[] }] }`；`listEdges` 返回 `{version:1, items:[]}`；
`recognizeGraphEntityTypes` 返回 `{ items: [{ name:'Material', description:'材料', properties:[] }, { name:'Process', description:'工艺', properties:[] }] }`；
`importTemplate` 为 `vi.fn(async () => ({ version: 2 }))`。

用 `MemoryRouter initialEntries=['/graph/edit?id=g1']` + `App` 渲染 `GraphEditPage`（参考 `frontend/web/tests/v3-graph-list.test.tsx` 的 `matchMedia` stub 与 `act` 写法）：
  - 点击文本含“快捷识别”的按钮，在 textarea 输入 `Material 材料\nProcess 工艺`，点击“开始识别”，等待后断言 `recognizeGraphEntityTypes` 被调用且参数为输入文本。
  - 预览中出现 `Material` 与 `Process` 两行；`Material` 行显示“已存在”且复选框未选中（`checked === false`）；`Process` 行复选框选中。
  - 点击“批量创建”，断言 `importTemplate` 被调用为 `('g1', { tags: [{ name:'Process', description:'工艺', properties:[] }], edges: [] })`，不包含 `Material`。
  - 另测识别失败：`recognizeGraphEntityTypes` reject `new Error('model_gateway_not_ready')` 时页面展示错误消息且不调用 `importTemplate`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web test -- v3-graph-recognition`
Expected: FAIL，快捷识别按钮不存在。

- [ ] **Step 3: Implement API and modal**

- `graph.ts`: 加上述类型和函数，复用 `rest`。
- `RecognizeTagsModal.tsx`:
  - 内部状态 `step: 'input' | 'preview'`、`input`、`recognizing`、`submitting`、`rows: Array<{ key: string; name: string; description: string; properties: GraphProperty[]; selected: boolean }>`。
  - 输入步骤：`Input.TextArea`（placeholder 提示粘贴实体类型说明），底部“开始识别”按钮（`loading={recognizing}`，输入 trim 为空时禁用）；识别成功进入 preview，把每条转成 row，`selected = !existingSet.has(name.trim().toLowerCase())`；失败 `message.error(error.message)` 留在输入步骤。
  - 预览步骤：`Table` 行含复选框、可编辑名称 `Input`、可编辑描述 `Input`、序列化属性只读展示；当前名称（trim+小写）在 existingNames 中时行显示 `Tag color="orange"` 文案“已存在”并禁用该行复选框；支持删除行。
  - 提交：取 `selected && name.trim() !== '' && !existingSet.has(name.trim().toLowerCase())` 的行映射为 `{ name: name.trim(), description, properties }`；空则按钮禁用；调用 `importTemplate(graphId, { tags, edges: [] })`，成功后 `message.success('已批量创建')`、`onImported()`、`onClose()`；失败 `message.error(error.message)` 并保留预览。
  - 弹窗底部按钮随步骤切换：输入步骤“开始识别”；预览步骤“返回修改”“批量创建”；`confirmLoading` 仅提交时。
- `GraphEditPage.tsx`: 实体类型卡片 extra 增加 `<Button onClick={() => setRecognizeOpen(true)}>快捷识别</Button>`，状态 `recognizeOpen`，渲染 `RecognizeTagsModal`，`existingNames={tags.map((tag) => tag.tag_name)}`，`onImported={load}`。

- [ ] **Step 4: Run test and checks**

Run: `pnpm --filter @corekg/web test -- v3-graph-recognition && pnpm --filter @corekg/web typecheck`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/api/v3/domains/graph.ts frontend/web/src/v3/pages/graph/RecognizeTagsModal.tsx frontend/web/src/v3/pages/graph/GraphEditPage.tsx frontend/web/tests/v3-graph-recognition.test.tsx
git commit -m "feat(web): add smart recognition for graph entity types"
```

---

### Task 4: 全量校验与收尾

**Files:**
- 仅修复上列任务引入的问题；不改无关文件。

- [ ] **Step 1: Run repository checks**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: 全部退出码 0。

- [ ] **Step 2: Fix any failures confined to this feature, rerun until green, then commit fixes if any.**

- [ ] **Step 3: Report actual output**（贴出四项命令结果摘要）。
