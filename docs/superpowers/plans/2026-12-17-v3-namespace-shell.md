# Namespace 优先 V3 外壳实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **2026-12-25 取代注**：Workflows 入口已常驻，不再由 `processing.workflow` 插件启停驱动（该 manifest 与处理链门控已删除，pipeline 为唯一入库链路）。本计划涉及 workflows 插件门控的描述为历史快照，不代表现行行为；其余能力插件驱动导航的规则不变。现行设计：`docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`。

**Goal:** 把 CoreKG V3 前端外壳收口为“Namespace 优先的单侧栏工作台”，导航与页面入口由当前 Namespace 的已启用插件驱动，旧全局标签/词表/图谱/文档入口下线并重定向。

**Architecture:** `AppLayout` 挂载新的 `V3Shell`（侧栏 + 顶栏 + 内容区）；插件状态放进 `v3/namespace/plugins.ts` 的 zustand store，由侧栏、能力与插件页、插件能力页共享，启停后即时联动。Namespace 路由适配层承载旧标签/词表页面与图谱/检索页面；旧的全局路径通过 `LegacyRedirects` 落到当前 Namespace 路由。

**Tech Stack:** TypeScript strict、React 18、react-router-dom 7、antd 5、zustand、react-i18next、Vitest + jsdom。

**Spec:** `docs/superpowers/specs/2026-12-17-v3-namespace-shell-design.md`

## Global Constraints

- 只使用 `frontend/web/src/v3/design/tokens.ts` 与语义 CSS 变量；不新增硬编码 hex 或字号。
- 新外壳、Namespace 页面、能力与插件中心、重定向提示的可见文案全部走 `react-i18next`，key 放在 `pages.json` 的 `v3.namespace.*`，至少完整维护 zh-CN 与 en-US，并同步 zh-TW / fr-FR 文件结构。
- 四态齐全：加载 / 空 / 错误（含重试）/ 无权限；一个视图最多一个主按钮；图标按钮必须有 `aria-label` 与 Tooltip；控件桌面 ≥32px、窄屏 ≥44px。
- 1440 / 1024 / 768 三档：≥1200 固定 240px 侧栏；769–1199 折叠 64px 图标栏可展开覆盖层；≤768 抽屉侧栏；无页面级横向溢出。
- 禁止 `any` 与忽略类型错误；不改 `V2/`、不改历史迁移、不改后端插件契约与门控语义。
- 沿用 `GET /v3/namespaces/:id/plugins` 与 `PUT /v3/namespaces/:id/plugins/:key { enabled }`；前端不猜插件配置 schema、不让管理员手写 JSON 配置。
- 停用插件：侧栏入口隐藏；已有数据不删除；支持只读的页面（`source.database`）保留只读浏览与只读查询，其余未支持只读的旧页面先显示停用说明页，不展示写操作。
- 不做第三方插件市场、沙箱、进程隔离、暗色模式；不重写旧大页面内部交互；`/project/:id` 仅保留兼容路由，不进入导航。
- 工作区中已有的未提交 `eslint.config.js` 与 `tests/ai-testing/` 不是本计划产物：不要暂存、修改或还原它们。提交时只 `git add` 本任务列出的文件。
- 单个测试命令：`pnpm --filter @corekg/web exec vitest run tests/<file>.test.tsx`；全量验证：`pnpm lint && pnpm typecheck && pnpm test && pnpm build`。
- 渲染新 i18n 文案的测试文件在 `beforeAll` 调用 `tests/i18n.ts` 的 `initTestI18n()`（Task 1 创建）；否则 `react-i18next` 未初始化时只会渲染 key。

## Review Focus

- 直接打开 `/namespaces/B/...` 时，本机 `localStorage` 的当前 Namespace 可能是 A；子页面如果在同步当前 Namespace 之前挂载，legacy API 会把请求发到 A。期望：子页面只在 store 当前 ID 等于路由 ID 后挂载（Task 4 的测试锁住）。
- 插件列表请求失败（500/403）时，侧栏不能崩溃或显示无权限入口；期望：保留内核入口、隐藏插件入口、顶部给出重试（Task 2/3 的测试锁住）。
- 启停插件 PUT 失败时，开关不能停在错误状态；期望：开关回到原状态、行内显示原因与“重试”（Task 7 的测试锁住）。
- 在插件页切换 Namespace，目标未启用该插件或无管理员权限时，不能进入 404 或死循环；期望：落到目标概览并提示原因（Task 3 的纯函数测试锁住）。
- 旧链接 `/settings/tag`、`/graph/detail?id=...` 在无当前 Namespace 或图谱解析失败时，不能空白/循环；期望：落到 `/namespaces` 并给出选择提示（Task 5 的测试锁住）。
- 停用插件后直接访问其 URL，不能出现可点击写操作或 404；期望：显示停用说明页（或数据库只读视图）并保留管理员前往能力页的入口（Task 5/9 的测试锁住）。

---

### Task 1: 内置插件目录与 i18n 文案

**Files:**
- Create: `frontend/web/src/v3/plugins/catalog.ts`
- Create: `frontend/web/tests/i18n.ts`（测试用 i18n 初始化帮助：`export async function initTestI18n(): Promise<void>`，用 zh-CN / en-US 的 `pages.json` 资源调用 `i18n.init`，`lng` 默认 `zh-CN`，`react.useSuspense` 为 `false`）
- Modify: `frontend/web/src/locales/zh-CN/pages.json`, `frontend/web/src/locales/en-US/pages.json`, `frontend/web/src/locales/zh-TW/pages.json`, `frontend/web/src/locales/fr-FR/pages.json`
- Test: `frontend/web/tests/plugin-catalog.test.ts`

