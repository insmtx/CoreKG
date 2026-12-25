# V3 Namespace P1 债务清理设计

> **2026-12-25 取代注**：处理链插件门控（`processing.workflow` 与阶段插件 gate）已删除，pipeline 为唯一入库链路，Workflows 页面常驻并升级为调试器（自由阶段编辑、purpose、artifacts/attempts 展示）。本文涉及工作流门控/停用态的描述为历史快照，不代表现行行为。现行设计：`docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`。

- 日期：2026-12-17
- 状态：待批准
- 范围：P0 遗留的四块 P1 债务——逐页重写 Namespace 页面、插件配置 schema 表单、命令面板文档搜索与快捷键、处理工作流编排与历史会话并入
- 依据：`docs/superpowers/specs/2026-12-17-v3-namespace-shell-design.md` §13、`docs/contributing/frontend-interaction-spec.md`、`docs/design/V3_0_命名空间与插件架构.md`、现有前后端实现
- 已确认决策：采用路线 A（新建 Namespace 专用 v3 页面直调 `/v3/*`）；后端接口与 `packages/contracts` 按新思路合理重写，不只保留旧适配层

## 1. 目标与非目标

### 目标

1. **页面重写**：标签与分类、词表、文档、Excel 表格、问答对、语义图谱外层全部换成 `v3/pages/namespace/` 下的新页面，使用类型化 API 客户端与契约，淘汰 `NamespaceAdapters.tsx` 对旧页面的直接挂载。
2. **契约与后端补齐**：把新页面用到的请求/响应收进 `packages/contracts`，后端按契约校验并返回明确 DTO；补齐缺失接口（Namespace Excel 表列表、工作流运行列表、会话按 Namespace 过滤、文档标签读取等），统一插件停用写操作返回 `409 plugin_disabled`。
3. **插件配置 schema 表单**：插件响应暴露由 Zod manifest 生成的 JSON Schema 子集；能力与插件详情抽屉与工作流阶段编辑共用同一个 schema 表单组件，不再只读 JSON 或手写 JSON。
4. **命令面板**：`⌘/Ctrl+K` 打开；支持页面、Namespace、当前 Namespace 文档搜索；完整键盘上下/回车/Esc 导航。
5. **处理工作流编排**：基于 `processing-profiles` 做版本化流程编辑、启用与运行记录查看；补运行列表接口与 `processing.workflow` 写操作门控。
6. **检索问答与历史会话**：`/namespaces/:id/search` 提供 Namespace 限定的检索与问答，历史会话按 Namespace 归集；`/project/:id` 旧深链兼容解析到 Namespace 检索问答页。
7. 所有新页面满足四态、i18n、1440 / 1024 / 768 适配、可访问性与 token 约束；`pnpm lint && pnpm typecheck && pnpm test && pnpm build` 通过。

### 非目标

- 不做第三方插件市场、沙箱、签名与独立插件进程；不改变 15 个内置插件清单与启停语义。
- 不改 `V2/`、不改历史迁移、不新增数据库表或迁移（本设计所有数据读写都落在现有表和列上）。
- 不删除旧页面文件（`pages/settings/*`、`pages/app/docs/*`、`pages/app/home/*`、`pages/project/*`）；它们保留在仓库中但不再挂在路由上，唯一明确删除的是 P0 过渡文件 `v3/pages/namespace/NamespaceAdapters.tsx`。
- 不实现流式问答输出：新检索问答页使用非流式 `POST /v3/chat/sessions/:id/messages`（`stream: false`），不复用旧 SSE 适配层。
- 不重写图谱画布算法、不新增文档 OCR/多模态/脑图等旧文档详情能力；文档页覆盖 v3 已有文档接口能表达的列表、上传、版本、预览、标签与删除。
- 不做暗色模式；不新增外部字体或图标库。

## 2. 总体方案

```text
packages/contracts/src/api/
  plugins.ts     + config_schema
  tags.ts        + tagGroupUpdateSchema / tagUpdateSchema
  qa.ts          + 新增问答对契约
  excel.ts       + document_title / excelAskSchema
  workflows.ts   + 新增处理流程与运行契约
  chat.ts        + 会话列表 namespace_id 过滤约定
  index.ts       + 导出以上新增 schema / 类型

后端模块
  plugin        -> 插件响应提供 config_schema
  document      -> tags GET /v3/documents/:id/tags；QA 契约校验；Excel Namespace 列表与 document_title
  context       -> /v3/excel/ask 契约校验 + document.excel 门控
  pipeline      -> profile 契约校验 + 409 门控；新增运行列表；运行详情补文档/流程信息
  chat          -> GET /v3/chat/sessions 支持 namespace_id 过滤

frontend/web/src/
  api/v3/domains/
    tags.ts lexicon.ts documents.ts qa.ts excel-v3.ts workflows.ts retrieval.ts   // 新类型化客户端，无 any
    docs.ts search.ts chat.ts excel.ts ...                                        // 旧兼容桥接保留给旧文件，新页面不引用
  v3/components/SchemaForm.tsx              // JSON Schema 子集通用表单
  v3/pages/namespace/
    TagsPage.tsx LexiconPage.tsx DocumentsPage.tsx ExcelPage.tsx QaPage.tsx
    WorkflowsPage.tsx SearchPage.tsx Graph*.tsx（收敛现有 graph 页）
    CapabilitiesPage.tsx（抽屉接入 SchemaForm）
  v3/shell/CommandPalette.tsx               // 文档搜索 + 键盘导航 + 快捷键
  v3/shell/LegacyRedirects.tsx              // 文档深链、/project/:id 解析
  v3/plugins/DisabledPluginNotice.tsx       // 复用停用只读 Banner（管理员跳能力与插件）
  router/index.tsx                          // 直接挂新 v3 页面；旧路由重定向
```

原则：

- **契约先改**：请求 schema、响应 DTO 类型都在 `packages/contracts`；后端路由用 schema 校验请求并构造类型化 DTO，测试固定响应形状。
- **一套插件状态**：新页面全部读写 `useNamespacePluginsStore`（与 P0 侧栏、能力中心共享），停用状态即时生效；写操作后端仍以 `NamespacePluginGate` 为最终权威。
- **旧页面只退不删**：旧页面与旧 legacy 命令桥接留在仓库，但从路由与导航退出；新页面与旧桥接零共享（不复用 `docs.ts` / `search.ts` / `chat.ts` 的 legacy 适配）。
- **无数据库迁移**：新增查询只读现有列（如 `pipeline_runs.document_id/profile_id`、`excel_sheets.namespace_id`）。

