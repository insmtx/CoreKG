# 词表智能批量导入试点 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 `retrieval.lexicon` 的同义词增加「粘贴文本/上传文件 → 模型抽取 → 预览勾选 → 单事务批量写入」能力。

**Architecture:** 在 `packages/modules/retrieval` 内增加同步两段式导入：预览接口读取文本或 `.txt/.csv/.xlsx`，经 `ModelGatewayService.chat`（`scene: "extraction"`）抽取同义词组并校验标记；批量接口复用 `LexiconService` 与 Repository 的单事务写入。前端在 `LexiconPage` 新增独立导入弹窗组件复用该两段接口。

**Tech Stack:** TypeScript strict、Fastify、Kysely/sql、Zod contracts、`exceljs`、React + Ant Design + Vitest。

**Spec:** `docs/superpowers/specs/2026-12-18-lexicon-intelligent-import-design.md`

## Global Constraints

- 只做 `retrieval.lexicon` 的「同义词」导入；不改 `PluginManifest` schema，不做行业术语/标签/QA 导入。
- 写接口必须沿用现有 `authorize(principal, "write", namespaceId)` 与 `gate.requireEnabled(namespaceId, "retrieval.lexicon")`，且门控/鉴权在调用模型之前完成。
- 限制：文件 ≤ 1MB，提取文本 ≤ 20000 字符，模型输出最多 200 条。
- 批量写入必须单事务，全部成功或全部回滚；服务端重新校验，不信任前端预览。
- 不新增数据库迁移、不同步任务、不新增依赖服务；`exceljs` 只用已锁定的 `^4.4.0`。
- 不手改生成文件；模块对外只从包名导入；不改 `V2/`。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- 模型返回 Markdown 代码块包围或非法 JSON：必须报明确抽取错误，不能 500。
- 上传 `.CSV`（大写扩展名）、损坏 xlsx、空文件、超 1MB 文件、超 20000 字文本：都应返回明确 400。
- 无权用户或插件停用时调用导入：必须 403/409，且不发生模型调用。
- 批量含重复词或与库内冲突：整批回滚，不能只落一部分。
- 未配置 `extraction` 模型：返回明确 400/502 错误；不能用预览假数据绕过。

---

### Task 1: 契约 schema 与类型

**Files:**
- Modify: `packages/contracts/src/api/lexicon.ts`
- Modify: `packages/contracts/src/api/index.ts`
- Modify: `packages/contracts/src/index.ts`
- Test: `packages/contracts/tests/namespaces.test.ts`

**Interfaces:**
- Consumes: 现有 `lexiconCreateSchema`、`namespace_id` 约定。
- Produces:
  - `lexiconImportPreviewSchema`：`{ namespace_id: string(min 1), text: string(trim, 1..20000) }`
  - `lexiconBulkCreateSchema`：`{ namespace_id: string(min 1), items: Array<Omit<LexiconCreateRequest, "namespace_id">>(1..200) }`
  - `LexiconImportPreviewItem = { word: string; child_words: string[]; status: "ready" | "duplicate" | "invalid"; reason?: string }`
  - `LexiconImportPreviewResponse = { items: LexiconImportPreviewItem[]; total: number }`
  - `LexiconBulkCreateRequest`、`LexiconBulkCreateResponse = { created: number }`

- [ ] **Step 1: 写失败测试**

