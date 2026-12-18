# CoreKG 线上服务自动化测试（AI Testing）

独立测试模块，直接面向已部署的 CoreKG 服务（默认 `http://kg.ckeyer.com`）执行 UI 与 API 自动化验证：

- **Playwright** 执行真实浏览器操作与接口场景，采集截图、精简 DOM、ARIA、Console、Network。
- **确定性检查**由代码直接判定 Runtime 缺陷：Console error、pageerror、4xx/5xx、请求失败。
- **可选多模态 AI 检查**仅在 checkpoint 的 `expected` 需要理解页面视觉/交互意图时调用，结果作为带 `confidence` 的候选缺陷。
- 本目录不接入仓库根 pnpm workspace / CI，独立安装依赖、独立配置、独立产物目录。
- 本项目是独立的**需求驱动黑盒测试项目**：功能与预期只来自需求文档（见 `AGENTS.md` 与 `docs/FEATURE_INVENTORY.md`），不依赖产品实现方式或技术方案。

## 环境要求

- Node.js >= 22.18（直接运行 `.ts` 依赖原生类型剥离）
- 当前仓库未提交浏览器二进制；运行 UI 前需准备 Playwright 1.52 对应的 chromium，并设置 `PLAYWRIGHT_BROWSERS_PATH`。

```bash
cd tests/ai-testing
npm install
# 若本机已有 Playwright 浏览器缓存，直接指向它即可：
# export PLAYWRIGHT_BROWSERS_PATH=/path/to/ms-playwright
```

## 功能梳理

开始补场景前先读 `docs/FEATURE_INVENTORY.md`：按实际路由、前端页面与模块契约盘点的完整功能矩阵，标注已覆盖 / 部分覆盖 / 未覆盖 / 暂不纳入，并给出补齐优先级。新增场景先在该清单登记功能编号与目标，完成后回填覆盖状态。

## 配置

优先级：环境变量 > YAML > 默认值。YAML 自动发现顺序：

1. `ai-testing.config.local.yml` / `ai-testing.config.local.yaml`（本地配置，已被 `.gitignore` 忽略）
2. `ai-testing.config.yml` / `ai-testing.config.yaml`

也可用 `AI_TEST_CONFIG=/path/to/file.yml` 显式指定。仓库只提交示例文件 `ai-testing.config.example.yml`，**不要提交真实 API Key 或密码**。

```bash
cp ai-testing.config.example.yml ai-testing.config.local.yml
# 编辑 ai-testing.config.local.yml 填入 bootstrap API Key
```

常用环境变量：

| 变量 | 说明 |
| --- | --- |
| `AI_TEST_TARGET_URL` | 目标站点，默认 `http://kg.ckeyer.com` |
| `AI_TEST_API_KEY` | bootstrap API Key（用于创建/清理临时 `sys_admin` 成员） |
| `AI_TEST_DOMAIN_NAME` | 登录域名，默认取目标站点 host |
| `AI_TEST_CONFIG` | 显式 YAML 配置路径 |
| `AI_TEST_RUN_ID` | 产物轮次目录，格式 `YYYYMMDD-HHMM` |
| `AI_TEST_ARTIFACTS_DIR` | 产物根目录，默认 `tests/ai-testing/artifacts` |
| `AI_TEST_LOGIN_ENABLED` / `AI_TEST_LOGIN_EMAIL` / `AI_TEST_LOGIN_PASSWORD` | 固定登录账号（可选） |
| `AI_TEST_OPENAI_BASE_URL` / `AI_TEST_OPENAI_API_KEY` / `AI_TEST_MODEL` | 可选多模态检查 provider |

当前 UI/API 场景通过 `AI_TEST_API_KEY` 自动创建临时成员并完成登录；测试结束会禁用临时成员、归档测试命名空间与图谱、强制清理临时文档。

## 运行

```bash
# 类型检查
npm run typecheck

# 单元测试（不需要浏览器和线上服务）
npm run test:unit

# 本地缺陷夹具场景（不需要线上服务，需要浏览器）
npx playwright test tests/scenarios/fixture-defects.spec.ts --config playwright.config.ts

# 线上 API 场景
AI_TEST_API_KEY=... npm run test:api

# 线上 UI 场景（含登录、管理后台、命名空间/文档、知识图谱）
AI_TEST_API_KEY=... npm run test:ui -- tests/scenarios/ui-corekg.spec.ts

# 全部场景
AI_TEST_API_KEY=... npm run test:live
```

