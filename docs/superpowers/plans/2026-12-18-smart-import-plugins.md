# 插件智能录入推广 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `PluginManifest` 声明智能录入能力，并为 `retrieval.lexicon` 行业术语、`document.tags`、`document.qa`、`semantic.graph` 交付“文本/文件 → 模型抽取 → 预览勾选 → 单事务批量写入”的完整入口。

**Architecture:** `packages/framework/src/import/` 提供文件读取、multipart 解析、JSON 数组抽取与上限常量；各业务模块保留自己的提示词、字段校验、预览状态机与事务写入。`PluginManifest.import` 随 Namespace 插件响应暴露给前端；前端提取通用 `SmartImportModal`，四个页面各自传入列、API 与文案。图谱批量写入扩展 `GraphTransactions` scope，在单事务内复用节点、创建关系。

**Tech Stack:** TypeScript strict、Fastify、Kysely/Postgres、Zod contracts、`exceljs`、`@fastify/multipart`、React + Ant Design + Vitest。

**Spec:** `docs/superpowers/specs/2026-12-18-smart-import-plugins-design.md`

## Global Constraints

- 仅覆盖 `document.tags`、`retrieval.lexicon`（同义词 + 行业术语）、`document.qa`、`semantic.graph`；不改 `V2/`、不新增数据库迁移、不新增同步任务。
- 统一限制：文件 ≤ 1MB（`1024 * 1024`）、提取文本 ≤ 20000 字符、模型输出最多 200 条；支持 `.txt/.csv/.xlsx`。
- 模型统一 `scene: "qa"`、`temperature: 0`、`maxTokens: 4000`；未配置模型沿用模型网关 `model_not_configured`（503），不做降级。
- 所有 preview/bulk 路由先做 Namespace/图解析、`write` 权限、对应插件门控，之后才解析文件文本或调用模型；模型调用不得发生在鉴权/门控失败之前。
- 批量写入服务端重新校验，不信任前端预览；必须单事务，任一条失败整批回滚。
- 模块公开边界只从 `packages/modules/<context>/src/index.ts` 导出；基础设施只用 `packages/framework`、`packages/integrations` 既有能力，不另起连接池/日志器。
- 前端改动同步维护 `zh-CN`、`en-US`、`zh-TW`、`fr-FR` 四份 `pages.json` 的 `v3.namespace` key 集合一致。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`，以及离线栈本地重建冒烟。

## Review Focus

- **multipart 超限/多文件/缺文件**：上传超过 1MB、多个文件或缺少文件时，应在进入模型前返回明确 400；对应测试放 Task 1 与各插件路由测试。
- **并发生成或模型重复导致批量冲突**：预览之后出现重名/重复关系时，批量必须整体回滚、不得留半批数据；对应测试放 Task 4（标签）与 Task 6（图谱）。
- **模型输出非 JSON、超 200 条或字段类型错误**：预览必须返回明确抽取错误，不能写库或崩溃；对应测试放 Task 1/Task 3/Task 4/Task 5/Task 6。
- **图谱跨类型/自关系/未知本体项**：未知类型、边类型与端点类型不匹配、自关系、已存在关系必须在预览标 `invalid`/`duplicate`，批量重新校验失败时回滚；对应测试放 Task 6。
- **插件停用或无写权限时调用模型**：四个插件的 preview 在鉴权或门控失败时不得调用模型；对应路由测试放 Task 3/Task 4/Task 5/Task 6。

## File Structure

- 共享基础设施：`packages/framework/src/import/{limits,gateway,file-reader,multipart,extract}.ts`，由 `packages/framework/src/index.ts` 导出。
- 插件声明：`packages/framework/src/plugins/{types,validate}.ts`、`packages/contracts/src/api/plugins.ts`、`packages/modules/plugin/src/application/plugin-service.ts`、四个模块的 `src/plugins/*-plugin*.ts`。
- 词表术语：`packages/contracts/src/api/lexicon.ts`、`packages/modules/retrieval/src/{domain/lexicon-import.ts,application/lexicon-import-service.ts,application/lexicon-service.ts,interfaces/lexicon.routes.ts,module.ts}`。
- 标签：`packages/contracts/src/api/tags.ts`、`packages/modules/document/src/{domain/tag.ts,application/tag-service.ts,application/tag-import-service.ts,application/ports.ts,infrastructure/postgres-tag.repository.ts,interfaces/tag.routes.ts,module.ts}`。
- QA：`packages/contracts/src/api/qa.ts`、`packages/modules/document/src/{domain/qa-pair.ts,application/qa-pair-service.ts,application/qa-pair-import-service.ts,infrastructure/postgres-qa-pair.repository.ts,interfaces/qa-pair.routes.ts,module.ts}`。
- 图谱：`packages/contracts/src/api/graph.ts`、`packages/modules/semantic/src/{domain/graph-import.ts,application/graph-import-service.ts,application/graph-ports.ts,application/ports.ts,infrastructure/postgres-relation.repository.ts,interfaces/graph.routes.ts,module.ts}`。
- 前端：`frontend/web/src/v3/components/SmartImportModal.tsx`、四个页面及薄弹窗包装组件、`frontend/web/src/api/v3/domains/{lexicon,tags,qa,graph}.ts`、四份 `locales/*/pages.json`。
- 离线模型：`deployment/demo/fake-model.mjs` 与 `deployment/demo/fake-model.test.mjs`。

---

### Task 1: Framework 共享导入基础设施

**Files:**
- Create: `packages/framework/src/import/limits.ts`, `gateway.ts`, `file-reader.ts`, `multipart.ts`, `extract.ts`
- Modify: `packages/framework/src/index.ts`, `packages/framework/package.json`
- Test: `packages/framework/tests/import.test.ts`

**Interfaces:**
- Produces:
  - `IMPORT_MAX_FILE_BYTES = 1024 * 1024`、`IMPORT_MAX_TEXT_CHARS = 20_000`、`IMPORT_MAX_ITEMS = 200`
  - `ImportModelGateway.chat({ orgId, scene: "qa", messages, temperature?, maxTokens? }): Promise<{ content: string }>`
  - `readImportText(fileName: string, body: Buffer, options?: { errorPrefix?: string; maxFileBytes?: number; maxTextChars?: number }): Promise<string>`
  - `readImportMultipart(request: FastifyRequest, options?: { errorPrefix?: string; maxFileBytes?: number }): Promise<{ file: { name: string; mimeType: string; body: Buffer }; fields: Record<string, string> }>`
  - `stripCodeFence(content: string): string`
  - `parseImportArray(content: string, options: { maxItems: number; errorCode: string }): unknown[]`
- 错误码规则：`readImportText` 用 `${prefix}_file_unsupported`、`${prefix}_file_empty`、`${prefix}_file_too_large`、`${prefix}_file_unreadable`、`${prefix}_text_too_long`（`errorPrefix` 默认 `"import"`）；`readImportMultipart` 保留 `file_required`、`multiple_files`，超限用 `${prefix}_file_too_large`。

- [ ] **Step 1: Write failing tests** in `packages/framework/tests/import.test.ts`: txt 读取、未支持扩展名、空文件、>1MB、>20000 字符、损坏 xlsx；`parseImportArray` 的代码块、非数组、超上限自定义错误码；Fastify + `@fastify/multipart` 下字段+文件、缺文件 `file_required`、多文件 `multiple_files`、流式超 1MB 抛 `${prefix}_file_too_large`。
- [ ] **Step 2: Run test to verify it fails:** `pnpm --filter @corekg/framework exec vitest run tests/import.test.ts`；预期模块不存在。
- [ ] **Step 3: Implement** 五个文件并从 `packages/framework/src/index.ts` 导出；`file-reader.ts` 按扩展名读取 `.txt/.csv/.xlsx`（`.csv/.xlsx` 取首个 sheet 转制表符行，空行剔除，沿用现有 `exceljs` 单元格文本读取逻辑）；`multipart.ts` 逐个分片累计字节，超过 `maxFileBytes` 立即抛错；`extract.ts` 先 `stripCodeFence` 再 `JSON.parse`，校验数组且长度 ≤ `maxItems`，失败抛 `AppError("invalid_argument", 400, errorCode)`。在 `packages/framework/package.json` 加入 `exceljs: "^4.4.0"` 与 `@fastify/multipart: "^9.4.0"`。
- [ ] **Step 4: Run test to verify it passes:** 同 Step 2 命令，全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/framework/src/import packages/framework/src/index.ts packages/framework/package.json packages/framework/tests/import.test.ts pnpm-lock.yaml && git commit -m "feat(framework): add shared smart import primitives"`