**Interfaces:**
- Produces:
```ts
export type PluginGroupId = 'source' | 'processing' | 'knowledge'
export type PluginEntry = 'tags' | 'lexicon' | 'qa' | 'excel' | 'graph' | 'workflows' | 'database'
export interface PluginCatalogEntry {
  key: string
  group: PluginGroupId
  nameKey: string
  descriptionKey: string
  entry?: PluginEntry
}
export interface PluginGroupDefinition {
  id: PluginGroupId
  titleKey: string
  keys: readonly string[]
}
export const PLUGIN_CATALOG: readonly PluginCatalogEntry[]
export const PLUGIN_GROUPS: readonly PluginGroupDefinition[]
export function getPluginCatalogEntry(key: string): PluginCatalogEntry | undefined
export function pluginEntryPath(namespaceId: string, entry: PluginEntry, suffix?: string): string
```

- [ ] **Step 1: Write the failing test**

`tests/plugin-catalog.test.ts`：断言 `PLUGIN_GROUPS` 三组 key 数量依次为 6/4/5、合起来等于 `PLUGIN_CATALOG` 的 15 个内置 key；每个 entry 的 `nameKey` / `descriptionKey` 在 zh-CN 与 en-US 的 `pages.json` 里都有非空字符串；`pluginEntryPath('ns_1', 'tags') === '/namespaces/ns_1/tags'`，`pluginEntryPath('ns_1', 'graph', '/detail?id=g1') === '/namespaces/ns_1/graph/detail?id=g1'`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/plugin-catalog.test.ts`
Expected: FAIL，`catalog.ts` 不存在。

- [ ] **Step 3: Implement catalog 与 i18n**

`catalog.ts` 定义 15 个 key：
- 来源接入：`source.file`、`source.web`、`source.api`、`source.manual`、`source.business_record`、`source.database`（`entry: 'database'`）。
- 处理流程：`parser-router`、`passage.index`、`passage.publish`、`processing.workflow`（`entry: 'workflows'`）。
- 知识能力：`document.tags`（`entry: 'tags'`）、`document.excel`（`entry: 'excel'`）、`document.qa`（`entry: 'qa'`）、`retrieval.lexicon`（`entry: 'lexicon'`）、`semantic.graph`（`entry: 'graph'`）。

i18n 结构放在 `pages.json` 的 `v3.namespace` 下，固定包含：`nav.{overview,sources,docs,search,workflows,database,tags,lexicon,graph,excel,qa,capabilities,settings}`、`groups.{workbench,capabilities,management}`、`pluginGroups.{source,processing,knowledge}`、`pluginNames.{sourceFile,sourceWeb,sourceApi,sourceManual,sourceBusinessRecord,sourceDatabase,parserRouter,passageIndex,passagePublish,processingWorkflow,documentTags,documentExcel,documentQa,retrievalLexicon,semanticGraph}`、`pluginDescriptions.*` 同结构、`roles.{admin,member}`、`capabilities.*`、`pluginState.*`、`shell.*`、`switcher.*`、`palette.*`、`userMenu.*`、`pages.{list,overview,sources,docs,workflows,settings}.*`、`redirect.*`。Catalog 的 `nameKey`/`descriptionKey` 指向 `v3.namespace.pluginNames.*` / `pluginDescriptions.*`。zh-TW 与 fr-FR 补同样的 key 结构（可英文回退文案，但不能缺 key）。所有后续渲染新文案的测试文件在 `beforeAll` 调用 `initTestI18n()`，需要英文断言时 `await i18n.changeLanguage('en-US')` 并在 `afterAll` 切回 `zh-CN`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/plugin-catalog.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/plugins/catalog.ts frontend/web/src/locales/*/pages.json frontend/web/tests/i18n.ts frontend/web/tests/plugin-catalog.test.ts
git commit -m "feat(web): add namespace plugin catalog and shell copy"
```

---

### Task 2: 插件状态 store 与 PluginRoute 停用守卫

**Files:**
- Create: `frontend/web/src/v3/namespace/plugins.ts`
- Create: `frontend/web/src/v3/plugins/PluginRoute.tsx`
- Test: `frontend/web/tests/namespace-plugins-store.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `getPluginCatalogEntry`；现有 `listNamespacePlugins` / `updateNamespacePlugin`。
- Produces:
```ts
export interface NamespacePluginEntryState {
  items: NamespacePluginResponse[]
  loading: boolean
  loaded: boolean
  error: string | null
  saving: Record<string, boolean>
  rowErrors: Record<string, string>
}
export const useNamespacePluginsStore: UseBoundStore<StoreApi<{
  entries: Record<string, NamespacePluginEntryState | undefined>
  load: (namespaceId: string) => Promise<void>
  reload: (namespaceId: string) => Promise<void>
  toggle: (namespaceId: string, key: string, enabled: boolean) => Promise<boolean>
}>>
export function useNamespacePlugin(namespaceId: string, key: string): NamespacePluginResponse | undefined
export function isPluginEnabled(items: readonly NamespacePluginResponse[], key: string): boolean
export function PluginRoute(props: {
  pluginKey: string
  allowDisabled?: boolean
  children: ReactNode
}): ReactNode
```

- [ ] **Step 1: Write the failing test**

`tests/namespace-plugins-store.test.tsx` 覆盖：
1. `load('ns1')` GET 一次并写入 `entries.ns1.items`；并发两次 `load` 只发一次请求。
2. `toggle('ns1','document.tags',false)` PUT 成功更新 item、`saving` 清空。
3. PUT 返回 500 时 `toggle` 返回 `false`，item 保持启用，`rowErrors['document.tags']` 有错误文案。
4. 用 `MemoryRouter` + `Routes` 挂载 `/namespaces/:id/tags`，`PluginRoute pluginKey="document.tags"` 在 GET 返回 `enabled: false` 时显示停用说明、没有子节点、管理员能看到 `/namespaces/ns1/capabilities` 链接；`allowDisabled` 为 true 时渲染子节点。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/namespace-plugins-store.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: Implement store 与守卫**

`plugins.ts`：为每个 namespace 维护 entry；`load` 用模块级 `Map<string, Promise<void>>` 去重；`reload` 先清 `loaded/error` 再加载；`toggle` 设置 `saving[key] = true`、清 `rowErrors[key]`，成功后替换对应 item，失败后写 `rowErrors[key]` 并返回 `false`，`finally` 清 `saving[key]`。`useNamespacePlugin` 用 `useNamespacePluginsStore` 选择器返回 `items.find(...)`；`isPluginEnabled` 在列表里找不到 key 时返回 `false`（保守处理）。

`PluginRoute.tsx`：用 `useParams<{ id: string }>()` 取 namespaceId；entry 未加载时在 effect 调用 `load`；loading/未 loaded 返回 `PageState kind="loading"`；`error` 返回 `PageState kind="error"` 并 `onRetry={() => void reload(id)}`；plugin 未找到或 `enabled === false` 且未 `allowDisabled` 时渲染停用页：`Alert type="warning" showIcon` 文案来自 `v3.namespace.pluginState.disabledReadOnly`（带插件名），标题/按钮指向 `capabilities` 仅 namespace 管理员可见，非管理员只显示说明文字；不渲染 children。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/namespace-plugins-store.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/namespace/plugins.ts frontend/web/src/v3/plugins/PluginRoute.tsx frontend/web/tests/namespace-plugins-store.test.tsx
git commit -m "feat(web): add namespace plugin state store and disabled guard"
```