## 3. 契约与后端改写

### 3.1 `packages/contracts`

| 模块 | 变更 |
| --- | --- |
| `plugins.ts` | `NamespacePluginResponse` 新增必填 `config_schema: PluginConfigSchema`；定义 JSON Schema 子集类型与 `pluginConfigSchemaSchema`：`{ type: "object", properties: Record<string, PluginConfigFieldSchema>, required?: string[], additionalProperties?: boolean, unsupported?: boolean }`；字段支持 `string / number / integer / boolean / array`、`enum`、`items`、`default`、`description`、`minimum`、`minLength`、`minItems`、`pattern` |
| `tags.ts` | 新增 `tagGroupUpdateSchema { name, namespace_id }` 与 `tagUpdateSchema { name, group_id, namespace_id }`；新增 zod 响应 schema 供后端校验/测试（`tagGroupResponseSchema`、`tagResponseSchema` 等）；导出对应类型 |
| `lexicon.ts` | 保持字段不变，补 zod 响应 schema 与导出；`lexiconUpdateSchema` 继续要求 `word / namespace_id`，`child_words`、`description` 可选 |
| `qa.ts`（新增） | `qaPairCreateSchema`（`namespace_id`、`question`、`answer`、`sub_questions?: string[]`）、`qaPairUpdateSchema`（`question?`、`answer?`、`enabled?`、`sub_questions?: { id?, question, deleted? }[]`）、`qaPairBulkCreateSchema`、`qaPairSetEnabledSchema`、`QaPairResponse`、`QaPairListResponse`、`QaPairImportResponse`（`{ items: { question, answer }[], total }`）等类型 |
| `excel.ts` | `ExcelSheetResponse` 新增 `document_title: string`；新增 `excelAskSchema`（`namespace_id`、`sheet_ids` 1–20、`question` 1–2000）；导出 `ExcelAskRequest` 改为从 schema 推导 |
| `documents.ts` | 保持现有 TS 类型；与 `DocumentTagsResponse` 的 GET/PUT 共用 `{ tag_ids: string[] }` |
| `workflows.ts`（新增） | `workflowStageSchema`（`kind`、`plugin`、`config` 记录）、`workflowProfileCreateSchema`（`namespace_id`、`name`、`content_kind?`、`stages`）、`workflowProfileVersionSchema`（`namespace_id`、`stages`、`corpus_governance?`）、`WorkflowProfileResponse`、`WorkflowProfileListResponse`、`WorkflowStageResponse`、`WorkflowRunSummaryResponse`、`WorkflowRunListResponse`、`WorkflowRunDetailResponse`、`WorkflowStepResponse` 及对应 zod schema |
| `chat.ts` | 会话列表返回结构不变；新增 `chatSessionListQuerySchema` 约定 `cursor? / limit? / project_id? / namespace_id?` |
| `index.ts` | 导出以上新增 schema 与类型 |

`WorkflowRunSummaryResponse` 字段：`id`、`status`（`running | succeeded | blocked | failed | canceled`）、`current_step`、`error`、`profile_id`、`profile_name`、`profile_version`、`document_id`、`document_title`、`started_at`、`finished_at`；列表响应 `{ items, total, offset, limit }`。

### 3.2 后端改动

统一错误语义：插件停用后的写操作与新任务一律 `AppError("plugin_disabled", 409, "plugin_disabled:<key>")`（复用 `NamespacePluginGate.requireEnabled`）；读接口继续放行。

| 接口 | 改动 | 权限 / 门控 | 测试 |
| --- | --- | --- | --- |
| `GET /v3/namespaces/:id/plugins`、`PUT /v3/namespaces/:id/plugins/:key` | 响应由 `responseOf` 通过 `z.toJSONSchema(manifest.configSchema)` 生成 `config_schema`；用 `pluginConfigSchemaSchema` 校验，若 manifest 产生子集外 schema 则返回 `{ type:"object", properties:{}, additionalProperties:false, unsupported:true }`；剥离 `$schema`/标题等多余字段。不改变现有 `enabled/config` 校验与存储 | 不变 | `plugin-service` / `plugin-routes` 增加 `parser-router` 与 `passage.index` 的 schema 断言；空 schema 返回空 properties；遍历 15 个内置 manifest 断言转换不进入 `unsupported` |
| `GET /v3/documents/:id/tags`（新增） | 读取文档当前标签，返回 `DocumentTagsResponse { tag_ids }`；文档不存在 404 | 读文档 ACL；不门控（停用后仍可读） | tag 路由测试：返回已绑定标签；跨 Namespace/不存在 404 |
| `PATCH /v3/tag-groups/:id`、`PATCH /v3/tags/:id` | 改用 `tagGroupUpdateSchema` / `tagUpdateSchema`；响应按契约类型构造；保持 `namespace_id` 可在 body 或 query 传入 | 不变（写门控 `document.tags`） | 既有标签测试 + 新 schema 校验用例（缺字段 400） |
| `/v3/lexicon/synonyms`、`/v3/lexicon/terms` | 请求已用契约 schema；响应按 zod 契约类型固定；保持列表 `word/limit/offset`、详情、删除 | 不变（写门控 `retrieval.lexicon`） | 既有 lexicon 测试通过；补 PATCH 非法体 400 |
| `/v3/qa-pairs` 全部写接口 | 用 `qa.ts` schema 替换手写 `body.xxx as` 与 `any` 式解析：POST 校验 `question/answer/sub_questions`；bulk 校验 `items` 1–200；enabled 校验 `ids/enabled`；PATCH 校验可选字段与子问题结构；响应 `pairDto` 固定含 `sub_questions: { id, question, created_at }[]`；`import` 返回 `QaPairImportResponse` | 不变（写门控 `document.qa`） | 新增契约校验测试：空 question/answer、非法 bulk/enabled、PATCH 子问题；既有 qa 测试保持通过 |
| `GET /v3/excel/sheets` | 支持两种查询之一：`document_id`（现有行为）或 `namespace_id`（新增：列出该 Namespace 所有 active sheet，join `documents` 得 `document_id` 公共 ID 与 `document_title`）；两者都缺 400。响应每条 sheet 都带 `document_title` | 读空间/文档 ACL；不门控 | 新增 `listSheetsByNamespace` repository 查询测试；路由两种入参、缺少参数 400、跨空间拒绝 |
| `POST /v3/excel/ask` | 使用 `excelAskSchema` 校验；增加 `document.excel` 门控：在鉴权后 `gate.requireEnabled(namespaceId, "document.excel")`，停用返回 409 | 读空间 ACL + `document.excel` 门控 | context Excel 路由测试：停用 409；非法入参 400；正常回答保持 |
| `POST /v3/processing-profiles`、`PUT /v3/processing-profiles/:id`、`POST /v3/processing-profiles/:id/activate` | 请求体改用 `workflowProfileCreateSchema` / `workflowProfileVersionSchema` 校验；路由先 `gate.requireEnabled(namespaceId, "processing.workflow")`；`ProfileService.assertPluginsEnabled` 改调 `gate.requireEnabled`（含 `processing.workflow` 与每个 stage 插件），统一抛 409 `plugin_disabled:<key>`；`profileDto` 的 stages 只输出 `kind/plugin/config`；`registerProfileRoutes` 注入 `gate`（可选，默认 allowAll） | 写权限 + `processing.workflow` 门控；读接口（GET list/detail）不变、不门控；`POST activate` 需门控 | 更新 `pipeline/tests/plugin-gate.test.ts` 三处 profile 用例期望为 409 `plugin_disabled`；新增契约 400、activate 停用 409、读接口停用仍 200 |
| `GET /v3/pipeline-runs`（新增） | 新增列表接口：必填 `namespace_id`；可选 `status`、`profile_id`、`document_id`（公共 ID）、`limit`（默认 20，最大 100）、`offset`；按 `started_at desc` 返回摘要并 join `processing_profiles` / `documents` 得 `profile_id(public)`、`profile_name`、`profile_version`、`document_id(public)`、`document_title`、`started_at`、`finished_at`；`total` 计数 | 读空间 ACL；不门控 | `run-routes` 测试：列表过滤 status/profile/document、分页与总数字段；非法 limit 400 |
| `GET /v3/pipeline-runs/:id` | 响应在现有字段外补充摘要字段（profile_name、document_id 公共值、document_title），步骤结构不变；仍按 `namespace_id` 限定 | 不变 | 既有测试扩展断言 |
| `GET /v3/chat/sessions` | 支持可选 `namespace_id` 查询：解析公共 ID 并 `authorize read space`，仓库按 `namespace_ids` 数组包含过滤；与 `project_id`、`cursor` 可组合 | 读空间 ACL（仅返回当前用户自己的会话） | chat 路由/仓库测试：按 namespace 过滤只返回包含该 Namespace 的会话；不传保持原行为 |

