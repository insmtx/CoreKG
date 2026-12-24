# 插件智能录入能力与四插件推广设计

## 目标

把词表同义词试点的「粘贴文本或上传文件 → 模型抽取 → 预览勾选 → 单事务批量写入」推广到四个插件入口：

- `document.tags`：标签（标签 + 所属分组）
- `retrieval.lexicon`：行业术语（同义词试点已接入，本次补术语）
- `document.qa`：问答对
- `semantic.graph`：图谱快速录入（三元组：主体/主体类型/关系/客体/客体类型）

同时在 `PluginManifest` 增加可选的 `import` 能力声明，随 Namespace 插件列表暴露给前端，作为插件支持智能录入的统一声明。

## 非目标

- 不覆盖 source / parser / workflow / database / chat / tool 等插件。
- 不做异步任务、进度轮询、历史记录或跨 Namespace 导入。
- 不做无模型降级；未配置 `qa` 场景模型时沿用模型网关明确错误。
- 不改既有严格文件导入（如 QA `.xlsx/.csv` 固定列导入、图谱正则/CSV 批量导入）与现有 CRUD 行为。
- 不新增数据库迁移。

## 统一约束

沿用同义词试点：

- 支持 `.txt`、`.csv`、`.xlsx`；文件 ≤ 1MB，提取文本 ≤ 20000 字符，模型输出最多 200 条。
- 预览接口接受 JSON `{ text, ... }` 或 multipart 文件；文件与文本二选一。
- 模型统一走 `ModelGatewayService.chat`，`scene: "qa"`、`temperature: 0`、`maxTokens: 4000`；提示词要求只输出 JSON 数组，解析时剥离 Markdown 代码块。
- 预览返回 `items`，每条带 `status: "ready" | "duplicate" | "invalid"` 与可选 `reason`；前端只允许勾选 `ready`。
- 写接口与既有创建接口一致：先解析 Namespace/图、write 权限、插件启用门控，全部通过后才可读取文件或调用模型。
- 批量写入服务端重新校验，不信任预览；单事务执行，任一条失败整批回滚。
- 错误码沿用各模块语义（如 `lexicon_word_exists`、`tag_name_exists`、`question_required`、`graph_class_not_found`），前端按 `reason` 显示可翻译说明。

## PluginManifest 导入能力声明

### 类型（`packages/framework/src/plugins/types.ts`）

```ts
export type PluginImportFormat = "txt" | "csv" | "xlsx";

export interface PluginImportTarget {
  /** 插件内稳定目标标识，如 synonyms / terms / tags / qa / graph。 */
  key: string;
  previewPath: string;
  bulkPath: string;
}

export interface PluginImportCapability {
  formats: PluginImportFormat[];
  maxFileBytes: number;
  maxTextChars: number;
  maxItems: number;
  targets: PluginImportTarget[];
}

export interface PluginManifest {
  // ...既有字段
  import?: PluginImportCapability;
}
```

### 校验（`validate.ts`）

存在 `import` 时校验：

- `targets` 非空，`key` 非空且不重复，`previewPath` / `bulkPath` 以 `/v3/` 开头。
- `formats` 非空，只允许 `txt/csv/xlsx`。
- 三个上限为正整数，且不得超过平台上限（1MB / 20000 字符 / 200 条）。

### 暴露与契约

- `NamespacePluginResponse` 增加可选 `import` 字段（snake_case）：
  ```ts
  import?: {
    formats: Array<"txt" | "csv" | "xlsx">;
    max_file_bytes: number;
    max_text_chars: number;
    max_items: number;
    targets: Array<{ key: string; preview_path: string; bulk_path: string }>;
  };
  ```
- `NamespacePluginService.responseOf` 序列化该字段；无声明则不输出。
- 四个内置 manifest 声明如下（均使用 `formats: ["txt","csv","xlsx"]` 与三个平台上限）：