## 场景与覆盖

- `tests/scenarios/api-admin.spec.ts`：健康检查、公开登录配置、未认证 401、临时成员生命周期、API Key、管理后台只读/模型接口、MCP 工具调用。
- `tests/scenarios/api-permissions.spec.ts`：匿名访问多受保护端点 401；命名空间 ACL 授权/只读/写拒绝/撤销；文档 ACL bans 后成员读取 403、检索不命中且管理员不受影响。
- `tests/scenarios/api-knowledge.spec.ts`：命名空间/来源/标签/QA/词典 CRUD；文档上传、解析索引、分块、标签读写、多版本、superseded 切换拒绝、软删除与强制清理；目录节点创建/挂载/改名/环检测/递归删除；上传附件生命周期；检索/上下文/对话补全/SSE/会话（含 Namespace 过滤）/项目/反馈/收藏/证据详情与边界校验；Excel/CSV 表格行与 Namespace 表列表。
- `tests/scenarios/api-graph.spec.ts`：Namespace 归属的知识图谱本体、节点、关系、查询、邻居与归档；节点/关系/标签/边类型更新与删除约束、方向参数及未知资源校验。
- `tests/scenarios/api-namespace-refactor.spec.ts`：插件清单 `config_schema` 形状、配置保存与启停独立、非法配置拒绝、插件停用写接口 409 与读接口可用。
- `tests/scenarios/ui-corekg.spec.ts`：`/login` 密码登录与 Namespace 优先落地页；`/admin` 概览、登录配置、JWT、集成、模型管理；`/namespaces`、命名空间优先单侧栏概览/文档；Namespace 图谱列表与详情。每个页面 checkpoint 均包含确定性检查与截图证据。
- `tests/scenarios/ui-knowledge.spec.ts`：旧 `/global`/`/search`/`/docs` 重定向、Namespace 检索问答页与历史会话、文档详情抽屉；命名空间设置、个人资料、API Key、组织管理、通讯录页面加载。每个页面 checkpoint 均包含确定性检查与截图证据。
- `tests/scenarios/ui-namespace-refactor.spec.ts`：能力与插件中心分组、插件配置 Schema 表单保存、插件停用后侧栏入口隐藏与只读 Banner、非管理员只读/无权限；标签/词表/文档/Excel/问答对新页面、命令面板 `Ctrl+K` 文档搜索、旧设置/图谱/文档/项目深链重定向。每个页面 checkpoint 均包含确定性检查与截图证据。
- `tests/scenarios/fixture-defects.spec.ts`：本地缺陷夹具，用于验证确定性检查/截图/AI 检查链路。

## 产物与报告

每次运行输出到 `artifacts/<runId>/`（已被忽略）：

- `reports/defects.json`：聚合后的缺陷列表（含指纹、分类、严重级、证据路径）。
- `reports/html/`：Playwright HTML 报告。
- `screenshots/`、`traces/`、`logs/`：checkpoint 截图、失败 trace/video、原始 Console/Network 日志。

```bash
npm run report          # 重新聚合最新一轮缺陷
npm run false-positive -- <BUG-001|fingerprint> "原因说明"
```

## 说明与边界

- 测试直接访问线上服务，不启动 compose 或任何并行测试基础设施；重复运行使用唯一临时名称并在 `finally` 中清理。
- 线上 API 当前 `POST /v3/documents/:id/versions/1/current` 对 superseded 旧版本返回 `409 document_conflict`（message `version_not_indexed`），测试按实际契约断言该拒绝行为。
- 已知线上缺陷（测试按当前行为验证并保留说明）：`POST /v3/nodes` 响应 `parent_id` 恒为 null；文档详情 `document.current_version_id` 当前恒为 null；删除带属性图谱标签返回 500；个人资料页触发 `forest.ListPackage` 不支持的 Console 错误；`GET /v3/processing-profiles` 与 `GET /v3/pipeline-runs` 当前 404（工作流页显示错误态）；插件清单只返回 14 个内置插件，缺 `semantic.graph`（能力中心与侧栏因此缺少语义图谱插件入口）。详细记录见 `docs/FEATURE_INVENTORY.md` §4。
- 未配置 AI provider 时 AI checkpoint 自动跳过，不影响确定性检查。