在 `packages/contracts/tests/namespaces.test.ts` 增加断言：
- `lexiconImportPreviewSchema.safeParse({ namespace_id: "ns1", text: " ".repeat(3) }).success === false`
- 20001 字符文本解析失败，20000 字符通过
- `lexiconBulkCreateSchema.safeParse({ namespace_id: "ns1", items: [] }).success === false`
- 201 项失败；`[{ word: "知识库", child_words: ["文档库"] }]` 通过

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/contracts test -- namespaces`
Expected: FAIL，新增导出不存在。

- [ ] **Step 3: 实现 schema/类型并从 `src/index.ts` 导出**

在 `lexicon.ts` 定义上述 schema（`child_words` 沿用 max 10、word max 64 的约束）和接口；在 `api/index.ts` 与 `src/index.ts` 按现有命名导出。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @corekg/contracts test -- namespaces`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/contracts/src/api/lexicon.ts packages/contracts/src/api/index.ts packages/contracts/src/index.ts packages/contracts/tests/namespaces.test.ts
git commit -m "feat(contracts): add lexicon import schemas"
```

---

### Task 2: 抽取解析、单事务批量写入与校验

**Files:**
- Create: `packages/modules/retrieval/src/domain/lexicon-import.ts`
- Modify: `packages/modules/retrieval/src/application/ports.ts`
- Modify: `packages/modules/retrieval/src/application/lexicon-service.ts`
- Modify: `packages/modules/retrieval/src/infrastructure/postgres-lexicon.repository.ts`
- Test: `packages/modules/retrieval/tests/lexicon-import.test.ts`
- Test: `packages/modules/retrieval/tests/lexicon.integration.test.ts`

**Interfaces:**
- Consumes: 现有 `LexiconService` 规范化/冲突翻译、`withPublicIdRetry`、`LexiconRepository`。
- Produces:
  - `parseSynonymExtraction(content: string): Array<{ word: string; childWords: string[] }>`：剥离 ```json 代码块后解析；非数组/元素非对象/`word` 非字符串/`child_words` 非字符串数组/超过 200 条抛 `AppError("invalid_argument", 400, "lexicon_import_extract_invalid")`。
  - `LexiconRepository.createMany(inputs: NewLexiconGroup[]): Promise<number>`：单个 `db.transaction()` 内按顺序插入全部主词与子词，返回写入主词数量。
  - `LexiconService.normalizeDraft(input: { word: unknown; childWords?: unknown }): { word: string; children: string[] }`：复用现有规则；主词空/超 64 字抛 `lexicon_word_invalid`；子词空/超 64 字或与主词相同抛 `lexicon_word_invalid` / `lexicon_child_equals_parent`；去重后超 10 个抛 `lexicon_children_too_many`。
  - `LexiconService.bulkCreate(input: { orgId; namespaceId; kind; createdBy; items: Array<{ word: unknown; childWords?: unknown; description?: unknown }> }): Promise<number>`：逐项规范化后调用 `repository.createMany`，唯一冲突翻译为 409 `lexicon_word_exists`。
  - `LexiconService.activeWords(orgId: number, namespaceId: number, kind: LexiconKind): Promise<Set<string>>`：返回该 Namespace 该 kind 全部 active 词（主词与子词）的小写集合。

- [ ] **Step 1: 写失败测试**

在 `tests/lexicon-import.test.ts`：
- 解析 ```json 代码块中的 `[{"word":"税","child_words":["tax"]}]` 得到 `[{ word: "税", childWords: ["tax"] }]`
- 非法 JSON、非数组、超 200 条分别抛 `lexicon_import_extract_invalid`
- 空 `child_words` 或缺省时返回 `[]`

在 `tests/lexicon.integration.test.ts`（`describe.skipIf(!url)`）：
- 成功批量创建 2 个同义词组，count 增加 2
- 批次第二项与已有词重复时抛 409，且第一项也未写入（事务回滚）

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/retrieval test -- lexicon`
Expected: FAIL，缺少 `parseSynonymExtraction` / `bulkCreate` / `createMany`。

- [ ] **Step 3: 实现解析、服务方法与事务写入**

Repository 中把现有 `create` 的插入逻辑提取为私有 `insertGroup(trx, input)`；`create` 调一次，`createMany` 在一个事务里循环调用。Service 中把现有 `normalizeWord` / `normalizeChildren` 的规则收敛到 `normalizeDraft`，`create`、`update`、`bulkCreate` 共用，避免规则漂移。`activeWords` 从 `repository.allActive` 过滤 kind 后映射小写词。

- [ ] **Step 4: 运行单测与集成测试确认通过**