---

### Task 3: 导航模型、侧栏与 Namespace 切换器

**Files:**
- Create: `frontend/web/src/v3/shell/navigation.ts`
- Create: `frontend/web/src/v3/shell/NamespaceSidebar.tsx`
- Create: `frontend/web/src/v3/shell/NamespaceSwitcher.tsx`
- Create: `frontend/web/src/v3/shell/CreateNamespaceModal.tsx`
- Test: `frontend/web/tests/shell-navigation.test.tsx`

**Interfaces:**
- Consumes: Task 1 catalog、Task 2 store；`useNamespaceStore`、`createNamespace`、`NamespaceResponse`。
- Produces:
```ts
export type SidebarItemId =
  | 'overview' | 'sources' | 'docs' | 'search' | 'workflows'
  | 'database' | 'tags' | 'lexicon' | 'graph' | 'excel' | 'qa'
  | 'capabilities' | 'settings'

export interface SidebarItem {
  id: SidebarItemId
  labelKey: string
  path: string
}

export interface SidebarSection {
  id: 'workbench' | 'capabilities' | 'management'
  titleKey: string
  items: SidebarItem[]
}

export function sidebarSections(input: {
  namespaceId: string
  isAdmin: boolean
  plugins: readonly NamespacePluginResponse[] | undefined
  pluginsFailed: boolean
}): SidebarSection[]

export function resolveNamespaceSwitch(input: {
  pathname: string
  search: string
  targetNamespaceId: string
  targetIsAdmin: boolean
  targetPlugins: readonly NamespacePluginResponse[] | undefined
  targetPluginsFailed: boolean
}): { to: string; fallbackFrom?: SidebarItemId }

export function CreateNamespaceModal(props: {
  open: boolean
  onCancel: () => void
  onCreated: (namespace: NamespaceResponse) => void
}): ReactNode
```

- [ ] **Step 1: Write the failing test**

`tests/shell-navigation.test.tsx`：
1. 纯函数 `sidebarSections`：管理员 + 一个启用 `document.tags`、停用 `processing.workflow` 的插件列表 -> 工作台无 workflows、能力组有 `/namespaces/ns1/tags`、管理组有 capabilities 与 settings；成员 + 同列表 -> 无 tags/lexicon/settings；`pluginsFailed: true` -> 只保留内核项且不抛错；空 namespaceId 路径仍是 `/namespaces//...` 的情况不会出现（调用方不传空）。
2. `resolveNamespaceSwitch`：当前 `/namespaces/ns1/tags` 切到启用了 tags 的 ns2 且 targetIsAdmin -> `to: '/namespaces/ns2/tags'`；切到未启用 tags 的 ns2 -> `to: '/namespaces/ns2/overview'` 且 `fallbackFrom: 'tags'`；目标成员无 tags 权限 -> 同样回退 overview；当前 `/namespaces/ns1/docs` 切到任意 ns2 -> 保留 docs；保留 query 字符串。
3. 渲染 `NamespaceSwitcher`（stub fetch namespaces/plugins）点击当前名称后看到搜索框与 `/namespaces` 链接；点击其他 namespace 会导航到解析后的路由。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/shell-navigation.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: Implement 导航与侧栏组件**

`navigation.ts`：固定三个分组与顺序；内核项 `overview/sources/docs/search` 始终有；`workflows` 需 `processing.workflow` 启用；能力项映射为 `database→source.database`、`tags→document.tags`（且 isAdmin）、`lexicon→retrieval.lexicon`（且 isAdmin）、`graph→semantic.graph`、`excel→document.excel`、`qa→document.qa`；管理组始终有 `capabilities`，`settings` 仅 isAdmin。`pluginsFailed` 为 true 或 `plugins` 为 undefined 时隐藏所有插件驱动项。标签 key 为 `v3.namespace.nav.*`，路径用 `pluginEntryPath`。`resolveNamespaceSwitch` 只在 pathname 匹配 `/namespaces/:id/...` 时解析当前 section；如果当前 section 不在目标可见项里则回退 `overview`，保留非空 `search`。

`CreateNamespaceModal.tsx`：把 `NamespaceListPage` 当前的新建弹窗抽出来，字段名称必填、提交 loading、错误用弹窗内 `Alert`，成功后调 `onCreated(created)`；文案全部 i18n。

`NamespaceSidebar.tsx`：消费 `sidebarSections`，用 `NavLink` 渲染，当前项 `aria-current="page"`；分组标题是真实标题文本；侧栏顶部嵌入 `NamespaceSwitcher`；底部固定「全部命名空间」链接（`/namespaces`）；折叠状态只显示图标 + Tooltip；窄屏抽屉行高 ≥44px；`aria-label` 为 `t('v3.namespace.shell.navLabel')`。

