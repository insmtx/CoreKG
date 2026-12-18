# 词表智能批量导入试点设计

## 目标

为 `retrieval.lexicon` 插件的「同义词」增加批量导入能力：用户粘贴自由文本或上传 `.txt / .csv / .xlsx`，后端调用模型网关 `extraction` 场景抽取结构化同义词组，前端预览、勾选/修正后批量写入当前 Namespace。

这是第一个试点；跑通后再把「导入识别」能力作为插件 schema 的补充能力推广到其他插件。本阶段不改 `PluginManifest` schema。

## 非目标

- 不为标签、行业术语、QA 等其他表单接入导入。
- 不做异步任务、进度轮询、历史导入记录。
- 不做无模型降级的规则抽取；未配置 `extraction` 模型时返回明确错误。
- 不做跨 Namespace 导入。

## 已定方案

采用同步两段式，复用现有 QA 导入的「预览 → 确认写入」交互与权限/插件门控模型：

1. 预览接口接收文本或文件，解析为纯文本后调用模型网关提取同义词组，做校验、去重和库内冲突标记，返回预览。
2. 批量接口在用户确认后，在单个事务内写入全部勾选条目；任一条失败则整批回滚。
3. 前端在词表页增加「批量导入」入口与弹窗：粘贴/上传 → 识别预览 → 勾选确认。

被否决方案：异步导入任务（需要新表、worker、轮询 UI，试点过重）；前端直接调用模型（绕过模型网关与配额/审计）。

## 后端设计

归属 `packages/modules/retrieval`，复用 `LexiconService`、`ModelGatewayService.chat`（`scene: "extraction"`）与现有插件门控、鉴权、Namespace 解析。

### 契约（`packages/contracts`）

- 新增 `LexiconImportPreviewRequest`：`text`（JSON）或 multipart 文件，文件与文本二选一。
- 新增 `LexiconImportPreviewResponse`：
  - `items: Array<{ word: string; child_words: string[]; status: "ready" | "duplicate" | "invalid"; reason?: string }>`
  - `total: number`
- 新增 `LexiconBulkCreateRequest`：现有 `LexiconCreateRequest` 去掉命名空间字段后作为 `items` 数组，加 `namespace_id`。
- 新增 `LexiconBulkCreateResponse: { created: number }`。

### 接口

- `POST /v3/lexicon/synonyms/import/preview`
  - JSON `{ namespace_id, text }` 或 multipart `namespace_id` + `file`。
  - 权限与写门控同创建接口：write 权限 + `retrieval.lexicon` 启用。
  - 文件解析：`.txt` 直接 UTF-8；`.csv` / `.xlsx` 用 `exceljs` 转成制表符分隔文本；不支持的扩展名返回 400。
  - 限制：文件 ≤ 1MB，提取文本 ≤ 20000 字符，模型输出最多 200 条；超限返回 400。
  - 未配置模型沿用模型网关的 503 `model_not_configured`；返回非法 JSON/空结果返回 400；上游失败沿用模型网关错误。
- `POST /v3/lexicon/synonyms/bulk`
  - 接收 `namespace_id` + `items`，逐条做现有 `LexiconService` 同样的规范化校验。
  - 单个事务写入，重复/非法条目返回冲突/参数错误且整批不落库。

### 抽取与校验

- 提示词要求模型只输出 JSON 数组，元素为 `{ "word": string, "child_words": string[] }`；主词 1–64 字、子词最多 10 个、去掉空值/与主词相同/重复子词。解析时剥离 Markdown 代码块，失败则报错。
- 结合当前 Namespace 已有主词，将冲突项标记 `duplicate`；超长或抽取不合法的项标记 `invalid` 并附原因；其余 `ready`。
- 批量写入时仍由服务端重新校验，不信任前端预览结果。

## 前端设计

- `LexiconPage` 的同义词 Tab 页面头部增加「批量导入」按钮（只读/插件停用时隐藏）。
- 弹窗支持两种输入：文本域粘贴，或上传单个 `.txt/.csv/.xlsx`。点击「识别」调用预览接口。
- 预览表格展示主词、子词、状态与原因；`duplicate`/`invalid` 默认不勾选，`ready` 默认勾选；支持用户取消勾选。
- 点击「导入 N 条」调用批量接口，成功后关闭弹窗、刷新列表并提示数量；失败保留弹窗并显示错误 Alert。
- 新增 `frontend/web/src/api/v3/domains/lexicon.ts` 中的预览（JSON / multipart）与批量创建函数；补齐 `zh-CN / en-US` 文案（其他语言沿用 fallback）。

## 后续扩展

试点稳定后，把文本/文件读取、模型抽取、预览状态机与批量确认抽象为插件可声明的导入能力，补进 `PluginManifest` schema，由其他插件按自身条目结构复用；本阶段不预建抽象层。

## 测试与验收

- contracts：预览/批量请求 schema 校验。
- retrieval：抽取结果解析与清洗单测；路由测试覆盖权限、插件停用 409、错误文件/超限、重复标记、批量事务回滚；集成测试覆盖预览与批量写入。
- frontend：api-domain 单测与 LexiconPage 导入流程测试（粘贴识别 → 预览勾选 → 确认写入）。
- 完成检查：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。