**不新增手动启动运行接口**：Pipeline 运行由文档入库/解析流程自动创建（现有 `pipelineStarter` 行为），工作流页只做流程编排、激活与运行记录查看，不放置无效的“立即运行”按钮。

## 4. 前端类型化 API 与共享设施

### 4.1 新 API 域文件（全部 `@corekg/contracts` 类型 + `rest()`，禁止 `any`）

| 文件 | 方法（概要） |
| --- | --- |
| `domains/tags.ts` | `listTagGroups`、`createTagGroup`、`updateTagGroup`、`deleteTagGroup`、`listTags`、`createTag`、`updateTag`、`deleteTag`、`getTagTree`、`getDocumentTags`、`setDocumentTags` |
| `domains/lexicon.ts` | `listLexicon(kind, query)`、`getLexicon`、`createLexicon`、`updateLexicon`、`deleteLexicon` |
| `domains/documents.ts` | `listDocuments(ns, { q?, parentId?, cursor?, limit? })`、`getDocument(id)`、`uploadDocument(ns, file, { title?, parentId? })`（`FormData` 走 `rest` 或独立 `multipartRequest`）、`uploadDocumentVersion(id, file)`、`switchCurrentVersion(id, versionNo)`、`getPreviewUrl(id, versionNo, expires?)`、`deleteDocument(id)`、`listDocumentTree(ns)` |
| `domains/qa.ts` | `listQaPairs(ns, query)`、`createQaPair`、`updateQaPair`、`deleteQaPair`、`bulkCreateQaPairs`、`setQaPairsEnabled`、`importQaPairs(ns, file)` |
| `domains/excel-v3.ts` | `listExcelSheets({ namespaceId } | { documentId })`、`listExcelRows(sheetId, offset, limit)`、`askExcel({ namespace_id, sheet_ids, question })` |
| `domains/workflows.ts` | `listProfiles(ns)`、`getProfile(ns, id)`、`createProfile`、`createProfileVersion`、`activateProfile`、`listPipelineRuns(ns, query)`、`getPipelineRun(ns, id)` |
| `domains/retrieval.ts` | `queryRetrieval({ namespace_ids, query, top_k })` |
| `domains/chat-v3.ts`（或扩展 `chat.ts` 仅新增导出） | `listChatSessions({ namespace_id?, project_id?, cursor?, limit? })`、`createChatSession`、`listChatMessages(sessionId, limit?)`、`askChatMessage(sessionId, question)`、`deleteChatSession`、`renameChatSession`、`getChatProject(id)` |

说明：

- 现有 `domains/docs.ts`、`search.ts`、`chat.ts`、`excel.ts` 被旧页面/legacy 命令注册引用，保留不动；新页面禁止导入它们。`chat.ts` 若无法避免与旧文件同名，则新增 `chat-v3.ts`，不让旧桥接继续膨胀。
- 上传请复用现有 `api/v3/client` 的认证与错误处理；如 `rest` 不支持 `FormData`，在 `client.ts` 增加一个基于同一 token/baseURL 的 `multipart` 方法，不另起请求实例。
- 列表分页、query 拼接集中在各域文件，页面不手写 URL 字符串。

### 4.2 插件 store 与共享组件

- `v3/namespace/plugins.ts` 增加 `saveConfig(namespaceId, key, config)`：调用 `PUT /v3/namespaces/:id/plugins/:key { config }`；成功更新共享 `entries[ns].items`；失败返回原因并保留原值，不破坏启停状态；pending 状态按 `key` 记录避免并发覆盖。
- 新增 `v3/components/SchemaForm.tsx`：受控组件，输入 `{ schema: PluginConfigSchema; value: Record<string, unknown>; onChange; disabled? }`，输出/消费普通对象；字段错误由 SchemaForm 产生，页面负责提交与展示后端错误。供能力与插件详情 Drawer 与工作流阶段配置共用。
- 新增 `v3/plugins/DisabledPluginNotice.tsx`：持久 warning Alert「「{name}」已停用，当前为只读视图；启用后可继续编辑。」，Namespace 管理员带「前往能力与插件」链接；用于标签/词表/Excel/问答/图谱/工作流页。
- 新增 `v3/components/PageHeader.tsx` 可选地复用页面标题/说明/主操作布局（若现有页面结构已一致，可在计划中决定是否抽出，避免无谓抽象）。

