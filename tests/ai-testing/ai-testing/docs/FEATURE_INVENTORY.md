# CoreKG 完整功能梳理与自动化覆盖矩阵

> 基线日期：2026-12-17
> 目标：先完整盘点产品功能边界，再按功能清单设计/补齐自动化测试。

## 1. 需求依据与抽取方法

- **需求来源（唯一依据）**：
  - 产品目标与范围：`docs/V3_企业知识基础设施V2PRD.md`
  - 产品与交互需求：`docs/design/V3_0_产品与交互方案.md`、`docs/contributing/frontend-interaction-spec.md`
  - 功能规格与验收约束：`docs/design/V3_1.*` ～ `docs/design/V3_5.*`
  - 业务流程与接入需求：`docs/V2/V2_核心业务流程.md`、`docs/V2/V2_MCP服务接入.md`
  - 基线取舍：`docs/decisions/2026-12-04-v3-baseline.md`
  - Namespace 优先外壳与插件中心：`docs/superpowers/specs/2026-12-17-v3-namespace-shell-design.md`
  - Namespace P1 页面重写与契约补齐：`docs/superpowers/specs/2026-12-17-v3-p1-debt-design.md`
- **抽取方法**：只从需求文档抽取功能能力、用户可见行为、外部入口、权限约束与验收标准；不阅读产品源码、数据库结构、内部接口或技术方案来推导功能与预期。
- **现有场景**：`tests/scenarios/api-*.spec.ts`、`ui-corekg.spec.ts`、`ui-knowledge.spec.ts`、`ui-namespace-refactor.spec.ts`
- **执行目标环境**：`http://kg.ckeyer.com`（仅作为黑盒执行目标，不作为需求来源或预期依据）

覆盖标记：

- ✅ **已覆盖**：有自动化场景且已在线验证通过
- 🟡 **部分覆盖**：只覆盖了读写主路径、展示或正向用例，边界/权限/交互未覆盖
- ⬜ **未覆盖**：尚未设计自动化场景
- ⛔ **当前不纳入/待确认**：非需求范围、内部实现细节或部署差异待确认
- 🤖 **需要可选 AI 检查**：除确定性断言外，视觉/交互主观判断依赖多模态模型

## 2. 功能全景

### 2.1 平台、健康检查与接入层

| 编号 | 功能域 | 功能 / 外部验收入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| P-01 | 健康检查 | `GET /healthz`，返回 `service/streaming` | ✅ | 已断言 `service=corekg`、`streaming=true` |
| P-02 | 页面入口 | `/`、`/login`、SPA 路由回退、旧入口重定向 | 🟡 | 已测 `/login`、`/namespaces`、命名空间路由、`/admin/*` 与旧 `/`、`/global`、`/settings/{tag-group|tag|synonym|industry-term}`、`/graph*`、`/docs*`、`/search`、`/QA`、`/project/:id` 重定向；无当前命名空间回退、静态资源回退未系统覆盖 |
| P-03 | MCP 接入 | `POST /v3/mcp`、`POST /v3/keapi/mcp`：initialize、tools/list、tools/call | 🟡 | 已测 tools/list 与 `list_forest` 调用；其余图谱/知识工具、协议错误处理未覆盖 |
| P-04 | 旧接口适配 | `POST /v3/keapi.${method}`、`/v3/keapi/mcp`、旧 ID 映射兼容 | ⬜ | 旧接口兼容、幂等、错误封装未覆盖 |
| P-05 | 内部服务接口 | 服务间内部调用（不属于外部需求范围） | ⛔ | 内部实现细节，不属于外部需求验收范围；本模块不做内部接口或白盒测试 |
| P-06 | 观测与指标 | 健康检查、日志、调用日志、审计 | 🟡 | 健康检查已测；`/metrics`、API 调用日志、审计查询无公开路由验证 |

### 2.2 身份、租户与权限