### Task 2: PluginManifest 导入能力声明与暴露

**Files:**
- Modify: `packages/framework/src/plugins/types.ts`, `validate.ts`, `packages/framework/tests/plugins-catalog.test.ts`
- Modify: `packages/contracts/src/api/plugins.ts`, `packages/contracts/tests/plugins.test.ts`
- Modify: `packages/modules/plugin/src/application/plugin-service.ts`, `packages/modules/plugin/tests/plugin-service.test.ts`
- Modify: `packages/modules/document/src/plugins/document-plugins.ts`, `packages/modules/retrieval/src/plugins/retrieval-plugins.ts`, `packages/modules/semantic/src/plugins/semantic-graph-plugin.ts`
- Modify docs: `docs/design/V3_0_命名空间与插件架构.md`, `docs/decisions/2026-12-04-v3-baseline.md`
- Test: 对应插件 manifest 测试文件（`document/tests/plugin-gate.test.ts`、`retrieval/tests/lexicon-plugin-gate.test.ts`、`semantic/tests/plugin-gate.test.ts`）

**Interfaces:**
- Produces:
  ```ts
  export type PluginImportFormat = "txt" | "csv" | "xlsx";
  export interface PluginImportTarget { key: string; previewPath: string; bulkPath: string }
  export interface PluginImportCapability {
    formats: PluginImportFormat[];
    maxFileBytes: number;
    maxTextChars: number;
    maxItems: number;
    targets: PluginImportTarget[];
  }
  // PluginManifest 增加可选字段 import?: PluginImportCapability
  ```
- `NamespacePluginResponse` 增加可选 snake_case `import?: { formats; max_file_bytes; max_text_chars; max_items; targets: Array<{ key; preview_path; bulk_path }> }`。
- 四个 manifest 的 targets 固定为：`document.tags` → `tags`（`/v3/tags/import/preview`、`/v3/tags/bulk`）；`document.qa` → `qa`（`/v3/qa-pairs/import/preview`、`/v3/qa-pairs/bulk`）；`retrieval.lexicon` → `synonyms` 与 `terms`（`/v3/lexicon/synonyms/import/preview`、`/v3/lexicon/synonyms/bulk`、`/v3/lexicon/terms/import/preview`、`/v3/lexicon/terms/bulk`）；`semantic.graph` → `graph`（`/v3/graphs/:id/import/preview`、`/v3/graphs/:id/import/bulk`）。全部使用 `formats: ["txt","csv","xlsx"]` 与 `IMPORT_MAX_*`。

- [ ] **Step 1: Write failing tests**: manifest 合法 import 注册通过；非法格式、空 targets、重复 target key、非 `/v3/` 路径、非正整数上限、超平台上限均抛；`namespacePluginResponseSchema` 接受并保留 `import`；`plugin-service` 响应把 camelCase 序列化为 snake_case；四个内置 manifest 的 `import.targets` 断言。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/framework exec vitest run tests/plugins-catalog.test.ts` 与 `pnpm --filter @corekg/contracts exec vitest run tests/plugins.test.ts`（预期类型/断言失败）。
- [ ] **Step 3: Implement** 类型、`validate.ts` 校验、contracts schema、`responseOf` 映射、四个 manifest 声明；同步更新设计文档字段说明与 baseline manifest 摘要。
- [ ] **Step 4: Run tests**：上述两条命令 + `pnpm --filter @corekg/plugin exec vitest run tests/plugin-service.test.ts`；全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/framework/src/plugins packages/framework/tests/plugins-catalog.test.ts packages/contracts/src/api/plugins.ts packages/contracts/tests/plugins.test.ts packages/modules/plugin packages/modules/document/src/plugins packages/modules/retrieval/src/plugins packages/modules/semantic/src/plugins packages/modules/document/tests/plugin-gate.test.ts packages/modules/retrieval/tests/lexicon-plugin-gate.test.ts packages/modules/semantic/tests/plugin-gate.test.ts docs/design/V3_0_命名空间与插件架构.md docs/decisions/2026-12-04-v3-baseline.md && git commit -m "feat(plugins): declare smart import capability in manifests"`