## 5. 插件配置 schema 表单

### 5.1 后端输出（契约见 §3）

`NamespacePluginResponse.config_schema` 由 manifest 的 Zod schema 实时转换：

- `parser-router`：`{ type:"object", properties:{ chain:{ type:"array", minItems:1, items:{ type:"string", enum:["mineru","plaintext","excel"] } } }, required:["chain"], additionalProperties:false }`
- `passage.index`：`properties` 含 `chunkerVersion`（`type:"string"`, `minLength:1`, `default:"v1"`）与 `modelProfileId`（`type:"integer"`, `minimum:1`）；`required` 取决于 Zod 可选性（只有默认值/必填才进 required，实际以 `z.toJSONSchema` 结果为准）
- 其余内置插件：空 `properties`（无可配置项）

安全：后端仍以 `manifest.configSchema.safeParse` 与 `configSecretError` 拒绝未知键与疑似密钥；`config_schema` 只描述形状，不包含密钥值。

### 5.2 SchemaForm 渲染范围

| JSON Schema 形态 | 控件与校验 |
| --- | --- |
| `string` 无 enum | `Input`；应用 `required`、`minLength`、`pattern`、`default`；空值可选字段不写入对象 |
| `string`/`number`/`integer` 有 `enum` | `Select`（单选）；值为 enum 对应原生类型 |
| `number`/`integer` | `InputNumber`；应用 `required`、`minimum`；整数用 `precision={0}` |
| `boolean` | `Switch` |
| `array` 且 `items.enum` 为标量 | `Select mode="multiple"`（或 Checkbox 组），保序；应用 `required` 与 `minItems`；值为 `string[]`/`number[]` |
| 其它数组/嵌套对象 | 不猜结构：在表单中显示禁用说明「该字段暂不支持可视化编辑」，该插件不提供保存（`config_schema.unsupported` 或存在不支持字段时） |
| 空 `properties` | 不显示编辑按钮，详情显示「该插件没有可配置项」 |

- 表单初值：当前 `config` 合并字段 `default`；缺失必填显示必填提示。
- 提交前本地校验必填、类型、`minItems`、`minLength`、`minimum`；通过后发送完整对象（只包含 schema 定义的属性，不发送未知键）。
- 后端返回错误（400 `invalid_plugin_config` / `invalid_argument`）时在表单内显示 Alert（如「配置无效：请检查必填项与取值」），保留用户输入供修改重试，不关闭抽屉。
- 不使用 JSON 文本域作为表单替代。

### 5.3 能力与插件详情 Drawer

- 展示信息保持 P0：名称、key、版本、类型、资源类型、入口链接、当前配置摘要。
- 管理员且 `config_schema.properties` 非空：点击「编辑配置」进入表单（抽屉内一次只展示一个可编辑区域，底部「保存」「取消」）；保存中 loading；成功 toast「配置已保存」并更新摘要；失败保留表单与错误 Alert。
- 非管理员：只读展示当前配置（键值列表或只读代码块）+ 不可编辑说明「仅命名空间管理员可以修改插件配置」。
- 无可配置项：显示「该插件没有可配置项」，不显示编辑按钮。
- 配置保存与启停相互独立：只保存配置不会改变 `enabled`；只切换启停不会覆盖 `config`（后端已有语义，保持并测试）。

## 6. 页面重写（标签、词表、文档、Excel、问答对、图谱外层）

通用规则（所有页面）：

- 标题/说明/主操作由页面自身渲染（不再嵌套旧页面）；所有可见文案走 `pages.json` 的 `v3.namespace.pages.*` / `v3.namespace.*` key，四语言 key 齐全（zh-CN、en-US 完整翻译；zh-TW、fr-FR 至少写入英文文案，不缺失 key）。
- 四态：加载 Skeleton；空态带下一步；错误态显示原因 + 重试；无权限/停用按各自规则。写操作按钮 loading 防重复；破坏性删除用 Popconfirm 且按钮写动作名。
- 表格 `scroll={{ x: ... }}`，窄屏操作区换行；颜色字号只用 token / `v3/style.css` 类，不使用 hex 与内联字号；消息统一 `App.useApp().message`。
- 旧路由 `NamespaceAdapters.tsx` 不再使用；路由直接 lazy import 新页面文件。
- 插件停用：页面通过 `PluginRoute` 的 `allowDisabled`（或页面自身读 store）进入只读视图；写操作隐藏并显示 `DisabledPluginNotice`；管理员可从通知跳转能力与插件。标签/词表仍受 Namespace 管理员限制：非管理员直接访问显示无权限态。

### 6.1 标签与分类 `/namespaces/:id/tags`

- Tabs 写 URL：`?tab=groups`（默认）与 `?tab=tags`；切换 Tabs 用 `setSearchParams`。
- 分组页：搜索名称、分页表格（名称、创建时间、操作）、唯一主操作「新建标签分类」；新建/编辑 Modal（名称必填 1–64）；删除 Popconfirm。调用 `tags.ts` 域。
- 标签页：名称搜索 + 分类筛选（分组下拉）、分页表格（标签名、所属分类、创建时间、操作）；主操作「新建标签」；新建/编辑 Modal（名称、所属分类 Select，分类为空时提示先去创建分类）；删除 Popconfirm。
- 权限：仅 Namespace 管理员可进入；非管理员显示 `PageState kind="forbidden"`；`is_admin` 从 `useNamespaceStore` 读取。
- 停用（`document.tags`）：保留列表读取与筛选（`GET /v3/tags`、`GET /v3/tag-groups` 不门控），顶部显示 `DisabledPluginNotice`，隐藏新建/编辑/删除与主操作。
- API 错误（如重名 409 `tag_name_exists`）：表单内 Alert 说明并保留输入。

### 6.2 词表 `/namespaces/:id/lexicon`

- Tabs 写 URL：`?tab=synonyms`（默认）与 `?tab=terms`。
- 同义词：搜索主词、分页表格（主词、同义词标签列表、创建/更新时间、操作）；新建/编辑 Modal：主词必填（1–64）、至少一个同义词子词（动态增删 Input，最多 10 个，自动去重/去空），保存调用 `createLexicon('synonyms')` / `updateLexicon`；删除 Popconfirm。
- 行业名词：搜索、分页表格（名词、说明、更新时间、操作）；新建/编辑 Modal：名词必填、说明可选（≤255）。
- 权限与停用：同标签页——管理员专用；`retrieval.lexicon` 停用保留读取、显示 Banner、隐藏写操作。
- 错误（如词条已存在/校验失败）在 Modal 内 Alert 展示。