| 编号 | 功能域 | 功能 / 外部验收入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| A-01 | 密码登录 | `GET /v3/auth/settings`、`POST /v3/auth/login/password`、`GET /v3/auth/me`、`GET /v3/auth/uins`、`POST /v3/auth/choose-uin` | 🟡 | API 与 UI 登录均覆盖；错误密码、禁用/不存在账号、域名隔离、多组织选择失败、退出登录、切换身份未覆盖 |
| A-02 | 注册与验证码 | `POST /v3/auth/register`、`register/oauth`、`login/email-code`、`login/phone-code` | ⬜ | 依赖 SMTP/SMS 验证码，需测试环境可观测验证码或 mock；当前线上未覆盖 |
| A-03 | 第三方 OAuth | `oauth/:provider/url`、`login/oauth/:provider`、`register/oauth`、`/callback` | ⬜ | 微信/GitHub 等外部回调，需外部账号或 mock |
| A-04 | 密码安全 | `password/change`、`password/change-by-refresh-token`、`password/reset/request`、`password/reset/confirm` | ⬜ | 修改密码、重置链路、旧 refresh token 失效未覆盖 |
| A-05 | CLI 登录授权 | `/v3/auth/cli/start|poll|approve|deny`、前端 `/cli/authorize` | ⬜ | 设备码/轮询授权闭环未覆盖 |
| A-06 | 初始化 | `GET/POST /v3/bootstrap`、前端 `/bootstrap` | ⬜ | 已初始化状态只读；重复初始化/缺参校验未覆盖 |
| A-07 | 组织 | `PATCH /v3/organization`、前端组织管理 | 🟡 | `/settings/organization` 页面加载已覆盖；组织改名 API、权限限制与保存交互未覆盖 |
| A-08 | 成员管理 | `GET/POST /v3/members`、`GET/PATCH /v3/members/:id`、`disable`、`password` | ✅ | 已覆盖创建、改资料、改密、登录、列表/详情、禁用后登录失效、清理 |
| A-09 | 部门 | `GET/POST /v3/departments`、`GET /v3/departments/tree`、`PATCH/DELETE /v3/departments/:id` | ⬜ | `/settings/personnel` 页面加载已覆盖；部门树、成员归属、删改约束 API 未覆盖 |
| A-10 | 命名空间 | `GET/POST /v3/namespaces`、`GET/PATCH/DELETE /v3/namespaces/:id`、前端 `/namespaces`、Namespace 优先外壳 | ✅ | 已覆盖列表、创建、详情、改名/描述、归档、UI 列表/命名空间优先概览/文档页与侧栏分组入口；切换器、归档后清空当前命名空间未覆盖 |
| A-11 | 命名空间 ACL | `GET/PUT /v3/namespaces/:id/acl` | ✅ | 已覆盖 GET/PUT ACL、受限成员未授权不可见、授权 viewer 后可读但写拒绝、撤销后不可读 |
| A-12 | 文档 ACL | `GET/PUT /v3/documents/:id/acl` | ✅ | 已覆盖 GET/PUT ACL、bans 后受限成员详情 403/检索不命中、管理员不受影响与清理解禁 |
| A-13 | API Key | `GET/POST /v3/api-keys`、`DELETE /v3/api-keys/:id` | ✅ | 已覆盖创建、列表、禁用后立即 401 |
| A-14 | 登录配置管理 | `/v3/admin/login-settings` CRUD、`GET /v3/auth/settings`、前端 `/admin/login-settings` | 🟡 | 公开配置、后台读取与 UI 渲染覆盖；后台新增/编辑/删除和字段校验未覆盖 |
| A-15 | JWT 配置 | `GET/POST/PATCH /v3/admin/jwt-settings`、`POST .../:issuer/rotate`、前端 `/admin/jwt-settings` | 🟡 | 后台读取与 UI 渲染覆盖；签发/更新/轮换后旧 token 失效未覆盖 |
| A-16 | 集成配置 | `GET /v3/admin/integrations`、`PUT /v3/admin/integrations/:kind`、前端 `/admin/integrations` | 🟡 | 读取与 UI 渲染覆盖；SMTP/短信配置写入需外部依赖或可回滚测试 |
| A-17 | 权限矩阵/越权 | 跨命名空间读写、匿名访问、成员/管理员边界、检索权限下推 | 🟡 | 已覆盖匿名访问多受保护端点 401、命名空间/文档 ACL 读写拒绝与检索过滤；跨命名空间、计数/联想词权限过滤仍未覆盖 |