Run: `pnpm --filter @corekg/retrieval test -- lexicon`
Expected: PASS（无 `DATABASE_URL` 时集成用例 skip，不报错）。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/retrieval/src/domain/lexicon-import.ts packages/modules/retrieval/src/application/ports.ts packages/modules/retrieval/src/application/lexicon-service.ts packages/modules/retrieval/src/infrastructure/postgres-lexicon.repository.ts packages/modules/retrieval/tests/lexicon-import.test.ts packages/modules/retrieval/tests/lexicon.integration.test.ts
git commit -m "feat(retrieval): bulk lexicon creation and extraction parsing"
```

---

### Task 3: 文件读取、抽取预览服务与路由装配

**Files:**
- Create: `packages/modules/retrieval/src/infrastructure/lexicon-file-reader.ts`
- Create: `packages/modules/retrieval/src/application/lexicon-import-service.ts`
- Modify: `packages/modules/retrieval/src/interfaces/lexicon.routes.ts`
- Modify: `packages/modules/retrieval/src/module.ts`
- Modify: `packages/modules/retrieval/package.json`
- Modify: `packages/modules/retrieval/tests/lexicon-api.test.ts`
- Modify: `packages/modules/retrieval/tests/lexicon-plugin-gate.test.ts`
- Modify: `packages/modules/retrieval/tests/lexicon-namespace.test.ts`
- Test: `packages/modules/retrieval/tests/lexicon-import-file.test.ts`

**Interfaces:**
- Consumes: Task 1 契约；Task 2 `parseSynonymExtraction`、`LexiconService.activeWords`、`LexiconService.bulkCreate`；现有鉴权/门控/Namespace 解析。
- Produces:
  - `readLexiconImportText(fileName: string, body: Buffer): Promise<string>`：仅接受 `.txt/.csv/.xlsx`（大小写不敏感），空/不支持/超过 1MB/解析失败分别抛 400 `lexicon_import_file_empty|lexicon_import_file_unsupported|lexicon_import_file_too_large|lexicon_import_file_unreadable`；结果为空抛 `lexicon_import_file_empty`，超过 20000 字符抛 `lexicon_import_text_too_long`。
  - `LexiconExtractionGateway`：
    ```ts
    export interface LexiconExtractionGateway {
      chat(input: {
        orgId: number;
        scene: "extraction";
        messages: Array<{ role: "system" | "user"; content: string }>;
        temperature?: number;
        maxTokens?: number;
      }): Promise<{ content: string }>;
    }
    ```
  - `LexiconImportService`：构造 `{ lexicon: LexiconService; gateway: LexiconExtractionGateway }`；`preview(input: { orgId; namespaceId; text }): Promise<LexiconImportPreviewResponse>`。调用 `chat` 参数 `scene: "extraction"`、`temperature: 0`、`maxTokens: 4000`；未配置模型时原样抛出 `ModelGatewayService` 的 `AppError("model_not_configured", 503, "model_not_configured")`；解析后用 `activeWords` 对批内/库内小写主词标 `duplicate`，单条规范化失败标 `invalid` + `reason`（错误 code），其余 `ready`；空结果抛 400 `lexicon_import_empty`。
  - 路由：
    - `POST /v3/lexicon/synonyms/import/preview`：JSON 走 `lexiconImportPreviewSchema`；multipart 字段 `namespace_id` + 文件字段 `file`（先做 1MB 上限检查再读取）。写权限 + 插件门控在模型调用前；返回预览响应。
    - `POST /v3/lexicon/synonyms/bulk`：`lexiconBulkCreateSchema`，写权限 + 门控，调用 `lexicon.bulkCreate({...kind:"synonym"})`，返回 `{ created }`。
    - `registerLexiconRoutes` 的 deps 增加 `importer: LexiconImportService`；`RetrievalGateway` 增加上述 `chat` 成员并由 `module.ts` 注入。

- [ ] **Step 1: 写失败测试**

`tests/lexicon-import-file.test.ts`：
- txt 读取返回原文，`.CSV` 表头/单元格拼成含制表符文本，xlsx 用 `exceljs` 现造并读取
- 不支持的 `.pdf`、空文件、损坏 xlsx、超 1MB、超 20000 字符分别得到对应 400 code

`tests/lexicon-api.test.ts`：
- 预览 JSON：授权通过后调用 fake importer，返回 `{ items, total }`
- 预览 multipart CSV（构造 boundary 表单）：`captured.previewText` 包含单元格文本
- `LexiconImportService.preview` 使用 fake gateway：markdown 代码块能解析；空数组 400 `lexicon_import_empty`；gateway 抛 `model_not_configured` 原样冒泡
- 无 `authorization` 401；插件停用 409 且 importer 未被调用
- bulk：捕获 `items`，返回 `{ created: 2 }`；空 items 400

`tests/lexicon-plugin-gate.test.ts` / `lexicon-namespace.test.ts` 更新注册依赖，断言停用插件时 `/synonyms/import/preview` 与 `/synonyms/bulk` 均为 409，GET 仍 200。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/retrieval test -- lexicon`
Expected: FAIL，路由/reader/service 不存在。

- [ ] **Step 3: 实现 reader、preview service、路由与模块装配**

`package.json` 增加 `exceljs` 与 `@fastify/multipart`（测试用；版本沿用 lockfile `^4.4.0` / `^9.4.0`）。路由用 `request.isMultipart()` 分流，`request.parts()` 读取；模块装配处直接把 `gateway.chat` 传给 `LexiconImportService`，不吞掉模型网关错误。测试 app 需先 `app.register(multipart)`（生产由已注册的 document 模块提供，`backend/corekg/src/modules.ts` 中 document 在 retrieval 之前，无需重复注册）。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @corekg/retrieval test -- lexicon`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/retrieval/src/infrastructure/lexicon-file-reader.ts packages/modules/retrieval/src/application/lexicon-import-service.ts packages/modules/retrieval/src/interfaces/lexicon.routes.ts packages/modules/retrieval/src/module.ts packages/modules/retrieval/package.json packages/modules/retrieval/tests/lexicon-import-file.test.ts packages/modules/retrieval/tests/lexicon-api.test.ts packages/modules/retrieval/tests/lexicon-plugin-gate.test.ts packages/modules/retrieval/tests/lexicon-namespace.test.ts
git commit -m "feat(retrieval): lexicon intelligent import preview and bulk routes"
```

---

### Task 4: 前端 API 与文案