### Task 3: Retrieval 行业术语智能录入

**Files:**
- Modify: `packages/contracts/src/api/lexicon.ts`, `packages/contracts/tests/contracts.test.ts`
- Modify: `packages/modules/retrieval/src/domain/lexicon-import.ts`, `application/lexicon-import-service.ts`, `application/lexicon-service.ts`, `interfaces/lexicon.routes.ts`, `module.ts`
- Delete: `packages/modules/retrieval/src/infrastructure/lexicon-file-reader.ts`（改用 framework `readImportText`）
- Test: `packages/modules/retrieval/tests/lexicon-import.test.ts`, `lexicon-api.test.ts`, `lexicon-plugin-gate.test.ts`

**Interfaces:**
- 契约新增：`lexiconTermImportPreviewSchema = z.object({ namespace_id: z.string().min(1), text: z.string().trim().min(1).max(20_000) })`；`lexiconTermBulkCreateSchema = z.object({ namespace_id: z.string().min(1), items: z.array(z.object({ word: z.string().min(1).max(64), description: z.string().trim().min(1).max(255) })).min(1).max(200) })`；接口 `LexiconTermImportPreviewItem { word; description; status; reason? }`、`LexiconTermImportPreviewResponse { items; total }`。
- `LexiconService.normalizeTerm(input: { word: unknown; description: unknown }): { word: string; description: string }`，复用 `normalizeWord` 与 `descriptionOf`。
- `LexiconImportService.previewTerms(input: { orgId: number; namespaceId: number; text: string }): Promise<LexiconTermImportPreviewResponse>`；沿用现有 `preview` 方法给同义词。
- `parseTermExtraction(content: string): Array<{ word: string; description: string }>`，用 `parseImportArray(content, { maxItems: IMPORT_MAX_ITEMS, errorCode: "lexicon_import_extract_invalid" })`，非字符串字段同样抛该错误码；`drafts.length === 0` 抛 `lexicon_import_empty`。

- [ ] **Step 1: Write failing tests**: contracts 接受/拒绝术语批量（description 必填/超 255/超 200 条）；`parseTermExtraction` 代码块、非 JSON、非数组、超 200；`previewTerms` 用 fake gateway 返回 `[{word,description}]`，断言已有 major 词或批次重复标 `duplicate`、空词/空说明标 `invalid` 原因 `lexicon_word_invalid`/`lexicon_description_invalid`；空结果抛 `lexicon_import_empty`；路由测试术语 preview JSON/multipart（含超 1MB 文件）与 `/terms/bulk` 调用 `bulkCreate({kind:"major"})`，门控停用时 fake gateway 调用次数为 0。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/retrieval exec vitest run tests/lexicon-import.test.ts tests/lexicon-api.test.ts`。
- [ ] **Step 3: Implement**: 术语提示词以“你是行业术语抽取助手”开头，要求只输出 `[{"word":"术语","description":"说明"}]`；`previewTerms` 调 `gateway.chat({scene:"qa",temperature:0,maxTokens:4000})`，用 `activeWords(orgId, namespaceId, "major")` 去重并调 `normalizeTerm`；同义词 `preview` 改为复用同名提示词常量与共享解析器（保持测试语义）。路由抽出本地 helper 同时注册 `/synonyms` 与 `/terms` 的 preview/bulk；preview 支持 JSON 与 multipart，multipart 用 `readImportMultipart(request, { errorPrefix: "lexicon_import" })`，先解析 namespace→authorize→gate，再 `readFile`/调用 importer；`module.ts` 用 `readImportText(..., { errorPrefix: "lexicon_import" })` 注入 `readFile`，删除旧 reader 文件并更新相关导入与测试。
- [ ] **Step 4: Run tests**：`pnpm --filter @corekg/retrieval exec vitest run tests/lexicon-import.test.ts tests/lexicon-api.test.ts tests/lexicon-plugin-gate.test.ts tests/lexicon-import-file.test.ts`；全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/contracts/src/api/lexicon.ts packages/contracts/tests/contracts.test.ts packages/modules/retrieval && git commit -m "feat(retrieval): add smart import for industry terms"`

### Task 4: Document 标签智能录入与网关注入

**Files:**
- Modify: `packages/contracts/src/api/tags.ts`, `packages/contracts/tests/contracts.test.ts`
- Modify: `packages/modules/document/src/domain/tag.ts`, `application/tag-service.ts`, `application/ports.ts`, `infrastructure/postgres-tag.repository.ts`
- Create: `packages/modules/document/src/application/tag-import-service.ts`
- Modify: `packages/modules/document/src/interfaces/tag.routes.ts`, `module.ts`, `packages/modules/document/src/index.ts`
- Modify: `backend/corekg/src/modules.ts`（给 `createDocumentModule` 注入与 retrieval 相同风格的 `gateway`）
- Test: `packages/modules/document/tests/tag-import.test.ts`, `tag-api.test.ts`, `plugin-gate.test.ts`