### 2.3 模型网关

| 编号 | 功能域 | 功能 / 外部验收入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| M-01 | 供应商 | `GET/POST /v3/models/providers`、`PATCH/DELETE /v3/models/providers/:id`、`POST /v3/models/providers/test`、前端 `/admin/models` | 🟡 | 已覆盖列表、临时创建/删除、UI 渲染；更新、连接测试、无效配置校验未覆盖 |
| M-02 | 模型档案 | `GET/POST /v3/models/profiles`、`PATCH/DELETE /v3/models/profiles/:id`、`POST .../:id/test`、前端 `/admin/models` | 🟡 | 已覆盖列表、QA 档案连通性测试、UI 展示；增改删、主用切换、场景维度校验未覆盖 |
| M-03 | 配额 | `GET/PUT /v3/models/quotas`、前端配额表单 | 🟡 | 仅 GET 覆盖；PUT 设置/更新与超限行为未覆盖 |
| M-04 | 用量 | `GET /v3/models/usage`、前端本月用量 | ✅ | 已覆盖读取列表 |
| M-05 | 向量/重排接口 | `POST /v3/embeddings`、`POST /v3/rerank` | ⬜ | 模型接口兼容层未覆盖（受 provider 能力限制，需可观测 provider） |

### 2.4 数据源、处理与文档