| 插件 | target key | previewPath | bulkPath |
| --- | --- | --- | --- |
| `document.tags` | `tags` | `/v3/tags/import/preview` | `/v3/tags/bulk` |
| `document.qa` | `qa` | `/v3/qa-pairs/import/preview` | `/v3/qa-pairs/bulk` |
| `retrieval.lexicon` | `synonyms` | `/v3/lexicon/synonyms/import/preview` | `/v3/lexicon/synonyms/bulk` |
| `retrieval.lexicon` | `terms` | `/v3/lexicon/terms/import/preview` | `/v3/lexicon/terms/bulk` |
| `semantic.graph` | `graph` | `/v3/graphs/:id/import/preview` | `/v3/graphs/:id/import/bulk` |

同步更新 `docs/design/V3_0_命名空间与插件架构.md` 中的 `PluginManifest` 字段说明与 `docs/decisions/2026-12-04-v3-baseline.md` 的 manifest 摘要。

## 共享基础设施

避免四套复制的文件读取、multipart 解析与 JSON 抽取解析；共享代码放 `packages/framework/src/import/` 并从 `@corekg/framework` 导出，不引入第二套基础设施。

- `limits.ts`：平台常量 `IMPORT_MAX_FILE_BYTES = 1024 * 1024`、`IMPORT_MAX_TEXT_CHARS = 20_000`、`IMPORT_MAX_ITEMS = 200`。
- `file-reader.ts`：把现 `lexicon-file-reader.ts` 下沉为 `readImportText(fileName, body, options)`，读取 `.txt/.csv/.xlsx`（`exceljs` 转到 framework 依赖），限制文件大小与文本长度；错误码前缀可传，词表沿用 `lexicon_import_*` 兼容现有测试。
- `multipart.ts`：统一读取单个文件与字段，流式累加并在超 1MB 时立即拒绝（含 `FST_REQ_FILE_TOO_LARGE` 处理）；现有 lexicon 路由改为复用。
- `extract.ts`：`stripCodeFence` 与 `parseImportArray(content, { maxItems, errorCode })`，统一剥离代码块、校验数组与条数上限；各插件自行做字段级解析与错误码。

各模块保留自己的提示词、抽取字段解析、预览校验与写入事务；不做一个跨模块通用导入服务，避免把领域校验塞进 framework。

## 各插件设计

### 1. `retrieval.lexicon` 行业术语

- 契约（`packages/contracts/src/api/lexicon.ts`）：
  - `LexiconTermImportPreviewSchema`：`{ namespace_id, text }`（与同义词预览同限）。
  - `LexiconTermImportPreviewItem`：`{ word: string; description: string; status; reason? }`。
  - `LexiconTermBulkCreateSchema`：`{ namespace_id, items: Array<{ word, description }> }`，1..200。
- 接口：
  - `POST /v3/lexicon/terms/import/preview`（JSON 文本或 multipart 文件）。
  - `POST /v3/lexicon/terms/bulk`，复用 `LexiconService.bulkCreate({ kind: "major" })` 单事务写入。
- 抽取 `[{ word, description }]`；提示词要求 word 1–64 字、description 必填且 ≤255 字。
- 预览：复用 `LexiconService.normalizeDraft`/描述校验与 `activeWords(..., "major")`；库内已有或批次内重复标记 `duplicate`，非法标记 `invalid`（`lexicon_word_invalid`、`lexicon_description_invalid`）。
- 复用现有 `LexiconImportService`：按 `kind` 选择提示词、解析与预览校验；词表两个 Tab 的「智能录入」按钮都显示，弹窗标题与字段随 Tab 切换。

### 2. `document.tags` 标签

- 抽取 `[{ group, name }]`（一条一个标签，分组不存在则导入时创建；模型从文本归组）。
- 契约（`packages/contracts/src/api/tags.ts`）：
  - `tagImportPreviewSchema`：`{ namespace_id, text }`。
  - `TagImportPreviewItem`：`{ group: string; name: string; status; reason? }`。
  - `TagBulkCreateSchema`：`{ namespace_id, items: Array<{ group, name }> }`，1..200。