### 6.3 文档 `/namespaces/:id/docs`

- 页面结构：标题「文档」+ 说明；顶部搜索框（按标题，提交/防抖后写入 `?q=`）与管理员/有写权限者可见的主操作「上传文档」。列表（表格或紧凑列表）展示标题、MIME/类型、状态/解析状态（来自当前版本）、创建时间、操作「查看」；支持游标加载更多或分页 `limit=20`。标题搜索直接走 `GET /v3/documents?namespace_id=&q=&limit=`，不再使用旧文档树组件。
- 上传文档 Modal：文件选择（必填）+ 可选标题；成功后关闭、刷新列表并轻提示「文档已上传，正在处理」；失败保留弹窗并显示错误 Alert。
- 文档详情 Drawer：由 URL `?doc=<documentPublicId>` 驱动（可刷新/分享；关闭时移除 query）：
  - 加载 `GET /v3/documents/:id`（文档 + 版本列表）与 `GET /v3/documents/:id/tags`；标签名通过 `GET /v3/tags/tree` 按 id 映射，标签树读取失败时只读显示标签 id 或隐藏标签区错误，不影响主体。
  - 版本区：表格展示版本号、大小、MIME、内容类型、解析/索引状态、当前版本标记、创建时间；操作：预览（调用 `preview-url` 获取短期 URL 新窗口打开，按钮 loading）、设为当前（仅 `indexed`/满足切换条件版本，调用 switch-current，成功刷新）、上传新版本（文件选择）。
  - 标签区：显示当前标签 Tag；管理员且 `document.tags` 启用时可编辑（Select multiple 来自 tags tree，保存 `PUT /v3/documents/:id/tags`）；否则只读展示并说明原因（如插件停用/仅管理员可编辑）。
  - 删除按钮（Popconfirm「删除文档」）：调用 `DELETE /v3/documents/:id`（软删除），成功后关闭 Drawer + 刷新列表。
  - 文档页本身是内核入口，`document.tags` 停用不影响文档列表/详情/预览/上传/删除。
- 状态：列表 loading Skeleton / 空态（无文档 + 上传主操作，无写权限时说明）/ 错误 + 重试；详情 Drawer 独立 loading/error + 重试；`?doc=` 指向不存在文档显示错误态并可关闭。
- 旧文档深链（`/docs/detail/:id/...`、`/docs/excel/:id` 等）由路由重定向到当前 Namespace `/docs`（见 §10），不保留旧 `DocsPage` 挂载。

### 6.4 Excel 表格 `/namespaces/:id/excel`

- 页面结构：标题 + 说明；左侧/上方表列表（`GET /v3/excel/sheets?namespace_id=`，按 `document_title` + sheet 名展示），选中 sheet 后用 `GET /v3/excel/sheets/:id/rows?offset=&limit=` 渲染数据表格（列头用 `source_name || name`，横向滚动，分页 offset/limit，显示总行数）。无 sheet 时展示空态（引导去文档上传 Excel 文档）；读取失败错误 + 重试。
- 问答区（侧栏或下方 Card）：文本输入问题 + 当前选中 sheet 作为 `sheet_ids` 提交 `POST /v3/excel/ask`；提交中 loading；结果展示回答文本、生成 SQL（只读代码块）、结果表格（columns/rows）与引用 sheet 名称；失败显示错误 Alert + 可重试。
- 停用（`document.excel`）：表列表、行数据继续可读（`GET` 不门控）；顶部 `DisabledPluginNotice`，隐藏问答区与提交按钮（后端仍 409）。
- 权限：读列表/行遵循 ACL；问答遵循后端授权与错误展示。

### 6.5 问答对 `/namespaces/:id/qa`

- 页面结构：标题 + 说明；工具栏：搜索问题/答案（`q`，写 `?q=` 或本地防抖）、过滤启用状态（本地/接口支持范围）、主操作「新建问答对」、次操作「导入」；表格展示问题、答案（截断 + Tooltip/展开）、来源（手动新建/本地上传按 `source_from` 映射文案，未识别显示原值）、启用开关、更新时间、操作（编辑/删除）。分页 `offset/limit`，显示总数。
- 新建/编辑 Modal：问题必填、答案必填（多行）；子问题动态列表（编辑时保留现有 id、支持删除标记，新增无 id；至少 0 个）；保存调用 create/update。错误在 Modal 内 Alert 展示。
- 启用开关按行调用 `POST /v3/qa-pairs/enabled { ids:[id], enabled }`（行内 loading，失败回滚并显示行内错误/重试或用 message + 刷新）。删除 Popconfirm。
- 导入 Modal：上传 `.xlsx/.csv` → 调用 `POST /v3/qa-pairs/import` 预览解析出 `items` → 用户确认「导入 N 条」后调用 `POST /v3/qa-pairs/bulk` 写入；预览为空提示；解析/导入错误保留弹窗并显示 Alert。
- 停用（`document.qa`）：读取列表保留；顶部 Banner；隐藏新建、导入、编辑、删除、启用开关。
- 权限：写操作由后端写权限校验；403 以错误提示呈现。

### 6.6 语义图谱外层（收敛现有 `v3/pages/graph/*`）

- 保留现有 4 个页面与画布/导入/模板等交互，不做功能重写；本任务收敛外层与合规：
  - 全部硬编码中文（`message.*`、按钮、空态、错误）迁到 `v3.namespace.pages.graph.*` i18n key；`message` 改用 `App.useApp()`。
  - 清理内联硬编码颜色/字号，改用 token 或 `v3/style.css` 类（`GraphCanvas` 中非样式计算需要的颜色映射走已有 token/CSS 变量；确需画布颜色常量时放入 `tokens.ts` 引用，不在页面散落 hex）。
  - 列表页/详情页/找关联页使用 `PluginRoute allowDisabled`：`semantic.graph` 停用时展示 `DisabledPluginNotice`，保留只读查看能力（隐藏新建、导入、编辑节点/关系、删除、应用模板、识别标签等写操作）；编辑页在停用时展示停用说明页（写专用页面）。
  - 图谱路由仍为 `/namespaces/:id/graph`、`/graph/detail?id=`、`/graph/edit`、`/graph/search-relationship`，Namespace 参数化沿用 P0。
- 测试：至少覆盖停用只读时隐藏写操作并显示 Banner、关键文案随语言切换、列表按当前 Namespace 请求。

## 7. 处理工作流 `/namespaces/:id/workflows`

### 7.1 页面结构