| 编号 | 功能域 | 功能 / 外部验收入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| S-01 | 来源管理 | `/v3/sources` CRUD、`GET /v3/sources/:id`、`POST /v3/sources/:id/sync` | 🟡 | 已覆盖手动来源 CRUD；同步触发、游标/去重/删除传播、不同来源类型未覆盖 |
| S-02 | 数据库连接 | `/v3/namespaces/:ns/database/connections` CRUD、`test`、`query`、`tables`、`tables/:table/rows`、前端 `/namespaces/:id/database` | ⬜ | 数据库连接全链路与 UI 均未覆盖；需可用测试数据库和可回滚 schema |
| S-03 | 旧数据库浏览 | `POST /v3/sources/db/test`、`GET /v3/sources/:id/db/tables`、`.../rows` | ⬜ | 与 S-02 的兼容层未覆盖 |
| S-04 | 上传入口 | `POST /v3/uploads`、`GET /v3/uploads/:id/content`、`DELETE /v3/uploads/:id` | ✅ | 已覆盖附件上传、公开读取内容、删除后 404 与清理；分片上传会话未涉及 |
| S-05 | 文档生命周期 | `GET/POST /v3/documents`、`GET /v3/documents/:id`、`GET/PUT /v3/documents/:id/tags`、`DELETE /v3/documents/:id`、`POST .../purge`、`GET /v3/documents/tree`、前端 `/namespaces/:id/docs` | ✅ | 已覆盖上传解析索引、查询、列表、分块、标签读写、树、删除、强制清理，以及新文档页列表/标题搜索入口/版本详情抽屉；已知缺陷：文档详情 `document.current_version_id` 当前恒为 null |
| S-06 | 文档目录/节点 | `POST /v3/nodes`、`GET/PATCH/DELETE /v3/nodes/:id`、文档树 | ✅ | 已覆盖目录/子目录创建、文档挂载、tree 查询、改名、移动、重名/环检测 409、递归删除；已知缺陷：`POST /v3/nodes` 响应 `parent_id` 恒为 null，测试通过 GET 详情校验 |
| S-07 | 文档版本 | `GET/POST /v3/documents/:id/versions`、`POST .../:versionId/current`、`GET .../preview-url` | 🟡 | 已覆盖 v2 上传、索引、superseded 旧版本拒绝切回、预览 URL；显式版本列表、成功切换路径未覆盖 |
| S-08 | 文档解析与索引 | 上传→解析→索引→passages；失败/重试状态 | 🟡 | 主成功路径已覆盖；解析失败、索引失败、重试、异步完成事件/状态一致未覆盖 |
| S-09 | 标签体系 | `/v3/tag-groups`、`/v3/tags` CRUD、`GET /v3/tags/tree`、`GET/PUT /v3/documents/:id/tags`、前端 `/namespaces/:id/tags?tab=groups|tags` | 🟡 | 已覆盖分组/标签创建、更新、列表/树、文档标签读取与绑定、Namespace 新页面 Tab/URL 与插件停用只读/非管理员无权限；删除、跨命名空间隔离、解绑、表单写入未覆盖 |
| S-10 | QA 对 | `GET/POST /v3/qa-pairs`、`PATCH/DELETE /v3/qa-pairs/:id`、`bulk`、`enabled`、`import`、前端 `/namespaces/:id/qa` | 🟡 | 已覆盖单条/批量/启停/删除、Namespace 新页面列表/来源/开关/导入入口与插件停用写门控；契约 400 校验、CSV/文件导入与页面表单交互未覆盖 |
| S-11 | 词典（同义词/行业术语） | `/v3/lexicon/synonyms`、`/v3/lexicon/terms` CRUD、`GET` 列表、前端 `/namespaces/:id/lexicon?tab=synonyms|terms` | 🟡 | 已覆盖同义词创建/更新/删除、术语创建/列表/删除、Namespace 新页面 Tab/URL 与列表、插件停用写门控 409；分页/搜索、术语更新、表单交互未覆盖 |
| S-12 | Excel/CSV | 上传解析为 sheet、`GET /v3/excel/sheets?document_id=|namespace_id=`、`GET /v3/excel/sheets/:id/rows`、`POST /v3/excel/ask`、前端 `/namespaces/:id/excel` | 🟡 | 已覆盖 CSV 上传、sheets（含 `document_title` 与 Namespace 过滤/缺参 400）、行数据、Namespace 新页面列表/行表格/问答入口、`document.excel` 停用写门控 409；多 sheet/Excel 格式、单元格类型、`/v3/excel/ask` 成功回答、前端数据库页面未覆盖 |
| S-13 | 处理配置与流水线 | `/v3/processing-profiles` CRUD/activate、`GET /v3/pipeline-runs`、`GET /v3/pipeline-runs/:id`、前端 `/namespaces/:id/workflows` | ⬜ | 已登记需求与前端页面/运行记录场景；已知线上缺陷：`GET /v3/processing-profiles` 与 `GET /v3/pipeline-runs` 当前返回 404 `route not found`，工作流页显示错误态+重试；profile 生命周期、运行记录、步骤状态与 409 门控待接口恢复后覆盖 |
| S-14 | 证据与溯源 | `GET /v3/evidences/:public_id`、检索 evidence 引用 | 🟡 | 检索响应证据字段已做基本断言；公开证据详情、失效、权限过滤未覆盖 |

### 2.5 检索、上下文与对话

| 编号 | 功能域 | 功能 / 外部验收入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| Q-01 | 知识检索 | `POST /v3/retrieval/query`、evidence、权限过滤 | 🟡 | 已覆盖查询命中/evidence、空命名空间返回空 items、非法参数 400、文档 ACL 过滤；过滤条件、分页/重排、降级未覆盖 |
| Q-02 | 上下文组装 | `POST /v3/context/resolve` | 🟡 | 已覆盖返回 items/trace_id、缺参 400；token 预算、引用裁剪、空结果、权限过滤未覆盖 |
| Q-03 | 对话补全 | `POST /v3/chat/completions`（非流式 + SSE） | 🟡 | 已覆盖补齐、SSE `[DONE]`、空 messages/缺用户消息 400；五种问答模式、工具调用、超时/降级未覆盖 |
| Q-04 | 会话 | `/v3/chat/sessions` CRUD、messages 列表/发送、`move`、`GET /v3/chat/sessions?namespace_id=` | ✅ | 已覆盖创建、列表、详情、改名、消息列表、发送、删除、move 到项目/取消归属、不存在会话 404、按 Namespace 过滤会话列表；分页 cursor 未覆盖 |
| Q-05 | 项目 | `/v3/chat/projects` CRUD | ✅ | 已覆盖创建、列表、改名、详情、删除，以及会话 move 到项目/取消归属与 project_id 过滤联动 |
| Q-06 | 反馈与收藏 | `POST /v3/chat/messages/:id/feedback`、`favorite` 增删、`GET /v3/chat/favorites` | ✅ | 已覆盖反馈 like/dislike 更新、收藏/取消收藏、收藏列表与不存在消息 404 |
| Q-07 | 检索/对话前端 | Namespace `/search?tab=search|ask`、历史会话、文档页/详情抽屉、旧 `/global`、`/search`、`/docs`、`/QA`、`/project/:id` 重定向 | 🟡 | 已覆盖旧 `/global` 与 `/search` 重定向到当前 Namespace 并保留检索词、检索结果文档链接、问答 Tab 历史会话消息、新文档页与 `?doc=` 详情抽屉、`/project/:id` 解析到所属 Namespace 问答页；提问发送/重命名/删除/项目过滤/降级错误态未覆盖 |