**Interfaces:**
- 契约：`tagImportPreviewSchema = { namespace_id, text }`；`tagBulkCreateSchema = { namespace_id, items: [{ group, name }] }`（group/name 1..64，1..200 条）；接口 `TagImportPreviewItem { group; name; status; reason? }`、`TagImportPreviewResponse { items; total }`、`TagBulkCreateResponse { created: number }`。
- `domain/tag.ts` 导出 `normalizeTagName(raw: unknown): string`（trim 后 1..64，否则 `AppError("invalid_argument",400,"tag_name_invalid")`）；`TagService` 复用。
- `TagRepository` 增加：
  ```ts
  listActiveGroups(orgId: number, namespaceId: number, trx?: Trx): Promise<TagGroup[]>;
  listActiveTags(orgId: number, namespaceId: number, trx?: Trx): Promise<Tag[]>;
  createGroupIn(trx: Trx, orgId: number, namespaceId: number, createdBy: number, name: string): Promise<TagGroup>;
  createTagIn(trx: Trx, orgId: number, namespaceId: number, createdBy: number, groupId: number, name: string): Promise<Tag>;
  ```
- `TagService.activeCatalog(orgId, namespaceId): Promise<{ groups: TagGroup[]; tags: Tag[] }>`；`TagService.bulkCreate(input: { orgId; namespaceId; createdBy; items: Array<{ group: unknown; name: unknown }> }): Promise<number>`：事务外全部 `normalizeTagName`，单事务内按小写分组名复用或 `createGroupIn` 创建，再 `createTagIn`；捕获 `23505` 转 `409 tag_name_exists`。
- `TagImportService` deps `{ tags: Pick<TagService,"activeCatalog">; gateway: ImportModelGateway }`，`preview(input: { orgId; namespaceId; text }): Promise<TagImportPreviewResponse>`；提示词以“你是标签抽取助手”开头，输出 `[{"group":"分类","name":"标签"}]`；解析错误 `tag_import_extract_invalid`、空结果 `tag_import_empty`；预览用 `activeCatalog` 建小写 `group\0tag` 集合，已存在或批次内重复标 `duplicate`（括号内不写 reason），非法名称标 `invalid` 原因 `tag_name_invalid`。
- `DocumentModuleDeps` 增加可选 `gateway?: Resolvable<ImportModelGateway>`；未注入时默认 gateway 抛 `new AppError("model_not_configured",503,"model_not_configured",{scene:"qa"})`；`backend/corekg/src/modules.ts` 注入 `modelGateway.services?.gateway` 同 retrieval 的 `model_gateway_not_ready` 检查。
- 路由：`POST /v3/tags/import/preview`（JSON 或 multipart，multipart `errorPrefix: "tag_import"`）与 `POST /v3/tags/bulk`；均先 resolve namespace→`authorize(request,"write",namespace)`→`requireTagsEnabled(namespace.id)`，再读文件文本/调用 importer 或 bulkCreate；响应 `{created}`。