- 标题「处理工作流」+ 说明「按内容类型编排解析、索引与发布阶段；启用的流程在文档入库时自动运行。」；唯一主操作「新建流程」（可写时）。
- Tabs 写 URL：`?tab=profiles`（默认）与 `?tab=runs`；切换保留在 URL。
- 插件停用（`processing.workflow`）：允许读取 profiles 与 runs（GET 不门控），页面顶部 `DisabledPluginNotice`，隐藏新建/编辑/激活/重试运行等写操作。`PluginRoute allowDisabled` 包裹页面，数据加载继续。

### 7.2 流程配置 Tab

- 数据来自 `GET /v3/processing-profiles?namespace_id=`，按 `name` 分组，组内按 `version` 降序；每组显示名称、内容类型（文本/Excel）、当前启用版本徽标、版本列表（版本号、默认/当前、阶段摘要 `parser → index → publisher` 的插件名与版本、操作）。
- 每组操作（管理员/可写且插件启用）：
  - 「编辑为新版本」：打开流程编辑器，预填当前选中版本 stages，name/content_kind 只读，保存调用 `PUT /v3/processing-profiles/:id`（传当前版本 id 作为基准创建新版本，body 含 `namespace_id`、`stages`）。
  - 「激活」：仅非默认版本显示，调用 `POST /v3/processing-profiles/:id/activate { namespace_id }`，成功后刷新列表并提示「已启用流程「{name}」v{version}」。
- 「新建流程」编辑器：名称（必填 1–128）、内容类型 Select（文本/Excel）、阶段列表编辑器。
- 阶段编辑器（Drawer 或 Modal，宽度适配窄屏）：
  - 阶段按顺序展示：序号、类型标签、插件 Select、配置表单（`SchemaForm`，schema 来自插件 store 的 `config_schema`）、上移/下移/删除按钮。
  - 「添加阶段」：按类型分组列出当前 Namespace 已启用且支持该内容类型的阶段插件（来自 `GET /v3/namespaces/:id/plugins` 的 `kinds`、`config_schema`、`enabled` 与当前 catalog 名称）；已停用插件不出现在可选列表，并显示说明「仅已启用的插件可加入流程」。
  - 前端校验镜像后端：parser 恰好一个且在第一；publisher 恰好一个且在最后；index 至多一个；内容类型 Excel 只允许 parser 与 publisher；每个阶段配置通过 `SchemaForm` 校验后才能保存。
  - 阶段 plugin 存储为 `key@version`（由所选插件响应的 `key` 与 `version` 拼接）；config 为 SchemaForm 输出对象。
  - 保存成功后关闭编辑器，刷新列表（新版本非默认，需由用户点「激活」）。
  - 失败：400（如 `profile_invalid: ...` / 配置无效）或 409 `plugin_disabled` 在编辑器内 Alert 显示；保留输入；若 409 同时触发插件 store reload。
- 状态：加载 Skeleton / 空态（还没有流程 + 说明与新建按钮）/ 错误 + 重试。

### 7.3 运行记录 Tab

- 参数：`GET /v3/pipeline-runs?namespace_id=&limit=20&offset=&status=`；表格列：文档标题（链接到文档详情 `?doc=`，若文档已删/不存在则显示标题）、流程（`profile_name v{profile_version}`）、状态（Tag 文案 + 颜色，非仅颜色）、当前步骤、开始时间、结束时间、错误摘要。顶部过滤：状态下拉（全部/运行中/成功/阻塞/失败/已取消）、刷新按钮（loading）。运行中记录存在时每 5 秒自动刷新一次（页面隐藏或没有 running 时停止），也允许手动刷新。
- 行点击/「查看」打开运行详情 Drawer：调用 `GET /v3/pipeline-runs/:id?namespace_id=`；展示摘要信息 + 步骤列表/时间线（步骤号、类型、插件及版本、状态、错误、耗时若可得，配置与输出以只读 JSON 代码块/折叠面板展示）。详情 loading/error + 重试。
- 空态：没有运行记录时说明「上传文档后会自动生成处理运行记录」；没有运行中记录时不轮询。
- 停用/权限：读取保留，隐藏所有写操作；无写权限时不显示新建/编辑/激活。

## 8. 检索问答、历史会话与 `/project/:id`

### 8.1 `/namespaces/:id/search`

- 页面两个 Tab 写 URL：`?tab=search|ask`，默认 `search`；标题「检索问答」。旧 `/search?search=<JSON>` / `/QA` 重定向保留 query：若带旧 `search` JSON，页面首次加载解析其中的 `text` 作为初始检索词并替换为 `?tab=search&q=`，解析失败不报错，落到默认检索空态。
- **检索 Tab**：
  - 搜索框 + 主操作「检索」（Enter 提交）；将 query 写入 URL `?tab=search&q=`；调用 `POST /v3/retrieval/query { namespace_ids:[id], query, top_k:20 }`，带请求序号防竞态（新请求取消/忽略旧响应）。
  - 结果卡片：内容片段、文档标题（批量按 `document_public_id` 调 `GET /v3/documents/:id` 取标题并缓存；失败回退短 ID）、页码/位置、分数（保留 2 位）、证据标签；文档标题链接到 `/namespaces/:id/docs?doc=<document_public_id>`。
  - 降级：响应 `degraded` 非空时顶部 warning Alert 列出可读原因（i18n 映射，未知值显示原值）；`items` 为空显示空态「没有找到相关内容，尝试更换关键词」。
  - 加载态（按钮 loading + 结果区 Skeleton）、错误态（原因是 + 重试保留 query）。
- **问答 Tab**：
  - 布局：桌面左列历史会话（约 280px）+ 右侧当前对话；≤1024 历史会话收进可打开的 Drawer/折叠按钮。
  - 历史会话列表：`GET /v3/chat/sessions?namespace_id=<id>&limit=50`（若 URL 带 `?project=<id>` 且项目属于当前 Namespace，再传 `project_id`）；每项显示标题（空标题显示「未命名会话」）、更新时间；选中项加载 `GET /v3/chat/sessions/:id/messages?limit=50`；支持「重命名」（Modal，PATCH）、「删除」（Popconfirm，DELETE）与「新建会话」按钮。会话标题为空时以首问截断作为默认标题（创建会话时 `title`）。
  - 当前对话：消息列表（user/assistant 气泡、时间、引用文档链接到 `?doc=`、降级/错误提示）；空会话显示引导问题与说明「回答仅基于当前命名空间的已启用内容」。输入框（多行，Enter 发送、Shift+Enter 换行，输入法 composing 时不发送）+ 主操作「发送」。发送逻辑：
    1. 无当前会话时先 `POST /v3/chat/sessions { namespace_ids:[id], mode:"forest", title: <首问截断> }`。
    2. `POST /v3/chat/sessions/:sessionId/messages { question, stream:false }`；loading 时禁用发送与切换会话，避免并发；成功后重新加载消息（或合并响应中的 user_message/message）并刷新会话列表（更新时间/标题）。
    3. 失败：保留输入内容，在当前对话区显示 Alert「提问失败：<原因>」+「重试」按钮（重试再次发送同一问题）；不丢失历史消息。若返回 404（会话已删）回到新建会话流程。
  - 引用链接点击跳转文档详情；不离开当前页外链。