### 2.6 知识图谱（语义域）

| 编号 | 功能域 | 功能 / 外部验收入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| G-01 | 图谱容器 | `/v3/graphs`（创建必填 `namespace_id`、列表支持 `namespace_id` 过滤）CRUD、`PATCH`、归档、模板构建、图谱标签 CRUD、`/graphs/:id/edges` | 🟡 | 已覆盖 Namespace 归属创建、列表过滤、详情/改描述/归档、标签/边类型新增修改删除、在用人类型/边删除 409、模板更新；已知缺陷：删除带属性标签线上返回 500 |
| G-02 | 图谱节点/关系 | `/graphs/:id/nodes` CRUD/详情/邻居、`/graphs/:id/relations` 创建/列表/更新 | 🟡 | 已覆盖节点创建/列表/详情/邻居/改名属性更新、关系创建/列表/属性更新、未知节点 404/未知 tag 与非法关系 400；节点/关系删除与重复关系未覆盖 |
| G-03 | 图查询 | `POST /v3/graphs/:id/query`、`GET .../relations`、邻居查询 | 🟡 | 已覆盖 out/in/both 方向、非法 direction 400、depth 超限 400、未知节点 404；多跳、过滤、分页、权限过滤未覆盖 |
| G-04 | 全局实体/关系 | `/v3/entities`、`/v3/relations`、`/v3/entities/:id/split` | ⬜ | 全局实体/关系接口与拆分未覆盖 |
| G-05 | 事实与事件 | `/v3/facts`、`/v3/facts/conflicts`、`/v3/events` | ⬜ | 事实写入、冲突检测、事件时间线未覆盖 |
| G-06 | 抽取 | `POST /v3/recognitions`、`/v3/graphs/:id/extractions`、`GET /v3/extractions/:id`、`candidates` | ⬜ | 识别/抽取任务、候选查询、异步状态未覆盖 |
| G-07 | 消歧 | `GET /v3/resolutions/candidates`、`POST /v3/resolutions/:id/merge|reject` | ⬜ | 候选合并/拒绝流程未覆盖 |
| G-08 | 发布与审核 | `POST /v3/graphs/:id/publish`、`GET .../publish-records`、`GET .../reviews`、`POST /v3/reviews/:id/approve|reject`、`POST /v3/graphs/:id/deprecate` | ⬜ | 审核队列、发布记录、弃用流程未覆盖 |
| G-09 | 图谱前端 | `/namespaces/:id/graph` 列表与 `detail?id=`、`/graph/edit`、`/graph/search-relationship`、旧 `/graph*` 重定向、导入/识别/审核面板 | 🟡 | 已覆盖 Namespace 图谱列表与详情页加载、旧 `/graph` 重定向并保留子路径；已知缺陷：线上插件清单缺 `semantic.graph`，侧栏无语义图谱入口；编辑、关系查询页、停用只读、快速导入、识别标签、审核交互未覆盖 |

### 2.7 空间插件与能力