**Files:**
- Modify: `frontend/web/src/api/v3/domains/lexicon.ts`
- Modify: `frontend/web/src/locales/zh-CN/pages.json`
- Modify: `frontend/web/src/locales/en-US/pages.json`
- Test: `frontend/web/tests/api-domains.test.ts`

**Interfaces:**
- Consumes: Task 1 契约类型；现有 `rest` / `multipart`。
- Produces:
  - `previewLexiconImport(input: { namespace_id: string; text: string }): Promise<LexiconImportPreviewResponse>` POST `/v3/lexicon/synonyms/import/preview`
  - `previewLexiconImportFile(namespaceId: string, file: File): Promise<LexiconImportPreviewResponse>` multipart 同路径，字段 `namespace_id`、`file`
  - `bulkCreateLexicon(kind: LexiconKind, input: LexiconBulkCreateRequest): Promise<LexiconBulkCreateResponse>`

- [ ] **Step 1: 写失败测试**

在 `api-domains.test.ts` 断言文本预览发送 JSON 到 `/v3/lexicon/synonyms/import/preview`；文件预览使用 FormData；批量发送到 `/v3/lexicon/synonyms/bulk`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/web test -- api-domains`
Expected: FAIL，导出不存在。

- [ ] **Step 3: 实现 API 函数并补中英文文案**

`lexicon` 文案新增键：`importButton`、`importTitle`、`importHint`、`importTextPlaceholder`、`importExtract`、`importExtracting`、`importPreviewTitle`、`importStatusReady`、`importStatusDuplicate`、`importStatusInvalid`、`importConfirm`、`imported`、`importFailed`、`importSaveFailed`、`importEmpty`。中文按现有术语写（如「批量导入」「识别」「可导入」「已存在」「无效」「导入 {{count}} 条」）。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @corekg/web test -- api-domains`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/api/v3/domains/lexicon.ts frontend/web/src/locales/zh-CN/pages.json frontend/web/src/locales/en-US/pages.json frontend/web/tests/api-domains.test.ts
git commit -m "feat(web): lexicon import api and copy"
```

---

### Task 5: 同义词页批量导入弹窗

**Files:**
- Create: `frontend/web/src/v3/pages/namespace/LexiconImportModal.tsx`
- Modify: `frontend/web/src/v3/pages/namespace/LexiconPage.tsx`
- Test: `frontend/web/tests/lexicon-page.test.tsx`

**Interfaces:**
- Consumes: Task 4 `previewLexiconImport`、`previewLexiconImportFile`、`bulkCreateLexicon`；`LexiconImportPreviewResponse`。
- Produces: `LexiconImportModal` props `{ namespaceId: string; onClose: () => void; onImported: () => void }`。

- [ ] **Step 1: 写失败测试**

在 `frontend/web/tests/lexicon-page.test.tsx`：
- 同义词 Tab 仅管理员且插件启用时显示「批量导入」按钮；停用时不存在。
- 打开弹窗 → 文本域输入 `税: tax, tariff` → 点「识别」→ 断言 POST `/v3/lexicon/synonyms/import/preview` body 为 `{ namespace_id: "ns1", text: ... }`。
- 预览返回 3 项（ready/duplicate/invalid）→ 默认勾选仅 ready → 点「导入 1 条」→ 断言 POST `/v3/lexicon/synonyms/bulk` body 仅含 ready 项, 成功后弹窗关闭并刷新列表。
- 识别失败返回 400 → 弹窗保留并显示错误信息。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/web test -- lexicon-page`
Expected: FAIL，导入按钮/弹窗不存在。

- [ ] **Step 3: 实现弹窗与页面入口**

弹窗内用 `Input.TextArea` 粘贴文本 + `Upload`（`beforeUpload={() => false}`, `accept=".txt,.csv,.xlsx"`，单文件）选文件；文件选中后直接调用 `previewLexiconImportFile`，文本点「识别」调用 `previewLexiconImport`。预览用 antd `Table` + `rowSelection`（`duplicate/invalid` 通过 `getCheckboxProps` 禁用），默认选中 `ready`。确认按钮文案带勾选数量，调用 `bulkCreateLexicon('synonyms', { namespace_id, items })`，`items` 仅取 `{ word, child_words }`。错误用 `Alert` 留在弹窗内。

`LexiconPage` 在 `kind === 'synonyms'` 且非只读时渲染「批量导入」按钮，打开弹窗；`onImported` 调 `refresh()`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @corekg/web test -- lexicon-page`
Expected: PASS。

- [ ] **Step 5: 全量完成检查并提交**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: 四条命令全部通过。

```bash
git add frontend/web/src/v3/pages/namespace/LexiconImportModal.tsx frontend/web/src/v3/pages/namespace/LexiconPage.tsx frontend/web/tests/lexicon-page.test.tsx
git commit -m "feat(web): batch import synonyms with intelligent preview"
```