- [ ] **Step 1: Write failing tests**: contracts schema；`tag-import.test.ts` 用 fake catalog + fake gateway 断言 ready/duplicate（已有与批次内）/invalid、大小写不敏感去重、解析错误与空结果；`tag-api.test.ts`（`skipIf(!url)`）断言批量自动创建缺失分组、复用已有分组、重名触发 409 且整批回滚（首条新建分组/标签不落库）；`plugin-gate.test.ts` 新增 preview/bulk 停用门控返回 409 且不调用 fake gateway；路由测试 multipart 缺文件/超限错误码。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/document exec vitest run tests/tag-import.test.ts`（预期文件缺失）。
- [ ] **Step 3: Implement** 上述契约、domain helper、repository 事务方法、`TagService`、`TagImportService`、路由、module 装配与 backend 注入；从 package index 导出必要类型（`TagImportService` 供 module 即可，不强制公开）。
- [ ] **Step 4: Run tests**：`pnpm --filter @corekg/document exec vitest run tests/tag-import.test.ts tests/tag-api.test.ts tests/tag-namespace.test.ts tests/plugin-gate.test.ts`；全部 PASS（无 `TEST_DATABASE_URL` 时 DB 用例 skip）。
- [ ] **Step 5: Commit:** `git add packages/contracts/src/api/tags.ts packages/contracts/tests/contracts.test.ts packages/modules/document backend/corekg/src/modules.ts && git commit -m "feat(document): add smart import for tags"`

### Task 5: Document QA 智能录入预览

**Files:**
- Modify: `packages/contracts/src/api/qa.ts`, `packages/contracts/tests/qa.test.ts`
- Modify: `packages/modules/document/src/domain/qa-pair.ts`, `application/qa-pair-service.ts`, `application/ports.ts`, `infrastructure/postgres-qa-pair.repository.ts`
- Create: `packages/modules/document/src/application/qa-pair-import-service.ts`
- Modify: `packages/modules/document/src/interfaces/qa-pair.routes.ts`, `module.ts`
- Test: `packages/modules/document/tests/qa-import.test.ts`, `qa-pair-api.test.ts`, `plugin-gate.test.ts`

**Interfaces:**
- 契约：`qaPairSmartImportPreviewSchema = z.object({ namespace_id: z.string().min(1), text: z.string().trim().min(1).max(20_000) })`；接口 `QaPairSmartImportPreviewItem { question; answer; status; reason? }`、`QaPairSmartImportPreviewResponse { items; total }`；批量继续复用 `qaPairBulkCreateSchema` 与 `POST /v3/qa-pairs/bulk`。
- `domain/qa-pair.ts` 导出 `normalizeQuestion(raw: unknown): string`、`normalizeAnswer(raw: unknown): string`，保持现有错误码 `question_required`、`question_too_long`、`answer_required`、`answer_too_long`；`QaPairService` 内部改调它们。
- `QaPairRepository.listMainQuestions(orgId, namespaceId): Promise<string[]>`（所有 `parent_id is null` 的 question 文本）；`QaPairService.mainQuestions(orgId, namespaceId)` 委托。
- `QaPairImportService` deps `{ qa: Pick<QaPairService,"mainQuestions">; gateway: ImportModelGateway }`，`preview(input: { orgId; namespaceId; text }): Promise<QaPairSmartImportPreviewResponse>`；提示词以“你是问答对抽取助手”开头，输出 `[{"question":"问题","answer":"答案"}]`，不抽子问题；解析错误 `qa_import_extract_invalid`、空结果 `qa_import_empty`；字段用 normalize 校验，失败标 `invalid` 带 AppError.message；重复键为 `question.replace(/\s+/g, "").toLowerCase()`，命中已有或批次内标 `duplicate`。
- 路由新增 `POST /v3/qa-pairs/import/preview`（JSON 或 multipart，`errorPrefix: "qa_import"`），先 resolve→authorize write→`requireQaEnabled`，再 `readImportText`/调用 importer；保留现有严格 `POST /v3/qa-pairs/import` 与 `/bulk` 行为不变。`QaPairRouteDeps` 增加 `importer: QaPairImportService`。

- [ ] **Step 1: Write failing tests**: contracts；`qa-import.test.ts` 用 fake gateway/qa 断言 ready/duplicate（已有与批次内、忽略空格大小写）/invalid（空问题、超 4000、空答案、超 200000）、解析失败与空结果；路由/门控测试在停用 gate 下 fake gateway 调用次数为 0、preview 成功返回预览；`qa-pair-api.test.ts` 回归现有严格导入与 bulk 单事务。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/document exec vitest run tests/qa-import.test.ts`。
- [ ] **Step 3: Implement** 契约、domain 校验函数迁移、repository `listMainQuestions`、`QaPairImportService`、路由与 module 装配（复用 Task 4 已注入的 gateway）。
- [ ] **Step 4: Run tests**：`pnpm --filter @corekg/document exec vitest run tests/qa-import.test.ts tests/qa-pair-api.test.ts tests/plugin-gate.test.ts`；全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/contracts/src/api/qa.ts packages/contracts/tests/qa.test.ts packages/modules/document && git commit -m "feat(document): add smart import preview for qa pairs"`

### Task 6: Semantic Graph 智能录入与单事务批量写入

**Files:**
- Modify: `packages/contracts/src/api/graph.ts`, `packages/contracts/tests/contracts.test.ts`
- Create: `packages/modules/semantic/src/domain/graph-import.ts`, `packages/modules/semantic/src/application/graph-import-service.ts`
- Modify: `packages/modules/semantic/src/application/graph-ports.ts`, `application/ports.ts`, `infrastructure/postgres-relation.repository.ts`, `interfaces/graph.routes.ts`, `module.ts`, `index.ts`
- Test: `packages/modules/semantic/tests/graph-import.test.ts`, `plugin-gate.test.ts`, `routes.test.ts`

**Interfaces:**
- 契约：`graphImportPreviewSchema = z.object({ text: z.string().trim().min(1).max(20_000) })`；`graphImportItemSchema = z.object({ subject: string(1..200), subject_class: string(1..64), relation: string(1..64), object: string(1..200), object_class: string(1..64) })`；`graphImportBulkSchema = z.object({ items: z.array(graphImportItemSchema).min(1).max(200) })`；接口 `GraphImportPreviewItem extends GraphImportItem { status; reason? }`、`GraphImportPreviewResponse { items; total }`、`GraphImportBulkResponse { created: number; node_ids: string[] }`。
- `parseGraphExtraction(content: string): GraphImportItem[]` 用 `parseImportArray(content, { maxItems: IMPORT_MAX_ITEMS, errorCode: "graph_import_extract_invalid" })`，五项必须为 string，否则抛该错误码。
- `GraphScope` 扩展为 `{ graphs; ontologies; entities: EntityRepository; relations: RelationRepository }`；`module.ts` 的 `graphTransactions.run` 在同一 `trx` 上构造四个 Postgres repository。
- `RelationRepository.existsTriple(input: { namespaceId: Id; relationTypeId: Id; subjectId: Id; objectId: Id }): Promise<boolean>`，查询 `relations` 同 namespace/type/subject/object 是否存在任意状态记录。
- `GraphImportService` 构造 `{ transactions: GraphTransactions; gateway: ImportModelGateway; now?: () => Date }`；方法：
  ```ts
  preview(input: { orgId: Id; graphPublicId: string; text: string }): Promise<GraphImportPreviewResponse>;
  bulkCreate(input: { orgId: Id; graphPublicId: string; actorId: Id; items: GraphImportItem[] }): Promise<GraphImportBulkResponse>;
  ```
  提示词以“你是图谱三元组抽取助手”开头，并列出当前图 class 名与关系名及端点类型约束；抽取空结果抛 `graph_import_empty`。预览/批量共用校验 helper：字段 trim 后为空或超长→`invalid: graph_import_field_invalid`；class 名小写匹配当前图 ontology class，缺失→`invalid: graph_class_not_found`；relation 缺失→`invalid: graph_relation_not_found`；关系 `subjectClassId/objectClassId` 非空且不匹配→`invalid: graph_relation_class_mismatch`；同 class 且 `normalizeEntityName(subject)===normalizeEntityName(object)`→`invalid: graph_self_relation`；两端节点均已有且 `existsTriple` 为真，或本批前面已出现同一规范三元组→`duplicate: graph_relation_exists`；其余 `ready`。
  批量事务内重新校验全部条目：invalid 抛 `AppError("invalid_argument", 400, reason ?? "graph_import_field_invalid")`，duplicate 抛 `AppError("conflict", 409, reason ?? "graph_relation_exists")`；按自然键复用已有实体，缺失则 `entities.insert({... status:"published", visibility:"space", properties:{}, confidence:null})`；逐条 `relations.insert({... validFrom: now(), validTo:null, status:"published", visibility:"space", properties:{}, confidence:null})`；任一步失败由事务回滚；返回 `{ created: items.length, node_ids: 本次新建实体 publicId 去重列表 }`。
- 路由：`POST /v3/graphs/:id/import/preview` 与 `/import/bulk`；均先 `loadGraph(request,"write")`（内含 write 权限 + `semantic.graph` 门控），preview 支持 multipart 文件或 JSON `{text}`（`errorPrefix: "graph_import"`，先鉴权后 `readImportText`/模型），bulk 解析 `graphImportBulkSchema` 调用 `bulkCreate`；`GraphRouteDeps` 增加 `imports: GraphImportService`，`module.ts` 用已有 `deps.gateway()` 构造。

- [ ] **Step 1: Write failing tests**: contracts；`graph-import.test.ts` 用 fake gateway + 内存事务 fake（记录快照，异常时回滚）断言 ready/未知 class/未知 relation/类型不匹配/自关系/已存在重复/批次内重复；空结果与解析失败；批量成功复用节点并创建缺失节点与关系、返回新建 `node_ids`；批量中途插入关系抛错时实体与新关系全部回滚；`plugin-gate.test.ts` 新增停用 gate 下 preview/bulk 返回 409 且 fake gateway 未调用。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/semantic exec vitest run tests/graph-import.test.ts`。
- [ ] **Step 3: Implement** 契约、`parseGraphExtraction`、`GraphScope`/transaction、`existsTriple`、`GraphImportService`、路由与 module 装配，确保 `normalizeEntityName` 复用 `domain/entity.ts`。
- [ ] **Step 4: Run tests**：`pnpm --filter @corekg/semantic exec vitest run tests/graph-import.test.ts tests/plugin-gate.test.ts tests/routes.test.ts tests/entity-service.test.ts tests/relation-service.test.ts`；全部 PASS。
- [ ] **Step 5: Commit:** `git add packages/contracts/src/api/graph.ts packages/contracts/tests/contracts.test.ts packages/modules/semantic && git commit -m "feat(semantic): add smart import with transactional graph bulk create"`