| 编号 | 功能域 | 功能 / 外部验收入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| PL-01 | 插件清单与能力中心 | `GET /v3/namespaces/:id/plugins`（含 `config_schema`）、前端 `/namespaces/:id/capabilities` | 🟡 | 已覆盖插件清单 `config_schema` 形状、能力中心来源接入/处理流程/知识能力分组与 15 插件需求；已知缺陷：当前线上仅返回并展示 14 个插件，缺 `semantic.graph`；非管理员只读视图已覆盖 |
| PL-02 | 插件启停/配置 | `PUT /v3/namespaces/:id/plugins/:key`（`enabled`/`config` 独立）、写接口 `409 plugin_disabled`、读接口保留 | 🟡 | 已覆盖配置保存不改变启停、启停不覆盖配置、非法配置 400 且不落库；停用 tags/lexicon/qa/excel 写接口 409 且读接口可用；事件、失败行内重试与其他写入口未覆盖 |
| PL-03 | 空间工作流 | `GET /v3/processing-profiles`、`GET /v3/pipeline-runs`、前端 `/namespaces/:id/workflows?tab=profiles|runs` | ⬜ | 已知线上缺陷：`processing-profiles` 与 `pipeline-runs` 路由当前 404 `route not found`，页面显示错误与重试；流程编辑/激活/运行列表/详情/停用只读待接口恢复后覆盖 |
| PL-04 | 插件配置 Schema 表单 | 能力中心插件详情「编辑配置」按 `config_schema` 渲染表单并保存 | 🟡 | 已覆盖 `parser-router` `chain` 选择与保存、`passage.index` schema 字段与编辑表单出现；其他字段类型、必填/minItems 校验、后端 400 Alert 保留输入、非管理员无编辑入口未覆盖 |
| PL-05 | 插件驱动导航与停用只读 | 侧栏分组/入口按插件与权限显示，停用后入口隐藏、写操作隐藏、已有数据只读 | 🟡 | 已覆盖管理员停用 `document.tags` 后侧栏入口消失、直接访问显示停用只读 Banner 与隐藏写操作、重新启用后入口恢复；其他插件页面停用只读、切换 Namespace 回退与持久化、失败回退未覆盖 |
| PL-06 | 命令面板 | 顶栏搜索入口与 `⌘/Ctrl+K`，搜索当前命名空间文档并键盘跳转 | 🟡 | 已覆盖 `Ctrl+K` 打开、输入文档标题防抖搜索、回车跳转文档详情抽屉；页面/命名空间过滤、上下键导航、错误重试与空态未覆盖 |
| PL-07 | 旧路由重定向 | 旧设置/标签/词表/图谱/文档/检索/项目深链落到当前 Namespace 或有明确落地页 | 🟡 | 已覆盖 `/settings/tag-group`、`/settings/industry-term`、`/graph`、`/docs/detail/*`、`/project/:id` 重定向及 URL 保留；`/settings/tag`、`/settings/synonym`、`/search` 旧 JSON、`/QA`、无当前 Namespace 回退与循环检查未系统覆盖 |

### 2.8 前端页面与交互