- 接口：
  - `POST /v3/tags/import/preview`：write 权限 + `document.tags` 门控。
  - `POST /v3/tags/bulk`：同一门控；单事务内按分组名（大小写不敏感）复用已有 active 分组或创建缺失分组，再创建标签；重名/并发唯一冲突（409 `tag_name_exists`）整批回滚。
- 预览：读取 Namespace 现有 active 分组与标签；`group`/`name` 为空或超过 64 字标记 `invalid`（`tag_name_invalid`）；同分组同标签名（大小写不敏感）已存在或批次内重复标记 `duplicate`。分组存在但标签不存在仍为 `ready`（复用分组）。
- Repository 增加事务内创建分组/标签能力及导入所需的 active 分组/标签查询；`TagService.bulkCreate` 统一校验并开单事务。

### 3. `document.qa` 问答对

- 抽取 `[{ question, answer }]`；不抽取子问题。
- 契约（`packages/contracts/src/api/qa.ts`）：
  - `qaPairImportPreviewSchema`：`{ namespace_id, text }`。
  - `QaPairSmartImportPreviewItem`：`{ question: string; answer: string; status; reason? }`。
  - 批量复用现有 `qaPairBulkCreateSchema` 与 `POST /v3/qa-pairs/bulk`。
- 接口：
  - 新增 `POST /v3/qa-pairs/import/preview`（JSON 文本或 multipart 文件），write 权限 + `document.qa` 门控；保留现有 `POST /v3/qa-pairs/import` 严格文件导入。
- 预览：校验非空与长度上限（question ≤4000、answer ≤200000，对应 `question_required` / `question_too_long` / `answer_required` / `answer_too_long`）；与 Namespace 已有主问题或批次内同问题（去空格、大小写不敏感）重复标记 `duplicate`。QA 无数据库唯一约束，`duplicate` 为预览提示，批量仍由现有 `QaPairService.bulkCreate` 校验并单事务写入（`sourceFrom: "file_import"`）。
- Repository 增加查询 Namespace 主问题文本的读方法用于预览去重。

### 4. `semantic.graph` 图谱快速录入

- 抽取三元组 `[{ subject, subject_class, relation, object, object_class }]`。
- 抽取提示词附带当前图的标签名与关系类型名，要求模型只使用已有标签/关系类型。
- 契约（`packages/contracts/src/api/graph.ts`）：
  - `graphImportPreviewItem`：`{ subject, subject_class, relation, object, object_class, status, reason? }`。
  - `graphImportBulkSchema`：`{ items: Array<三字段字符串> }`，1..200；预览 JSON 仅 `{ text }` 或 multipart 文件（图 id 在路径）。
- 接口：
  - `POST /v3/graphs/:id/import/preview`：通过图所属 Namespace 做 write 权限 + `semantic.graph` 门控，门控在模型调用前。
  - `POST /v3/graphs/:id/import/bulk`：同一门控；单事务写入全部选中三元组。
- 预览：
  - 校验字段非空及长度（类型名 ≤64、实体名 ≤200）。
  - 标签名须匹配当前图 ontology 的标签，关系名须匹配边类型，且边类型 source/target 标签约束与两端类型相容；未知或不相容标记 `invalid`（`graph_class_not_found`、`graph_relation_not_found`、`graph_relation_class_mismatch`）。
  - 主体与客体解析为同一节点（同类型同规范化名称）标记 `invalid`（`graph_self_relation`，与现有关系创建规则一致）。
  - Namespace 内已存在相同主体节点/边类型/客体节点的关系标记 `duplicate`（`graph_relation_exists`）。
  - 其余 `ready`；已存在节点在写入时复用，缺失节点随关系一起创建。