### Task 7: 离线 fake-model 支持四类抽取

**Files:**
- Modify: `deployment/demo/fake-model.mjs`
- Test: `deployment/demo/fake-model.test.mjs`

**Interfaces:**
- `replyFor(messages)` 按 system 提示词包含以下短语分派（在 CHAT_REPLY 前）：
  - `行业术语抽取助手`：用户每行按首个冒号/制表符/逗号分割为 `word` 与 `description`，跳过空行，输出 `[{"word","description"}]`。
  - `标签抽取助手`：每行按制表符/逗号/冒号分割为 `group` 与 `name`，输出 `[{"group","name"}]`。
  - `问答对抽取助手`：每行按首个冒号/制表符/逗号分割为 `question` 与 `answer`，输出 `[{"question","answer"}]`。
  - `图谱三元组抽取助手`：每行按制表符/逗号/竖线分割为五项，输出 `[{"subject","subject_class","relation","object","object_class"}]`。
- 保留现有同义词分支行为。

- [ ] **Step 1: Write failing tests** in `deployment/demo/fake-model.test.mjs`：分别向 `/v1/chat/completions` 发送带上述 system 提示词与两行制表符/逗号文本的请求，`JSON.parse` 返回 content 并断言字段。
- [ ] **Step 2: Run test to verify fail**：`node --test deployment/demo/fake-model.test.mjs`；预期新断言得到固定 CHAT_REPLY 非 JSON。
- [ ] **Step 3: Implement** 四个解析函数与分派，忽略无法拆分或字段为空的输入行。
- [ ] **Step 4: Run test to verify pass**：`node --test deployment/demo/fake-model.test.mjs`；全部 PASS。
- [ ] **Step 5: Commit:** `git add deployment/demo/fake-model.mjs deployment/demo/fake-model.test.mjs && git commit -m "feat(demo): fake model smart import extraction responses"`

### Task 8: 前端通用 SmartImportModal、API Domain 与 i18n

**Files:**
- Create: `frontend/web/src/v3/components/SmartImportModal.tsx`
- Modify: `frontend/web/src/api/v3/domains/lexicon.ts`, `tags.ts`, `qa.ts`, `graph.ts`
- Modify: `frontend/web/src/locales/{zh-CN,en-US,zh-TW,fr-FR}/pages.json`
- Test: `frontend/web/tests/api-domains.test.ts`, `frontend/web/tests/smart-import-modal.test.tsx`

**Interfaces:**
- `SmartImportModal<T extends { status: 'ready'|'duplicate'|'invalid'; reason?: string }, R extends { created: number } = { created: number }>(props)`，props：
  `title: string`、`hint: string`、`placeholder: string`、`columns: Array<{ title: string; render: (row: T) => ReactNode }>`、`reasonText: (reason: string) => string`、`previewText: (text: string) => Promise<{ items: T[] }>`、`previewFile: (file: File) => Promise<{ items: T[] }>`、`bulkCreate: (items: T[]) => Promise<R>`、`successMessage: (count: number) => string`、`onClose: () => void`、`onImported: (result: R) => void | Promise<void>`。
  行为沿用 `LexiconImportModal`：文本粘贴 + `.txt/.csv/.xlsx` 上传，`requestId` 防竞态，预览表格仅 `ready` 默认勾选且其它禁用，确认只提交选中 `ready`，成功 `message.success`→`onImported(result)`→`onClose()`，错误用共享 i18n `smartImport.failed`/`smartImport.saveFailed` 显示 `reason`。
- API 函数：
  - `previewLexiconImport(kind: LexiconKind, input: { namespace_id; text })` → POST `/v3/lexicon/${kind === 'synonyms' ? 'synonyms' : 'terms'}/import/preview`；`previewLexiconImportFile(kind, namespaceId, file)` 同路径 multipart；`bulkCreateLexicon(kind, input)` → POST 对应 `/bulk`。
  - `previewTagImport(input)` / `previewTagImportFile(namespaceId, file)` → `/v3/tags/import/preview`；`bulkCreateTags(input)` → `/v3/tags/bulk`。
  - `previewQaImport(input)` / `previewQaImportFile(namespaceId, file)` → `/v3/qa-pairs/import/preview`；批量复用 `bulkCreateQaPairs`。
  - `previewGraphImport(graphId, text)` → POST `/v3/graphs/${enc(graphId)}/import/preview` JSON `{text}`；`previewGraphImportFile(graphId, file)` 同路径 multipart 仅 file；`bulkImportGraph(graphId, items)` → POST `/v3/graphs/${enc(graphId)}/import/bulk` body `{items}`。