| 编号 | 页面/功能 | 入口 | 覆盖 | 说明与缺口 |
| --- | --- | --- | --- | --- |
| U-01 | 登录页 | `/login` | ✅🤖 | 已覆盖品牌/表单展示、临时成员登录、token 落盘、跳转离开登录页；错误提示、忘记密码、注册/第三方登录未覆盖 |
| U-02 | 管理后台 | `/admin`、`/admin/login-settings`、`jwt-settings`、`integrations`、`models` | 🟡🤖 | 各页面加载/关键元素/checkpoint 截图覆盖；表单写入、校验错误、弹窗确认未覆盖 |
| U-03 | 初始化向导 | `/bootstrap` | ⬜ | 已初始化环境下的只读/重复初始化流程未覆盖 |
| U-04 | 命名空间列表/概览/文档 | `/namespaces`、`/namespaces/:id/overview|docs` | ✅🤖 | 已覆盖页面加载、测试数据展示、Namespace 优先单侧栏分组导航、新文档页与详情抽屉；创建/编辑/归档 UI 操作未覆盖 |
| U-05 | 命名空间来源/设置/数据库/能力/工作流 | `/namespaces/:id/sources|settings|database|capabilities|workflows` | 🟡 | 已覆盖 `/namespaces/:id/settings` 页面加载与表单元素、能力与插件中心分组/开关/配置表单/非管理员只读、工作流页面旧部署错误态；来源/数据库页面与保存/归档交互未覆盖 |
| U-06 | 知识图谱页面 | `/namespaces/:id/graph`、`detail`、`edit`、`search-relationship` | 🟡🤖 | Namespace 列表/详情覆盖；侧栏入口缺失（见 PL-01 已知缺陷）；编辑、导入、识别、审核、关系查询未覆盖 |
| U-07 | 命名空间检索问答/文档 | `/namespaces/:id/search?tab=search|ask`、历史会话、`/namespaces/:id/docs?doc=`、旧入口重定向 | 🟡 | 已覆盖旧 `/global`/`/search`/`/docs` 重定向、检索结果与文档链接、问答 Tab 历史会话、文档详情抽屉、`/project/:id` 解析；提问发送/流式/降级/项目过滤/重命名删除等交互未覆盖 |
| U-11 | P1 重写页面 | `/namespaces/:id/{tags,lexicon,excel,qa}` 新页面与 Tab URL | 🟡 | 已覆盖四个页面的标题、Tab URL、列表数据、主操作入口、Excel 行表格与问答禁用态、插件停用只读/非管理员无权限；新建/编辑/删除/导入/提问表单交互未覆盖 |
| U-12 | 外壳响应式/i18n/可访问性 | 1440/1024/768 适配、语言切换、侧栏折叠/抽屉、键盘焦点与 aria 名称 | ⬜ | 当前只在 1440 桌面中文环境验证结构与 aria 名称；多语言 key 完整性、窄屏溢出与键盘焦点循环未覆盖 |
| U-08 | 设置/组织/成员/密钥 | `/settings/profile/(my-info|api-key|usage|purchase)`、`/settings/organization|personnel|tag-group|tag|synonym|industry-term`、`/admin/models`、`/admin/members` 若部署 | 🟡 | 已覆盖 `/settings/profile/my-info`、`api-key`、`/settings/organization`、`/settings/personnel` 页面加载；其余设置页与表单写入未覆盖；已知缺陷：`my-info` 触发 `forest.ListPackage` 不支持的 Console 错误 |
| U-09 | 项目/历史/反馈/收藏 | `/project/:id/*`、会话 UI、收藏/反馈 UI | ⬜ | 功能开关 `projects/history/feedback/favorites` 为开；UI 与 API 联动未覆盖 |
| U-10 | 暂未纳入需求范围的功能 | `studios`、`announcement`、`orders`、`purchase`、`license`、`cad`、`fileQa`、`chunkEdit`、`parseRetry`、`wordCloud`、`mindMap`、`analysis`、`globalPilot`、`createCompany`、`invite`、`polish`、`likes`、`collections`、`accountBindings` | ⛔ | 当前需求范围未纳入验收；不作为当前验收目标，后续由需求方确认后再补场景 |

## 3. 覆盖缺口与建议补齐顺序

### P0：核心知识主链路（本轮已完成 1–4 项主路径覆盖，剩余缺口见各表说明）

1. **检索/对话/会话权限与边界**：无结果、跨命名空间越权、ACL 过滤、SSE 错误/超时；补齐 Q-01~Q-05。
2. **文档与目录**：目录节点 CRUD/环检测、文档 ACL、上传失败/解析失败/版本列表；补齐 S-06~S-08、A-12。
3. **命名空间 ACL 与权限负向用例**：PUT ACL、受限成员读/写/检索拒绝、匿名访问全部受保护接口；补齐 A-11、A-17。
4. **知识图谱写入边界**：节点/关系更新删除、标签删除、冲突/不存在校验、审核发布/弃用入口可用性确认；补齐 G-01~G-08 中线上已开放部分。

### P1：管理配置与后台写入