- 批量写入：新增 `GraphImportService`。扩展 `GraphTransactions` 事务 scope，使 `entities`/`relations` 也绑定同一事务；事务内重新加载图与 ontology、校验类型与重复、创建缺失节点（`published`）与关系（`published`），任一步失败整批回滚。校验规则与现有 `EntityService`/`RelationService` 保持一致（复用规范化与 ontology 校验）。

## 前端设计

### 通用弹窗

在 `frontend/web/src/v3/components/SmartImportModal.tsx` 提取通用展示组件，替代/承接现有 `LexiconImportModal` 的模式：

- 负责：文本域粘贴、`.txt/.csv/.xlsx` 上传、点击识别、请求竞态防抖（requestId）、加载/错误 Alert、预览表格勾选（仅 `ready` 默认勾选、其它禁用）、确认按钮带数量、成功/失败提示回调。
- 由调用方传入：标题/提示/占位符、预览与批量 API 回调（文本 / 文件 / 选中项）、插件特有列、`reason` 文案映射、成功后刷新回调。
- 状态色/标签沿用现有 `ready/duplicate/invalid` 样式；新增共享 i18n 文案（`zh-CN`、`en-US`，其余语言沿用 fallback）。

### 入口

按钮仅在插件启用且具备写权限（页面既有 `readOnly`/`canWrite` 判定）时显示；按钮文案「智能录入」。各页入口：

- `LexiconPage`：同义词与行业术语两个 Tab 都显示「智能录入」；弹窗分别对应同义词/术语接口与列；英文等语言同步。
- `TagsPage`：页头显示「智能录入」，打开标签分组+标签导入弹窗；成功后刷新当前列表与分组下拉。
- `QaPage`：页头在现有「导入」按钮旁增加「智能录入」；现有严格文件导入弹窗保留。
- `GraphDetailPage`：在「批量导入」按钮旁增加「智能录入」；现有 `QuickImportModal` 保留；新弹窗成功后刷新图谱并高亮新增节点。

API domain 增加对应文本/文件预览与批量函数：

- `lexicon.ts`：术语预览（JSON/multipart）与批量（现有同义词函数泛化或并列）。
- `tags.ts`：`previewTagImport` / `previewTagImportFile` / `bulkCreateTags`。
- `qa.ts`：`previewQaImport` / `previewQaImportFile`（批量复用 `bulkCreateQaPairs`）。
- `graph.ts`：`previewGraphImport(graphId, ...)` / `previewGraphImportFile` / `bulkImportGraph(graphId, items)`。

## 离线 fake-model 与本地验证

- `deployment/demo/fake-model.mjs` 在现有同义词抽取分支旁按系统提示词识别四类抽取请求，把输入按行/制表符/逗号解析为对应 JSON 数组（标签、术语、QA、三元组），保证本地离线栈能完整走通预览→导入。
- `deployment/demo/fake-model.test.mjs` 覆盖四类提示词响应；本地重建 `corekg-api`、`corekg-fake-model`、`corekg-web` 后按各页面实际走通入口。

## 测试与验收

- framework：manifest `import` 校验（合法、重复 target、非法格式、超限、非法路径）、`readImportText` 与 `parseImportArray` 单测。
- contracts：四插件预览/批量 schema 与插件响应 `import` 字段校验。
- plugin：`NamespacePluginService.list/update` 响应包含 `import` 声明。
- retrieval：术语抽取解析/预览重复与非法标记/批量事务回滚；同义词既有测试回归。
- document：标签抽取预览（分组复用、重复、非法）、批量单事务回滚；QA 预览（重复、超长）与现有严格导入/批量回归；权限与插件停用 409 且不调用模型。
- semantic：三元组解析、预览状态（未知类型/类型不匹配/自关系/重复/ready）、批量单事务回滚；图谱路由门控与模型调用顺序测试。
- frontend：API domain 单测断言四条新接口路径与 JSON/multipart 形态；页面流程测试覆盖各入口打开弹窗、识别、默认勾选 ready、确认调用批量、刷新/关闭；现有 Lexicon 导入测试回归。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`，以及离线栈本地重建后的接口/页面冒烟。