- 无权限/不存在 Namespace：沿用 `NamespaceLayout` 当前处理；成员可用检索问答（会话归个人）。

### 8.2 历史会话并入

- 历史会话列表只归集包含当前 Namespace 的会话（后端 `namespace_id` 过滤），不再挂在旧全局首页；旧 `/` 仍按 P0 重定向到当前 Namespace 概览。
- 暂不迁移“项目”管理界面：`?project=<id>` 仅作为过滤条件；会话本身跨项目可查询。

### 8.3 `/project/:id/*` 兼容路由

- 新增 `LegacyProjectRedirect` 替换旧 `<Project />` 路由元素（旧 `pages/project` 文件保留不删、不再路由）：
  1. 读取当前 Namespace 与路径参数 `id`。
  2. 尝试 `GET /v3/chat/projects/:id`（把 `id` 当公共 ID）：成功且 `namespace_ids` 非空 → 跳转 `/namespaces/<namespace_ids[0]>/search?tab=ask&project=<id>`。
  3. 项目查询 404 或失败：若有当前 Namespace → 跳到 `/namespaces/<current>/search?tab=ask` 并提示「未找到原项目，已进入当前命名空间的检索问答」；无当前 Namespace → `/namespaces` 并提示选择命名空间。
  4. 重定向有短暂 loading 态，不产生循环、不落空白。
- 移除路由中旧 Project lazy 加载与 `gated('history', ...)` 包裹；导航中本就没有入口。

## 9. 命令面板（文档搜索 + 快捷键）

### 9.1 快捷键

- 在 `V3Shell`（或 `TopBar`）注册 `window` `keydown`：`(e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'` 时 `preventDefault()` 并切换命令面板打开；输入法 composing 时忽略；组件卸载清理监听。
- 顶栏搜索按钮、快捷键均可打开；面板关闭时重置输入与选中项。Esc 关闭（Modal 原生支持，确保焦点回到触发元素）。

### 9.2 搜索与分组

- 分组固定顺序：页面（当前 Namespace 侧栏可见项）、命名空间、文档；仅渲染非空组。
- 文档组：仅当有当前 Namespace 且 `keyword.trim() !== ''` 时触发；取消/忽略空查询。输入 200ms 防抖后调 `GET /v3/documents?namespace_id=<ns>&q=<keyword>&limit=8`，使用请求序号/取消标记防止旧响应覆盖新输入；输入清空立即清空文档结果并取消 pending。
- 文档项显示标题（主文案）与短的文档 ID/类型（次要文案）；选择后跳转 `/namespaces/<ns>/docs?doc=<id>`；关闭面板。
- 面板内显示：
  - 文档加载中：一行 Spinner/文案「正在搜索文档…」；
  - 文档请求失败：行内错误文案 +「重试」按钮（重新发起当前关键词请求）；
  - 全部无结果：空态文案「没有找到匹配项」；
  - 关键词非空且无文档命中：仍显示页面/命名空间匹配（可能为空），文档组显示「没有匹配的文档」。
- 页面项/命名空间项过滤沿用现有包含匹配（大小写不敏感）；保持对插件停用/权限的可见性规则（由 `sidebarSections` 生成）。

### 9.3 键盘与可访问性

- 将当前可见项目按渲染顺序扁平化为 `selectableItems`；维护 `activeIndex`：
  - `ArrowDown` / `ArrowUp` 循环移动；鼠标 hover 同步 active；`activeIndex` 随关键词/分组变化重置到 0（无项目时为 -1）。
  - `Enter` 激活当前项；若输入法 `isComposing` 或 `activeIndex < 0` 不触发；`Esc` 关闭。
  - active 项加视觉高亮类并用 `aria-selected="true"`，列表容器 `role="listbox"`、项 `role="option"`，输入框 `aria-controls` 指向列表 id；active 项滚动到可见区域。
- 文案新增 `v3.namespace.palette.documents`、`searching`、`searchingError`、`retry`、`noDocuments`、`shortcutHint` 等，四语言齐全。

## 10. 路由与旧入口收敛

| 旧/过渡 | P1 处理 |
| --- | --- |
| `/namespaces/:id/tags`、`/lexicon`、`/docs`、`/excel`、`/qa`、`/graph*`、`/workflows`、`/search` | 路由 lazy import 新 v3 页面（不再经 `NamespaceAdapters`） |
| `/docs`、`/docs/*`（含 detail/excel/db/cad/qa 子路径） | 全部重定向到当前 Namespace `/namespaces/:current/docs`（无当前 Namespace 时 `/namespaces` + 提示），不删除旧文件与数据 |
| `/name` 原有的 `/settings/tag*`、`/settings/synonym`、`/settings/industry-term`、`/graph*`、`/search`、`/QA`、`/`、`/global` | 保持 P0 重定向不变；`/search`、`/QA` 仍保留 query 交给新检索问答页解析 |
| `/project/:id/*` | 新 `LegacyProjectRedirect` 解析到 Namespace 检索问答；无结果落地见 §8.3 |
| `v3/pages/namespace/NamespaceAdapters.tsx` | 所有页面改直连后删除该文件；同步更新测试与 lint 检查 |
| 旧页面组件与 legacy 域适配（`pages/settings/*`、`pages/app/docs/*`、`pages/app/home/*`、`pages/project/*`、`api/v3/domains/docs.ts` 等） | 文件保留、不再从路由引用；新页面不导入 |

- 路由表新增 `v3/pages/graph` 由页面自身承载插件只读包装，不再需要适配文件。
- 保持 `NamespaceLayout` 对 Namespace 存在性校验与 `/namespaces/:id` 默认概览不变。

## 11. i18n、响应式与可访问性