- i18n：四份 `pages.json` 在 `v3.namespace.pages` 增加共享 `smartImport` 键：`extract`、`extracting`、`upload`、`previewTitle`、`statusReady`、`statusDuplicate`、`statusInvalid`、`confirm`、`cancel`、`empty`、`failed`、`saveFailed`、`imported`（zh-CN 文案沿用现有词表“识别/识别中…/上传文件/识别结果/可导入/已存在/无效/导入 {{count}} 条/取消/没有可导入的条目/识别失败：{{reason}}/导入失败：{{reason}}/已导入 {{count}} 条”）。

- [ ] **Step 1: Write failing tests**: `api-domains.test.ts` 断言四条领域的新路径、JSON body、multipart 字段（lexicon 泛化后更新既有同义词用例传 `kind`）；`smart-import-modal.test.tsx` 断言识别后 ready 默认勾选、duplicate/invalid 禁用、只提交勾选 ready、失败显示错误、成功调用 `onImported` 与 `onClose`。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/web exec vitest run tests/api-domains.test.ts tests/smart-import-modal.test.tsx`。
- [ ] **Step 3: Implement** 组件、API 函数与四语言文案（确保 `i18n-keys.test.ts` 通过）。组件内 `reason` 展示由调用方 `reasonText` 决定；文本/文件一次识别重置已选与错误。
- [ ] **Step 4: Run tests**：同 Step 2 + `pnpm --filter @corekg/web exec vitest run tests/i18n-keys.test.ts`；全部 PASS。
- [ ] **Step 5: Commit:** `git add frontend/web/src/v3/components/SmartImportModal.tsx frontend/web/src/api/v3/domains frontend/web/src/locales frontend/web/tests/api-domains.test.ts frontend/web/tests/smart-import-modal.test.tsx && git commit -m "feat(web): add shared smart import modal and api clients"`

### Task 9: 词表与标签页面接入智能录入

**Files:**
- Modify: `frontend/web/src/v3/pages/namespace/LexiconImportModal.tsx`, `LexiconPage.tsx`
- Create: `frontend/web/src/v3/pages/namespace/TagsImportModal.tsx`
- Modify: `frontend/web/src/v3/pages/namespace/TagsPage.tsx`
- Modify: 四份 `locales/*/pages.json`
- Test: `frontend/web/tests/lexicon-page.test.tsx`, `frontend/web/tests/tags-page.test.tsx`

**Interfaces:**
- `LexiconImportModal` props 增加 `kind: LexiconKind`，内部改用 `SmartImportModal`：synonyms 列 `word`/`child_words`，terms 列 `word`/`description`；分别调用 `previewLexiconImport(kind, ...)` / `previewLexiconImportFile(kind, ...)` / `bulkCreateLexicon(kind, ...)`，reason 映射同时覆盖 `lexicon_word_invalid`、`lexicon_child_equals_parent`、`lexicon_children_too_many`、`lexicon_description_invalid`、`lexicon_word_exists`。
- `LexiconPage` 两个 Tab 都显示「智能录入」按钮（`!readOnly` 时），传当前 `kind`；`importOpen` 渲染对应标题与提示（新增四语言 `lexicon.termImportTitle`、`termImportHint`、`termImportTextPlaceholder`、`importReasonDescriptionInvalid`）。
- `TagsImportModal` props `{ namespaceId; onClose; onImported }`，用 `SmartImportModal`：列 `group`/`name`，API `previewTagImport`/`previewTagImportFile`/`bulkCreateTags`，reason 映射 `tag_name_invalid`/`tag_name_exists`；标签页四语言新增 `tags.importButton`（zh-CN「智能录入」）、`importTitle`、`importHint`、`importTextPlaceholder`、`importColumnGroup`、`importColumnTag`、`imported`、`importReasonNameInvalid`、`importReasonNameExists`。
- `TagsPage` 页头 actions 在 `!readOnly` 时同时渲染「智能录入」按钮（两个 Tab 均显示）与现有新建按钮；打开 `TagsImportModal`，`onImported` 调用 `refresh()`（同时刷新当前列表与分组下拉）。

- [ ] **Step 1: Write failing tests**: `lexicon-page.test.tsx` 切到行业名词 Tab 可见「智能录入」，打开后识别请求命中 `/v3/lexicon/terms/import/preview`，确认提交 `/v3/lexicon/terms/bulk` 并刷新；既有同义词流程回归；`tags-page.test.tsx` 打开智能录入、识别（含文件预览）、确认提交 `/v3/tags/bulk` 并刷新列表/分组；插件停用时入口不显示。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/web exec vitest run tests/lexicon-page.test.tsx tests/tags-page.test.tsx`。
- [ ] **Step 3: Implement** 两个弹窗与页面入口、四语言文案；确保成功后刷新与关闭，失败保留弹窗与选中项。
- [ ] **Step 4: Run tests**：同 Step 2 + `tests/i18n-keys.test.ts`；全部 PASS。
- [ ] **Step 5: Commit:** `git add frontend/web/src/v3/pages/namespace frontend/web/src/locales frontend/web/tests/lexicon-page.test.tsx frontend/web/tests/tags-page.test.tsx && git commit -m "feat(web): add smart import entries for lexicon terms and tags"`

### Task 10: QA 与图谱页面接入智能录入

**Files:**
- Create: `frontend/web/src/v3/pages/namespace/QaImportSmartModal.tsx`, `frontend/web/src/v3/pages/graph/GraphImportSmartModal.tsx`
- Modify: `frontend/web/src/v3/pages/namespace/QaPage.tsx`, `frontend/web/src/v3/pages/graph/GraphDetailPage.tsx`
- Modify: 四份 `locales/*/pages.json`
- Test: `frontend/web/tests/qa-page.test.tsx`, `frontend/web/tests/graph-smart-import.test.tsx`

**Interfaces:**
- `QaImportSmartModal` props `{ namespaceId; onClose; onImported }`，用 `SmartImportModal`：列 `question`/`answer`，API `previewQaImport`/`previewQaImportFile`/`bulkCreateQaPairs`，reason 映射 `question_required`/`question_too_long`/`answer_required`/`answer_too_long`；成功消息使用 `qa.smartImportImported`。
- `QaPage` 新增 `smartImportOpen`：非空列表页头「导入」旁增加「智能录入」；空状态 action 同时提供「智能录入」与「新建问答对」；成功后 `refresh()`。四语言新增 `qa.smartImportButton`（zh-CN「智能录入」）、`smartImportTitle`、`smartImportHint`、`smartImportTextPlaceholder`、`smartImportColumnQuestion`、`smartImportColumnAnswer`、`smartImportImported` 与四个 reason 文案。
- `GraphImportSmartModal` props `{ graphId; onClose; onImported: (nodeIds: string[]) => void | Promise<void> }`，用 `SmartImportModal`：列 `subject`/`subject_class`/`relation`/`object`/`object_class`，API `previewGraphImport`/`previewGraphImportFile`/`bulkImportGraph`，`bulkCreate` 返回 `{ created, node_ids }` 时向 `onImported` 传 `node_ids`；reason 映射 `graph_import_field_invalid`、`graph_class_not_found`、`graph_relation_not_found`、`graph_relation_class_mismatch`、`graph_self_relation`、`graph_relation_exists`。
- `GraphDetailPage` 新增 `smartImportOpen`：页头 `!disabled` actions 在「快速添加」旁增加「智能录入」；空画布按钮行在「批量录入」旁也增加「智能录入」；两者打开同一弹窗；`onImported` 为 `await refresh(); highlight(nodeIds)`。四语言新增 `graph.detail.smartImport`（zh-CN「智能录入」）、`smartImportTitle`、`smartImportHint`、`smartImportTextPlaceholder`、`smartImportColumnSubject`、`smartImportColumnSubjectClass`、`smartImportColumnRelation`、`smartImportColumnObject`、`smartImportColumnObjectClass`、`smartImportImported` 与六个 reason 文案。

- [ ] **Step 1: Write failing tests**: `qa-page.test.tsx` 断言有数据与空状态均可打开智能录入，识别后仅 ready 可确认、确认调用 `POST /v3/qa-pairs/bulk` 并刷新；`graph-smart-import.test.tsx` 用 mock API domain 渲染 `GraphImportSmartModal`，断言识别结果列、确认提交 items、成功回调收到 `node_ids`，以及 `GraphDetailPage` 在插件启用时显示「智能录入」入口。
- [ ] **Step 2: Run tests to verify fail**：`pnpm --filter @corekg/web exec vitest run tests/qa-page.test.tsx tests/graph-smart-import.test.tsx`。
- [ ] **Step 3: Implement** 两个薄弹窗、两个页面入口与四语言文案；保留既有 `QuickImportModal` 与严格 QA 导入弹窗不变。
- [ ] **Step 4: Run tests**：同 Step 2 + `tests/i18n-keys.test.ts`；全部 PASS。
- [ ] **Step 5: Commit:** `git add frontend/web/src/v3/pages/namespace/QaPage.tsx frontend/web/src/v3/pages/namespace/QaImportSmartModal.tsx frontend/web/src/v3/pages/graph/GraphDetailPage.tsx frontend/web/src/v3/pages/graph/GraphImportSmartModal.tsx frontend/web/src/locales frontend/web/tests/qa-page.test.tsx frontend/web/tests/graph-smart-import.test.tsx && git commit -m "feat(web): add smart import entries for qa and graph"`

### Task 11: 全量检查与本地离线栈重建冒烟

**Files:** 无新增代码（仅验证；若验证发现缺陷回到对应任务修复并提交）。

- [ ] **Step 1: Run full checks:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build`；预期全部通过（DB 守卫用例在无 `TEST_DATABASE_URL` 时 skip，跳过信息不算失败）。
- [ ] **Step 2: Run fake-model tests:** `node --test deployment/demo/fake-model.test.mjs`；预期全部 PASS。
- [ ] **Step 3: Rebuild and restart local stack**：按当前本地流程用带 `VERSION=local-$(date +%Y%m%d-%H%M)` 的镜像重建 `corekg`（API）、`insgraph`、`web`；让 `corekg-fake-model` 加载新 `fake-model.mjs` 并重启 `corekg-api`、`corekg-insgraph`、`corekg-web`、`corekg-fake-model`（host-network，端口 18080/18081/18082/18083）；确认 `curl -fsS http://127.0.0.1:18080/healthz` 与 `http://127.0.0.1:18081/healthz` 成功。
- [ ] **Step 4: Smoke API/UI:** 登录本地演示账号，分别打开 Namespace 的「行业名词」「标签」「问答对」页面与图谱详情页，确认均可见「智能录入」并能完成一次离线 fake-model 的识别→勾选→导入（图谱额外确认刷新与高亮）；确认停用对应插件后入口隐藏/写请求返回 409。

## Self-Review 记录

- **Spec coverage:** manifest 声明/暴露、共享 framework、四插件 preview/bulk、单事务写入、前端通用弹窗与四页面入口、四语言文案、fake-model、文档更新、全量检查均有对应任务。
- **Step scan:** 每个任务先写失败测试再实现、再跑测试并提交；任务间通过 Interfaces 锁定名称与签名。
- **Type consistency:** 统一使用 `ImportModelGateway`、`readImportText`、`readImportMultipart`、`parseImportArray`、`IMPORT_MAX_*`；四插件状态均为 `ready|duplicate|invalid`；图谱 bulk 响应统一 `{created,node_ids}`。
- **Review Focus 覆盖:** multipart 超限（Task 1/3/4/5/6）、批量冲突回滚（Task 4/6）、模型异常输出（Task 1/3/4/5/6）、图谱本体约束（Task 6）、鉴权/门控先于模型（Task 3/4/5/6）。