`NamespaceSwitcher.tsx`：读取 `useNamespaceStore` 与当前 namespace 插件状态；本地记录最近访问 ID（`localStorage` key `corekg.recent_namespaces`，最多 5 个）写入；打开后含搜索输入、当前/最近列表、全部命名空间链接、新建按钮（打开 `CreateNamespaceModal`）；切换时更新 `setCurrent`，若当前在 Namespace 路由则用 `resolveNamespaceSwitch` 导航，`fallbackFrom` 存在时 `message.info(t('v3.namespace.switcher.fallback', { name, section: t(navLabelKey) }))`；不在 Namespace 路由时只更新当前选择。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/shell-navigation.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/shell/navigation.ts frontend/web/src/v3/shell/NamespaceSidebar.tsx frontend/web/src/v3/shell/NamespaceSwitcher.tsx frontend/web/src/v3/shell/CreateNamespaceModal.tsx frontend/web/tests/shell-navigation.test.tsx
git commit -m "feat(web): build plugin-driven namespace sidebar and switcher"
```

---

### Task 4: V3Shell、顶栏与 AppLayout 切换

**Files:**
- Create: `frontend/web/src/v3/shell/TopBar.tsx`
- Create: `frontend/web/src/v3/shell/CommandPalette.tsx`
- Create: `frontend/web/src/v3/shell/V3Shell.tsx`
- Modify: `frontend/web/src/pages/app/layout.tsx`
- Modify: `frontend/web/src/v3/pages/namespace/NamespacePages.tsx`（先移除 `NamespaceLayout` 的旧头部/横向导航，只保留路由守卫与出口）
- Modify: `frontend/web/src/v3/style.css`
- Test: `frontend/web/tests/shell-ui.test.tsx`

**Interfaces:**
- Consumes: Task 2 store、Task 3 `NamespaceSidebar` / `sidebarSections` / `CreateNamespaceModal`；`useLocalStore`、`useNamespaceStore`。
- Produces:
```ts
export function TopBar(props: { onOpenMenu: () => void; onOpenPalette: () => void }): ReactNode
export function CommandPalette(props: { open: boolean; onClose: () => void }): ReactNode
export function V3Shell(): ReactNode // 渲染侧栏、顶栏和 <Outlet />
```

- [ ] **Step 1: Write the failing test**

`tests/shell-ui.test.tsx` 用 `MemoryRouter` + `Routes` 渲染 `AppLayout` 包裹 `/namespaces/:id/*` 子路由，stub `GET /v3/namespaces`、`GET /v3/namespaces/ns1/plugins`：
1. 管理员侧栏可见“概览 / 来源 / 文档 / 检索问答 / 能力与插件 / 设置”，禁用 `semantic.graph` 后没有 `/namespaces/ns1/graph` 链接，旧 `/settings/tag-group`、`/graph` 链接不存在。
2. 成员看不到 `tags` / `lexicon` / `settings` 链接。
3. 插件 GET 失败（500）时侧栏保留“概览”等内核项、不显示 plugin 项，并有重试按钮，点击后重新请求。
4. 直接打开 `/namespaces/ns2/docs` 且 store `currentId` 先是 ns1：子页面首次挂载时 `currentNamespaceId()` 必须已是 `ns2`（用一个读取 store 的子组件断言）。
5. `window.innerWidth = 768`（mock `matchMedia`/resize）时顶栏出现带 `aria-label` 的菜单按钮，点击打开抽屉侧栏，按 Esc 关闭。
6. 顶栏搜索按钮 `aria-label` 打开命令面板，输入标题过滤后点击导航项会跳转到对应 `/namespaces/ns1/...`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/shell-ui.test.tsx`
Expected: FAIL，`V3Shell` 不存在、旧侧栏仍在。

- [ ] **Step 3: Implement shell**

`V3Shell.tsx`：
- 通过 `useMatch('/namespaces/:id/*')`（或等价解析）取当前 namespaceId；无 namespace 路由时仍显示外壳但不显示 Namespace 导航项，主内容为 `Outlet`。
- 挂载时调用 `useNamespaceStore.getState().load()`（如果没 loaded）和 `useNamespacePluginsStore.getState().load(namespaceId)`（如果有 id）；监听 `resize`/`matchMedia` 维护 `wide (>=1200) / medium (769-1199) / narrow (<=768)`，侧栏折叠/展开状态持久化到 `localStorage` key `corekg.namespace_sidebar_collapsed`。
- medium 默认折叠 64px 图标栏，可展开为 240px 覆盖层；narrow 用 antd `Drawer`（placement left，宽度 280，关闭后焦点回到菜单按钮，Esc/遮罩关闭）。
- 顶栏插件加载失败且当前有 namespace 时显示可重试的提示条（使用 store `reload`）；布局用 CSS `.v3-shell`, `.v3-shell-main` 等新增在 `style.css`，只用 token 变量。

`TopBar.tsx`：56px；窄屏左侧菜单按钮；显示当前 Namespace 名称；右侧搜索按钮（aria-label）、用户 `Dropdown`：个人中心 `/settings/profile`、组织设置 `/settings/organization`（仅当前 uin `role === 'sys_admin'`）、退出登录（沿用 `setLogout()` 与确认弹窗）。不显示标签/词表/基础配置入口。

`NamespacePages.tsx` 的 `NamespaceLayout`：只保留命名空间加载/404 守卫；从 `useNamespaceStore` 读取 `currentId`，当 `currentId !== id` 时在 effect 调 `setCurrent(id)` 并先返回 `PageState kind="loading"`，同步后才渲染 `<Outlet />`；不再渲染旧的标题栏、Select、`.v3-tabs` 与 `.v3-surface`。

`CommandPalette.tsx`：`Modal` + `Input`（自动聚焦）；列表由当前 namespace 的 `sidebarSections` 项 + 全部 Namespace（读取 store）组成；输入按 `t(labelKey)` / 名称过滤；点击项导航并关闭；无结果给说明；`aria-label` 全量 i18n。P0 不请求后端搜索接口，不提供死链。

`pages/app/layout.tsx`：改为渲染 `<V3Shell />`（保留 token 存在时加载 namespace 的 effect）；移除旧 `Sidebar` 引用。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/shell-ui.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/shell/TopBar.tsx frontend/web/src/v3/shell/CommandPalette.tsx frontend/web/src/v3/shell/V3Shell.tsx frontend/web/src/pages/app/layout.tsx frontend/web/src/v3/pages/namespace/NamespacePages.tsx frontend/web/src/v3/style.css frontend/web/tests/shell-ui.test.tsx
git commit -m "feat(web): replace legacy app shell with namespace-first shell"
```

---

### Task 5: Namespace 路由适配层与旧入口重定向

**Files:**
- Create: `frontend/web/src/v3/pages/namespace/NamespaceAdapters.tsx`
- Create: `frontend/web/src/v3/shell/LegacyRedirects.tsx`
- Modify: `frontend/web/src/router/index.tsx`
- Modify: `frontend/web/src/pages/settings/layout.tsx`
- Test: `frontend/web/tests/namespace-routes.test.tsx`

**Interfaces:**
- Consumes: Task 2 `PluginRoute`、Task 1 `pluginEntryPath`；现有 `TagGroup`、`Tag`、`Synonym`、`IndustryTerm`、`GraphListPage`、`GraphDetailPage`、`GraphEditPage`、`SearchRelationshipPage`、`DatabaseConnectionsPage`、`Docs`、`Home`、`Search`。
- Produces:
  - `NamespaceTagsPage`、`NamespaceLexiconPage`、`NamespaceGraphListPage`、`NamespaceGraphDetailPage`、`NamespaceGraphEditPage`、`NamespaceGraphSearchPage`、`NamespaceExcelPage`、`NamespaceQaPage`、`NamespaceSearchPage`（均在 `NamespaceAdapters.tsx`，由 router 懒加载）
  - `LegacyNamespaceRedirect({ section, tab? })`、`LegacyGraphRedirect`、`LegacyNamespacePathRedirect({ section, preserveQuery? })`、`LegacyHomeRedirect`（`LegacyRedirects.tsx`）

- [ ] **Step 1: Write the failing test**

`tests/namespace-routes.test.tsx`：
1. 路由表断言：`/namespaces/:id/tags`、`lexicon`、`graph`、`graph/detail`、`graph/edit`、`graph/search-relationship`、`excel`、`qa`、`search` 存在；`/settings/tag-group`、`/settings/tag`、`/settings/synonym`、`/settings/industry-term` 不再是 `SettingLayout` 子路由，而是重定向路由。
2. 用 `MemoryRouter` + `Routes` 单独渲染 `LegacyNamespaceRedirect section="tags" tab="groups"` 于 `/settings/tag-group`：store `currentId = 'ns1'` 时落到 `/namespaces/ns1/tags?tab=groups`；`currentId = null` 时落到 `/namespaces` 并出现「请先选择一个命名空间」提示。
3. `LegacyGraphRedirect` 在 `/graph/detail?id=g1` 时 stub `GET /v3/graphs/g1` 返回 `namespace_id: 'ns2'`，落到 `/namespaces/ns2/graph/detail?id=g1`；GET 失败时回退当前 namespace 图谱页并提示。
4. 渲染 `NamespaceTagsPage`（管理员、`document.tags` 启用、stub 标签 API 返回空列表）：默认展示分类 tab 链接/按钮，切换“标签”后 URL 出现 `?tab=tags`；`document.tags` 停用时显示停用说明页不渲染旧标签表。
5. `SettingLayout` 对旧 `/settings/tag` 不再做命名空间管理员判断与跳转（该路径由重定向组件处理）。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/namespace-routes.test.tsx`
Expected: FAIL。

- [ ] **Step 3: Implement adapters 与 router**

`NamespaceAdapters.tsx`：
- `NamespaceTagsPage`：`PluginRoute pluginKey="document.tags"` 内放 antd `Tabs`，`activeKey` 取 `?tab`（默认 `groups`），切换写回 URL；内容为现有 `TagGroup` / `Tag`（它们自带 `NamespaceAdminGuard`）。`NamespaceLexiconPage` 同构，`document` -> `retrieval.lexicon`，tabs `synonyms` / `terms`，内容为现有 `Synonym` / `IndustryTerm`。
- 图谱三个路由组件：`PluginRoute pluginKey="semantic.graph"` 包裹现有图谱页面。
- `NamespaceExcelPage` / `NamespaceQaPage`：分别 `PluginRoute pluginKey="document.excel"` / `"document.qa"` 包裹现有 `Docs` 列表页（旧大页面内部交互留 P1）。
- `NamespaceSearchPage`：无 `?search=` 时渲染现有 `Home`，有 `?search=` 时渲染现有 `Search`；不套插件守卫（内核入口）。
- `NamespaceWorkflowsPage`（可在 `NamespacePages.tsx` 内更新或此处保留导出）：`PluginRoute pluginKey="processing.workflow"` 内保留空态，管理员给「前往能力与插件」链接，不放无后端支持的“新建工作流”假按钮。

`LegacyRedirects.tsx`：
- `LegacyNamespaceRedirect` 使用 `useNamespaceStore`；未 loaded 时调用 `load()` 并显示 loading；有 `currentId` 则 `<Navigate replace to={pluginEntryPath(currentId, section) + (tab ? `?tab=${tab}` : '')} />`；无则 `<Navigate replace to="/namespaces" />` 并在 effect 里 `message.info(t('v3.namespace.redirect.selectNamespace'))`（只触发一次）。
- `LegacyGraphRedirect`：若 pathname 为 `/graph/detail` 且有 `id` 查询参数，先 `getGraph(id)` 解析 `namespace_id`，成功跳 `/namespaces/:ns/graph/detail?id=...`；失败回退当前 namespace `/graph` 并提示；其余 `/graph/edit`、`/graph/search-relationship`、`/graph` 直接在当前 namespace 保留 suffix + query 重定向，无当前 namespace 回 `/namespaces`。
- `LegacyNamespacePathRedirect` 用于 `/search`、`/QA`、`/docs` 等：有 `currentId` 跳到 `/namespaces/:id/<section>` 并保留 query（`preserveQuery` 时），否则 `/namespaces` + 提示。
- `LegacyHomeRedirect` 用于 `/` 与 `/global`：有 `currentId` -> `/namespaces/:id/overview`，否则 `/namespaces`。

`router/index.tsx`：
- 删除设置子路由 `tag-group`、`tag`、`synonym`、`industry-term`，在 `/settings` 同级（AuthRouter 下）添加这四个重定向路由，分别映射到 tags/lexicon + tab。
- `/namespaces/:id` 下新增上述 Namespace 子路由；保留 `sources/docs/overview/workflows/capabilities/database/settings`。
- 旧 `/graph` 子树改为 `LegacyGraphRedirect`；`/docs` 的 index 改为 `LegacyNamespaceRedirect section="docs"`，保留 `/docs/detail/...`、`/docs/excel/...`、`/docs/db/...` 等历史详情深链兼容；`/search` 与 `/QA` 改为 `LegacyNamespacePathRedirect section="search" preserveQuery`；`/global` 与根 `index` 改为 `LegacyHomeRedirect`；`/project/:id/*` 保留兼容路由。
- `pages/settings/layout.tsx` 删除 `namespaceSettingPaths` / `isNamespaceSetting` 判断和对应跳转逻辑。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/namespace-routes.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/pages/namespace/NamespaceAdapters.tsx frontend/web/src/v3/shell/LegacyRedirects.tsx frontend/web/src/router/index.tsx frontend/web/src/pages/settings/layout.tsx frontend/web/tests/namespace-routes.test.tsx
git commit -m "feat(web): route namespace pages and redirect legacy global entries"
```

---

### Task 6: 图谱按 Namespace 作用域适配

**Files:**
- Modify: `frontend/web/src/api/v3/domains/graph.ts`
- Create: `frontend/web/src/v3/pages/graph/paths.ts`
- Modify: `frontend/web/src/v3/pages/graph/GraphListPage.tsx`
- Modify: `frontend/web/src/v3/pages/graph/GraphDetailPage.tsx`
- Modify: `frontend/web/src/v3/pages/graph/GraphEditPage.tsx`
- Modify: `frontend/web/src/v3/pages/graph/SearchRelationshipPage.tsx`
- Test: `frontend/web/tests/graph-namespace.test.tsx`

**Interfaces:**
- Produces:
```ts
export function listGraphs(namespaceId?: string): Promise<Page<GraphSummary>>
export function createGraph(input: {
  name: string
  description?: string
  namespaceId?: string
}): Promise<GraphSummary>
export function graphPath(
  namespaceId: string,
  page: 'list' | 'detail' | 'edit' | 'search',
  graphId?: string,
): string
```

- [ ] **Step 1: Write the failing test**

`tests/graph-namespace.test.tsx`：stub fetch 验证 `listGraphs('ns1')` 请求 `/v3/graphs?namespace_id=ns1`；`createGraph({ name:'g', namespaceId:'ns1' })` body 包含 `namespace_id: 'ns1'`；`graphPath('ns1','detail','g1') === '/namespaces/ns1/graph/detail?id=g1'`；渲染 `GraphListPage` 于 `/namespaces/ns1/graph`（stub list 返回一个图谱）时卡片链接指向 `/namespaces/ns1/graph/detail?id=g1`，创建提交请求发送 `namespace_id`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/graph-namespace.test.tsx`
Expected: FAIL，链接仍为 `/graph/detail`，请求无 `namespace_id`。

- [ ] **Step 3: Implement 作用域适配**

`api/v3/domains/graph.ts`：`listGraphs` 用 `namespace_id` 查询参数（encode）；`createGraph` 在 input 有 `namespaceId` 时发送 `namespace_id`。`paths.ts` 生成四种路径。`GraphListPage` 通过 `useParams<{ id: string }>()` 取 namespaceId（为空时回退 `currentNamespaceId()`，仍为空则不请求并发提示）；列表请求传 namespaceId；卡片链接和创建后跳转用 `graphPath`；旧 `/graph/detail` 跳转都改为 Namespace 路由。三个详情页面把顶部“返回/编辑/找关联”等 `/graph/...` 链接换成 `graphPath(namespaceId, ...)`，namespaceId 取 `useParams().id`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/graph-namespace.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/api/v3/domains/graph.ts frontend/web/src/v3/pages/graph/paths.ts frontend/web/src/v3/pages/graph/GraphListPage.tsx frontend/web/src/v3/pages/graph/GraphDetailPage.tsx frontend/web/src/v3/pages/graph/GraphEditPage.tsx frontend/web/src/v3/pages/graph/SearchRelationshipPage.tsx frontend/web/tests/graph-namespace.test.tsx
git commit -m "feat(web): scope graph pages to namespaces"
```

---

### Task 7: 能力与插件中心重写

**Files:**
- Create: `frontend/web/src/v3/pages/namespace/CapabilitiesPage.tsx`
- Modify: `frontend/web/src/v3/pages/namespace/NamespacePages.tsx`（移除旧 `NamespaceCapabilitiesPage` 与 `ENTRY_LINKS`，或导出新页面兼容旧导入；router 改用新文件）
- Modify: `frontend/web/src/router/index.tsx`（capabilities 懒加载指向 `CapabilitiesPage`)
- Test: `frontend/web/tests/plugins-ui.test.tsx`（重写其中 UI 部分，保留 REST 基础测试）

**Interfaces:**
- Consumes: Task 1 catalog / 分组、Task 2 store、Task 3 `sidebarSections`（侧栏联动通过共享 store 自动发生）；`getPluginCatalogEntry`、`useNamespacePluginsStore`、`pluginEntryPath`。
- Produces: `export function CapabilitiesPage(): ReactNode`。

- [ ] **Step 1: Write the failing test**

`tests/plugins-ui.test.tsx` 新增/替换用例：
1. 管理员 GET 返回 15 个内置插件（混合启用状态）：页面按 `来源接入 / 处理流程 / 知识能力` 三个分组标题渲染，组标题显示 `已启用 x / y`，行显示 i18n 名称、中文/英文说明、mono key、版本、`已启用`/`已停用` 文案标签；旧 `/settings/tag-group`、`/graph` 链接不存在，启用的 tags 行链接为 `/namespaces/ns1/tags`。
2. 开关 `aria-label` 为 `停用 标签与分类`（启用时）且 `role="switch"`；点击后 PUT `{ enabled: false }`；成功后状态标签变 `已停用`，该行不再有“打开”链接，出现“查看已有数据（只读）”链接指向 `/namespaces/ns1/tags`；同时 `useNamespacePluginsStore` 中该 item 已更新（侧栏与其共享状态）。
3. PUT 返回 500：开关恢复原 `aria-checked="true"`，该行下方出现错误 Alert 与“重试”按钮；点击重试再次发 PUT。
4. 成员：没有任何 `role="switch"`，页面顶部有“仅命名空间管理员可以启停插件”说明；已停用行仍显示只读链接（按入口存在且管理员规则？成员对 tags/lexicon 不显示只读链接；对 database 等显示）。
5. 点击某行“详情”打开 Drawer，显示 key、版本、类型、资源类型、配置摘要 `JSON` 或“该插件没有可配置项”；已停用且有入口的插件显示只读数据链接；关闭后 Drawer 消失。
6. 空插件列表（`items: []`）显示空态“该命名空间暂无能力插件”；GET 失败显示错误态与重试。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/plugins-ui.test.tsx`
Expected: FAIL，仍是平铺卡片与旧链接。

- [ ] **Step 3: Implement 能力与插件页**

页面结构：顶部标题 + 副标题（`v3.namespace.capabilities.subtitle`）；非管理员显示 `Alert` 只读说明；三组固定顺序，从 `PLUGIN_GROUPS` 取 key 并在当前 items 中匹配（未知 key 追加到最后一组并用 key 作为名称，避免隐藏）；组头显示 `已启用 {enabled} / {total}`。行布局用语义 CSS（flex/grid + token），不是平铺 Card 网格。每行：名称（catalog nameKey 或 key）、描述、`<code>{key}</code>`、版本、状态 `Tag`（文字 + 颜色）、启用时的「打开」链接（管理员才显示 tags/lexicon 入口，其他人对这些入口不显示；其余入口所有有权限成员可打开）、详情按钮、管理员 Switch。开关 `aria-label` 用 `v3.namespace.capabilities.toggleAria` 传入动作（启用/停用）与名称；切换调用 store `toggle`，`loading=saving[key]`；成功 `message.success`：启用 `已启用「{name}」`，停用 `已停用「{name}」，入口已隐藏，已有数据保留只读。`；失败后 store 已回滚，行内渲染 `rowErrors[key]` Alert + 重试按钮（再次 `toggle`）。不弹二次确认。

详情 Drawer：`Descriptions` 展示名称、key、版本、类型（按 `kinds` 翻译或 key）、资源类型、配置摘要（`<pre>{JSON.stringify(config, null, 2)}</pre>` 或空配置文案）、关联入口；已停用且有 `ui.entry` 时给“查看已有数据（只读）”链接（按当前用户是否可进入该入口处理：tags/lexicon 仅管理员显示）。

加载态用 `PageState kind="loading"`（可保留组标题占位）；空态/错误态用 `PageState`；错误 `onRetry={() => void reload(id)}`。全部文案走 `t('v3.namespace.capabilities.*')`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/plugins-ui.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/pages/namespace/CapabilitiesPage.tsx frontend/web/src/v3/pages/namespace/NamespacePages.tsx frontend/web/src/router/index.tsx frontend/web/tests/plugins-ui.test.tsx
git commit -m "feat(web): rebuild namespace capabilities and plugin center"
```

---

### Task 8: Namespace 页面 i18n 与来源插件感知

**Files:**
- Modify: `frontend/web/src/v3/pages/namespace/NamespacePages.tsx`
- Modify: `frontend/web/tests/namespace-ui.test.tsx`

**Interfaces:**
- Consumes: Task 2 store、Task 3 `CreateNamespaceModal`、Task 1 catalog。
- Produces: 更新后的 `NamespaceListPage`、`NamespaceOverviewPage`、`NamespaceSourcesPage`、`NamespaceDocsPage`、`NamespaceSettingsPage` 行为与 i18n key。

- [ ] **Step 1: Write the failing test**

`tests/namespace-ui.test.tsx` 更新/新增：
1. `NamespaceListPage` 不再内联旧中文：`initTestI18n()` 后切 `en-US` 断言标题/按钮为英文，默认 `zh-CN` 断言中文来自 i18n；新建成功仍调用 `POST /v3/namespaces` 只发 `{ name }`；渲染使用 `CreateNamespaceModal`。
2. `NamespaceOverviewPage`：管理员显示主按钮“命名空间设置”，成员不显示该主按钮；已启用插件摘要只列出启用且有入口的插件名称；有“管理能力与插件”链接。
3. `NamespaceSourcesPage`：插件列表启用 `source.file`、停用 `source.manual`，来源行 `source_type: 'manual'` 显示“来源类型已停用”标签；所有 `source.*` 都停用时，管理员看到“尚未启用来源插件”+ `/namespaces/ns1/capabilities` 链接，成员看到“联系命名空间管理员启用来源插件”且无链接。
4. `NamespaceSettingsPage`：归档成功后清空当前 Namespace 并导航 `/namespaces`（`useNamespaceStore.currentId` 变为下一个或 null）。
5. 旧测试保留：`createNamespace` 请求体、`send('forest.ListFile')` 等 legacy API 仍按当前 namespace 作用域发请求；`hides tag and lexicon management from namespace members` 保留。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/namespace-ui.test.tsx`
Expected: FAIL（旧页面无插件感知、使用内联中文、弹窗未复用）。

- [ ] **Step 3: Implement 页面改造**

`NamespaceListPage`：使用 `CreateNamespaceModal`；标题/按钮/空态/错误/角色标签日期用 `t('v3.namespace.pages.list.*')`；`PageState` 错误与空态通过 i18n 传文本；保留加载/空/错误/无权限四态，唯一主操作“新建命名空间”。新建后 `openNamespace` 行为保持。

`NamespaceOverviewPage`：Descriptions 文案 i18n；状态/角色 i18n；从 `useNamespacePluginsStore` 取当前插件列表并加载；已启用能力摘要：catalog 中 `enabled && entry` 的插件名称标签（无则说明暂无已启用能力）；按钮：成员只显示“查看来源 / 查看文档”次要按钮（无主按钮），管理员显示“命名空间设置”主按钮 + “管理能力与插件”链接；不再重复插件开关。

`NamespaceSourcesPage`：加载插件（store），若加载中叠加 skeleton；用 `source.<source_type>` 映射到插件 key；每行类型列加标签：对应插件停用时“来源类型已停用”；顶部说明当前可用来源类型列表（仅启用的 `source.*` 名称）；所有来源插件均未启用时用 `PageState kind="empty"`：管理员带“前往能力与插件”按钮跳 `/namespaces/:id/capabilities`，成员只显示联系管理员文案；无创建表单（现有页面本来没有）。所有文案 i18n，表格窄屏横向滚动（沿用 antd `scroll={{ x: 'max-content' }}` 或容器 overflow）。

`NamespaceDocsPage`：标题/列/空态 i18n；保持内核入口。`NamespaceSettingsPage`：标题/字段/校验/按钮/确认/错误/成功提示 i18n；归档成功后调用 `remove(id)` 并 `navigate('/namespaces')`（`remove` 已更新 currentId）。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/namespace-ui.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/pages/namespace/NamespacePages.tsx frontend/web/tests/namespace-ui.test.tsx
git commit -m "feat(web): localize namespace pages and respect source plugins"
```

---

### Task 9: 数据库页停用只读对齐与回归测试整理

**Files:**
- Modify: `frontend/web/src/v3/pages/namespace/DatabaseConnectionsPage.tsx`
- Test: `frontend/web/tests/database-readonly.test.tsx`
- Modify: `frontend/web/tests/namespace-ui.test.tsx`（移除已过时的旧 settings 路由断言，确保与新重定向一致）

**Interfaces:**
- Consumes: Task 2 `useNamespacePluginsStore` / `useNamespacePlugin`。

- [ ] **Step 1: Write the failing test**

`tests/database-readonly.test.tsx`：
1. stub `GET /v3/namespaces/ns1/plugins` 返回 `source.database` 停用、`GET /v3/namespaces/ns1/database/connections` 返回空列表；渲染 `/namespaces/ns1/database` 路由（含 `PluginRoute allowDisabled` 或页面自身守卫）：出现持久 warning Alert（“「数据库连接」已停用，当前为只读视图；启用后可继续编辑。”），不出现“新建连接”按钮；管理员能看到 `/namespaces/ns1/capabilities` 链接。
2. 启用且管理员：仍显示“新建连接”与已有连接行操作；成员：不显示新建/编辑/测试/删除。
3. 插件 GET 失败：保守按停用处理，不显示写操作（不崩溃）。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/database-readonly.test.tsx`
Expected: FAIL，页面仍在自行请求插件且无持久停用 Banner。

- [ ] **Step 3: Implement**

`DatabaseConnectionsPage.tsx` 删除本地 `listNamespacePlugins` 请求与 `databaseEnabled` 状态，改用 `useNamespacePluginsStore`：effect 调用 `load(id)`（已 loaded 不重复）；读取 `useNamespacePlugin(id, 'source.database')`，`databaseEnabled = plugin?.enabled === true`；`canManage = namespace.is_admin && databaseEnabled`。当插件状态已加载且 `!databaseEnabled` 时，在页面顶部（现有 SQL warning 之前）渲染持久 `Alert type="warning"` 文案来自 i18n `v3.namespace.pluginState.disabledReadOnly` 带名称，管理员附“前往能力与插件”链接；不显示新建/编辑/测试/删除按钮（`canManage` 已控），保留连接列表、表浏览与只读 SQL 查询。加载中/失败不阻断只读读取，只隐藏写操作。

`namespace-ui.test.tsx` 中旧的 `denies direct legacy tag settings routes...` 等断言改为引用 Task 5 的重定向测试或断言旧 `/settings/tag` 已不在 `SettingLayout` 子路由；不要保留与新行为冲突的断言。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/database-readonly.test.tsx tests/namespace-ui.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/v3/pages/namespace/DatabaseConnectionsPage.tsx frontend/web/tests/database-readonly.test.tsx frontend/web/tests/namespace-ui.test.tsx
git commit -m "feat(web): align database page with disabled-plugin read-only state"
```

---

### Task 10: 全量验证与收尾

**Files:**
- Verify only（如有失败在本任务修复，并提交到对应改动）。

- [ ] **Step 1: 运行前端测试**

Run: `pnpm --filter @corekg/web test`
Expected: 所有测试通过；如遇旧测试引用了已移除的 `NamespaceCapabilitiesPage` 或旧设置路由，迁移到新文件/新行为，不要删除有效断言。

- [ ] **Step 2: 运行仓库四项检查**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: 全部 exit 0。允许存在与本次无关的既有 warning，但不能有本次引入的 warning；若 `eslint`/`build` 报新外壳或新页面的硬编码、类型或导入边界错误，必须在本次修复。

- [ ] **Step 3: 检查残留**

Run: `rg -n "settings/tag-group|settings/synonym|settings/industry-term|to=\"/graph|href=\"/graph" frontend/web/src/v3 frontend/web/src/pages/settings`
Expected: 新外壳/Namespace 页面/能力页不再出现旧全局入口链接；仅历史重定向表或兼容组件可以出现。

- [ ] **Step 4: Commit（如有修复）**

```bash
git add <修复涉及的前端文件与测试>
git commit -m "test(web): finalize namespace shell migration checks"
```

- [ ] **Step 5: 汇报**

汇报实际命令输出摘要（lint/typecheck/test/build 结果）、仍保留的 P1 债务（旧标签/词表/图谱/文档/Excel/问答页面内部交互未重写、插件配置 schema 表单未做、命令面板仅跳转不搜索文档），以及是否继续 P1。