- 新增 key 统一放在 `pages.json` 的 `v3.namespace.pages.<feature>.*` 与 `v3.namespace.palette.*` / `v3.namespace.common.*`；四个 locale 文件 key 集合必须一致（zh-CN/en-US 完整翻译；zh-TW/fr-FR 可写英文占位但不得缺 key）。
- 约定术语：命名空间、来源、文档、处理工作流、能力与插件、标签分类、标签、词表、语义图谱、Excel 表格、问答对、检索问答、数据库连接、运行记录、阶段、启用/停用、只读。
- 新页面不新增 hex、不写死字号；沿用 `v3/design/tokens.ts`、`v3/style.css` classes、antd 5。表格窄屏横向滚动、操作区换行；1440/1024/768 验证无页面级横向溢出。
- 所有图标按钮有 `aria-label` + Tooltip；开关/状态标签有文字；Tabs/Tab 键盘可达；Drawer 焦点管理与 Esc 关闭沿用 antd；加载按钮禁用防重复。
- 状态不只靠颜色；错误文案给出原因与下一步（重试/去能力与插件/联系管理员）。

## 12. 测试与验收

### 12.1 后端测试（Vitest）

- `plugin-service` / `plugin-routes`：`config_schema` 暴露、空 schema、全部内置 manifest 转换、配置更新不带 enabled 时保留 enabled、切换 enabled 时保留 config（现有测试补断言）。
- `document`：标签文档 GET；QA 契约校验（400 用例）；Excel Namespace sheet 列表与 `document_title`、repository 查询。
- `context`：`/v3/excel/ask` 停用门控 409、非法请求 400。
- `pipeline`：profile 写接口停用 409（`processing.workflow` 与阶段插件）、读接口停用仍 200、契约 400、运行列表过滤/分页/join 字段、运行详情新字段。
- `chat`：会话列表 `namespace_id` 过滤（含组合 `project_id`）。
- 既有全部后端测试更新并保持通过。

### 12.2 前端测试（Vitest + Testing Library）

每个新页面/组件至少一组行为测试（mock `send`/`rest` 或直接 mock 域模块，沿用现有测试模式）：

1. `tags` / `lexicon`：Tab URL 切换、列表与搜索/分页、新建/编辑/删除成功与失败提示、管理员/非管理员、插件停用只读隐藏写操作。
2. `docs`：列表与标题搜索、上传成功刷新、打开 `?doc=` 详情、版本预览/切换、标签只读与可编辑、删除确认、错误重试、空态。
3. `excel`：sheet 列表、行表格分页、问答成功展示答案/SQL/结果表、停用后隐藏问答并保留浏览。
4. `qa`：列表/搜索/新建/编辑/删除/启用开关回滚、导入预览与确认 bulk、停用只读。
5. `graph`：停用只读 Banner 与隐藏写操作、i18n 文案（至少 zh-CN/en-US 切换）。
6. `capabilities` / `SchemaForm`：空 schema 无编辑按钮、有 schema 渲染字段与默认值、必填/minItems 校验、保存成功更新 store、后端 400 显示 Alert 保留输入、非管理员只读、`unsupported` 不提供表单。
7. `workflows`：profiles 分组与版本、新建流程阶段校验（parser 首/publisher 尾/index 至多一个/excel 限制）、阶段配置 SchemaForm、保存新版本、激活、运行列表状态过滤与详情步骤、停用只读隐藏写操作、请求错误 409 提示。
8. `search`：检索请求限定当前 Namespace、结果显示/降级/错误重试；问答创建会话/发送消息/历史加载/删除/重命名/失败重试；`/project/:id` 解析重定向用例。
9. `command-palette`：⌘/Ctrl+K 打开、文档防抖搜索与竞态只采纳最新响应、上下/回车/Esc 键盘导航、加载/错误重试/空态、跳转 `?doc=`、页面与 Namespace 过滤。
10. 路由测试：旧 `/docs*`、`/project/*` 重定向正确且无循环；旧 settings/tag、lexicon、graph 路由保持；新页面懒加载可到达。
11. i18n key 完整性测试：zh-CN / en-US / zh-TW / fr-FR 的 `pages.json` key 集合一致（或至少新增 `v3.namespace` 子树一致）。

### 12.3 验收标准

1. 六个旧页面入口均渲染新 v3 页面；新页面无 `any`、无硬编码中文、无新增 hex/字号；`NamespaceAdapters.tsx` 已删除。
2. 任一插件停用后，对应新页面写操作隐藏并显示只读 Banner（无只读能力的写专用页显示停用说明），后端相应写接口返回 409 `plugin_disabled`；读数据仍可访问。
3. 能力与插件详情可按 schema 编辑 `parser-router` / `passage.index` 配置并保存，空 schema 不出现编辑入口；非管理员只读。
4. 命令面板 `⌘/Ctrl+K` 可用，能搜索当前 Namespace 文档并全键盘操作，请求竞态与错误处理有测试。
5. 工作流页可新建/改版/激活流程并查看运行列表与步骤详情；停用后只读。
6. 检索问答页可按当前 Namespace 检索与问答，历史会话按 Namespace 展示，`/project/:id` 兼容落地。
7. `pnpm --filter @corekg/web test`、`pnpm lint`、`pnpm typecheck`（记录既有旧文件基线错误、新改文件 0 错）、`pnpm test`、`pnpm build` 通过，提交任务记录。

## 13. 建议实施切片（给 `writing-plans`）

1. **契约 + 插件 schema 暴露**：`plugins.ts`、`tags.ts`、`qa.ts`、`excel.ts`、`workflows.ts`、`chat.ts` 契约与后端插件响应、tag GET、QA/Excel/Pipeline/Chat 接口改动与测试。
2. **前端类型化 API + 共享组件**：新域文件、插件 store `saveConfig`、`SchemaForm`、`DisabledPluginNotice`。
3. **能力与插件配置表单**：Capabilities Drawer 接入 SchemaForm + 测试。
4. **标签与词表新页面**：`TagsPage`、`LexiconPage` + 测试。
5. **文档新页面**：`DocumentsPage`（含详情 Drawer）+ 测试。
6. **Excel 与问答对新页面**：`ExcelPage`、`QaPage` + 测试。
7. **图谱外层收敛**：i18n、token、停用只读 + 测试。
8. **处理工作流页面**：profiles 编辑器（SchemaForm）、运行记录 + 测试。
9. **检索问答与历史会话**：`SearchPage`、chat 过滤接入、`/project/:id` 重定向 + 测试。
10. **命令面板**：文档搜索、快捷键、键盘导航 + 测试。
11. **路由收尾与全量验证**：直接路由新页面、删除 `NamespaceAdapters.tsx`、旧 `/docs/*` 重定向、locale key 完整性测试、四命令验证与 ledger 更新。