5. **管理后台 CRUD 与校验**：登录配置增改删、JWT 更新/轮换、集成写入、模型供应商/档案/配额增改删与连通性测试；补齐 A-14~A-16、M-01~M-03（涉及外部依赖需可回滚）。
6. **成员/部门/组织管理**：部门树、成员角色/密码、组织重命名；补齐 A-07~A-09。
7. **数据源同步与数据库连接**：需准备可回滚测试库；补齐 S-01~S-03。
8. **前端核心主链路**：Namespace 检索问答/历史会话/文档详情、设置/成员/密钥页面与 P1 页面表单交互；补齐 U-05~U-11。
9. **旧路由与外壳细节**：无当前 Namespace 重定向、切换 Namespace 回退、响应式/i18n/可访问性；补齐 PL-05~PL-07、U-12。

### P2：插件、扩展与专用能力

10. **插件中心与门控**：补插件停用后其余能力页只读、失败回退重试、`semantic.graph` 插件上线后的清单/入口/门控；补齐 PL-01~PL-04。
11. **处理工作流**：待 `processing-profiles` / `pipeline-runs` 线上路由恢复后补 profile 编辑/激活/运行记录/409 门控；补齐 S-13、PL-03。
12. **抽取/消歧/审核/事实事件**：待相关能力线上可用且可清理时补齐 G-04~G-08。
13. **旧接口适配与 MCP 全工具**：补齐 P-04、P-03 其余工具。

## 4. 已知线上缺陷与当前行为

> 下列为线上实际行为与需求预期的差异，测试中已按当前行为兼容并注明，不作为需求本身；接口/页面修复后可去掉兼容断言并补正向验收。

1. **文档当前版本字段为空**：`GET /v3/documents/:id` 的 `document.current_version_id` 当前恒为 `null`（此前为当前版本 ID），导致无法通过该字段断言版本切换；版本列表与 `superseded` 状态仍按现有断言验证。
2. **处理工作流接口缺失**：`GET /v3/processing-profiles?namespace_id=` 与 `GET /v3/pipeline-runs?namespace_id=` 返回 `404 {"code":"not_found","message":"route not found"}`；`/namespaces/:id/workflows` 两 Tab 显示加载失败与重试按钮。需求中的 profile 版本编辑/激活、运行列表/详情与停用只读暂无法验证。
3. **插件清单缺少 semantic.graph**：需求要求 15 个内置插件（来源 6 + 处理 4 + 知识能力 5），当前 `GET /v3/namespaces/:id/plugins` 返回 14 个，缺 `semantic.graph`；能力与插件中心知识能力显示 4 个插件，侧栏不渲染语义图谱入口。Namespace 图谱页面与 `/v3/graphs` API 仍可直接使用。
4. **既有缺陷保留**：`POST /v3/nodes` 响应 `parent_id` 恒为 `null`（通过 GET 详情校验）；删除带属性图谱标签返回 500；个人资料页触发 `forest.ListPackage` 不支持的 Console 错误。

## 5. 测试边界与约定

- **线上可回滚**：所有写入测试使用唯一临时名称/临时成员/临时资源，并在 `finally`/`afterAll` 清理；不修改种子 provider/profile 配置，不发送真实邮件/短信。
- **只读验证**：管理后台读取和 UI 页面加载不改变线上配置；写操作测试单独设计并通过创建→验证→删除闭环，避免残留配置影响线上。
- **内部实现**：内部服务接口、数据库结构、私有存储键、源码模块等不属于外部需求验收范围；本模块只通过公开 UI/API/CLI/MCP 验证。
- **需求范围**：需求文档未明确纳入当前验收的页面/能力不作为当前验收目标；部署差异或线上实际可用性需向需求方确认，不能通过阅读产品代码推断。
- **需求驱动**：功能预期与断言只来自需求文档；实现重构不应改变测试预期，需求变更需先更新清单与场景。
- **AI 检查**：`🤖` 页面在配置多模态 provider 后可增加视觉/交互检查；未配置时仍以确定性断言 + 页面结构/文案断言为准。
- **维护规则**：新增任何场景前先在本清单确认功能编号与目标；实现后在对应表格更新覆盖标记和缺口说明。
