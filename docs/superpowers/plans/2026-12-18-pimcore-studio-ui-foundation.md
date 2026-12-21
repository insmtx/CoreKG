# Pimcore Studio UI 基础层实施计划（阶段 1）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地 Pimcore Studio 设计令牌与 antd 主题，并把 V3、Admin、旧 Settings/Profile 三套外壳统一到共享的 Pimcore 侧轨/顶栏/面板外壳。

**Architecture:** 先更新唯一令牌源与规范，再以 `src/components/PimcoreShell` 提供共享的外壳、侧轨、顶栏和导航原语；`V3Shell`、`AdminLayout`、`SettingLayout` 映射各自的既有导航与权限到这套原语，保留路由与业务行为不变。后续页面批次都只消费本阶段产出的 token 与外壳。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + TypeScript + Vitest + jsdom

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 唯一令牌源 `frontend/web/src/v3/design/tokens.ts`，Tailwind 变量同步于 `frontend/web/src/tailwind.css`；迁移范围内禁止新增硬编码十六进制色值。
- 颜色必须满足对比度：正文 ≥ 4.5:1，主按钮白字 ≥ 4.5:1；状态不能只靠颜色。
- 保持现有路由、API 调用、权限判断、i18n key 与业务行为不变。
- 图标按钮必须有 `aria-label`；破坏性操作有确认；尊重 `prefers-reduced-motion`。
- 不改后端、`packages/contracts`、不新增 UI/样式依赖。
- 本计划只覆盖阶段 1（基础层）；V3 页面、旧页面、共享/可视化组件各自写后续计划，不在本计划里改页面业务 UI。

## Review Focus

- 令牌或 antd 主题的值与规范不一致时，页面会同时出现旧蓝/新紫，任何消费 `color` 或 CSS 变量的 React 组件会暴露问题；由 Task 1/2 的精确值断言覆盖。
- 共享外壳替换后，V3 窄屏抽屉、Esc 关闭、焦点返回与 `button[aria-label="打开导航菜单"]` 行为退化；由 Task 3 的现有 `shell-ui.test.tsx` 覆盖。
- 旧 Settings 导航按角色/版本/feature 过滤或管理员重定向失效，普通用户看到管理员入口；由 Task 4 的导航渲染与权限测试覆盖。
- 顶层 `Overview`/`Admin`/`Settings` 三套外壳在折叠状态下丢失可访问名称或链接不可达；由 Task 3/4 的折叠态与链接测试覆盖。
- 旧全局样式里的硬编码蓝色（如 checkbox/分隔线）盖过新主题；由 Task 2 的 `custom.scss` 断言与 grep 检查覆盖。

---

### Task 1: 更新 Pimcore 设计令牌与前端规范

**Files:**
- Modify: `frontend/web/src/v3/design/tokens.ts`
- Modify: `frontend/web/src/tailwind.css`
- Modify: `docs/contributing/frontend-interaction-spec.md`
- Test: `frontend/web/tests/v3-tokens.test.ts`

**Interfaces:**
- Consumes: 现有 `color`、`contrastRatio` 导出（`src/v3/design/tokens.ts`）。
- Produces: 新的 `color` 常量值（`primary: '#6F2DBD'`、`primaryHover: '#5E2AA8'`、`primaryBg: '#F3EBFF'`、`bgPage: '#F4F1FA'`、`bgSurface: '#FFFFFF'`、`border: '#E7E2F0'`、`textPrimary: '#1F1B2D'`、`textSecondary: '#4A4458'`、`textTertiary: '#625B73'`、`success: '#1A7F37'`、`warning: '#9A6700'`、`danger: '#CF222E'`），以及 `tailwind.css` 中同名 CSS 变量与兼容别名。

- [ ] **Step 1: 写失败测试**

更新 `frontend/web/tests/v3-tokens.test.ts` 为：

```ts
import { describe, expect, it } from 'vitest'
import { color, contrastRatio } from '../src/v3/design/tokens'

describe('design tokens', () => {
  it('keeps the primary action readable on white', () => {
    expect(contrastRatio('#FFFFFF', color.primary)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps tertiary text readable on both surfaces', () => {
    expect(contrastRatio(color.textTertiary, color.bgSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(color.textTertiary, color.bgPage)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps body text readable on the lavender canvas', () => {
    expect(contrastRatio(color.textPrimary, color.bgPage)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(color.textSecondary, color.bgPage)).toBeGreaterThanOrEqual(4.5)
  })

  it('uses the Pimcore Studio purple palette, not old blues', () => {
    expect(color.primary).toBe('#6F2DBD')
    expect(color.primaryHover).toBe('#5E2AA8')
    expect(color.bgPage).toBe('#F4F1FA')
    expect(color.textTertiary).toBe('#625B73')
    expect(Object.values(color)).not.toContain('#0073C7')
    expect(Object.values(color)).not.toContain('#0C99FF')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/web exec vitest run tests/v3-tokens.test.ts`

Expected: FAIL，`color.primary` 仍为 `#0073C7`。

- [ ] **Step 3: 更新令牌、Tailwind 变量与规范**

修改 `frontend/web/src/v3/design/tokens.ts` 的 `color` 为：

```ts
export const color = {
  bgPage: '#F4F1FA',
  bgSurface: '#FFFFFF',
  border: '#E7E2F0',
  textPrimary: '#1F1B2D',
  textSecondary: '#4A4458',
  textTertiary: '#625B73',
  primary: '#6F2DBD',
  primaryHover: '#5E2AA8',
  primaryBg: '#F3EBFF',
  success: '#1A7F37',
  warning: '#9A6700',
  danger: '#CF222E',
} as const
```

修改 `frontend/web/src/tailwind.css` 的 `@theme`：

```css
  --color-bg-page: #f4f1fa;
  --color-bg-surface: #ffffff;
  --color-border: #e7e2f0;
  --color-text-primary: #1f1b2d;
  --color-text-secondary: #4a4458;
  --color-text-tertiary: #625b73;
  --color-primary: #6f2dbd;
  --color-primary-hover: #5e2aa8;
  --color-primary-bg: #f3ebff;
  --color-success: #1a7f37;
  --color-warning: #9a6700;
  --color-danger: #cf222e;

  /* 兼容旧页面的语义别名。 */
  --color-title: #1f1b2d;
  --color-content: #4a4458;
  --color-description: #625b73;
```

修改 `docs/contributing/frontend-interaction-spec.md`：
- 标题下依据处保持现有栈说明，把 §3.1 颜色表整体替换为设计文档 §3.1 的 Pimcore 表（13 个 token 与对比度）。
- 把规范中所有 `#0073C7` 主色描述改为 `#6F2DBD`，并注明 `#0073C7`、`#0C99FF`、`#165DFF` 已停用；旧页面中的 `#CC5DE8`、`#FBE9FF`、`#3D7FFF` 按语义收敛到 `--color-primary` / `--color-primary-bg`。
- §3.3 控件高度说明改为桌面 32px、小号 24px、窄屏点击区 44px。
- §1 现状评估中保留历史记录，但在已收敛处补一句 `2026-12-18 起全站收敛到 Pimcore 紫色令牌`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @corekg/web exec vitest run tests/v3-tokens.test.ts`

Expected: PASS，4 个用例全绿。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/v3/design/tokens.ts frontend/web/src/tailwind.css frontend/web/tests/v3-tokens.test.ts docs/contributing/frontend-interaction-spec.md
git commit -m "feat(ui): adopt Pimcore Studio design tokens"
```

### Task 2: 更新 antd 主题与全局样式硬编码

**Files:**
- Modify: `frontend/web/src/v3/design/theme.ts`
- Modify: `frontend/web/src/styles/base.scss`
- Modify: `frontend/web/src/styles/custom.scss`
- Test: `frontend/web/tests/v3-theme.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `color`、`radius`、`fontSize` 令牌。
- Produces: `buildAntdTheme()` 返回紧凑 Pimcore 主题：`controlHeight: 32`、`controlHeightSM: 24`、`Layout.headerHeight: 48`、`Card.bodyPadding: 16`、`Table.headerBg: color.bgSurface`、`Table.rowHoverBg: color.primaryBg`；`global` 样式不再引用旧硬编码色值。

- [ ] **Step 1: 写失败测试**

更新 `frontend/web/tests/v3-theme.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { buildAntdTheme, feedbackConfig } from '../src/v3/design/theme'
import { color } from '../src/v3/design/tokens'

describe('antd theme', () => {
  it('drives every primary surface from the token', () => {
    const theme = buildAntdTheme()
    expect(theme.token?.colorPrimary).toBe(color.primary)
    expect(theme.token?.colorTextTertiary).toBe(color.textTertiary)
    expect(theme.token?.colorBgLayout).toBe(color.bgPage)
  })

  it('uses compact Pimcore Studio density and panel tokens', () => {
    const theme = buildAntdTheme()
    expect(theme.token?.controlHeight).toBe(32)
    expect(theme.token?.controlHeightSM).toBe(24)
    expect(theme.components?.Layout?.headerHeight).toBe(48)
    expect(theme.components?.Card?.bodyPadding).toBe(16)
    expect(theme.components?.Table?.headerBg).toBe(color.bgSurface)
    expect(theme.components?.Table?.rowHoverBg).toBe(color.primaryBg)
  })

  it('keeps errors on screen long enough to read', () => {
    expect(feedbackConfig.duration).toBeGreaterThanOrEqual(4)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/web exec vitest run tests/v3-theme.test.ts`

Expected: FAIL，`controlHeight` 仍为 36。

- [ ] **Step 3: 实现主题与全局样式清理**

修改 `frontend/web/src/v3/design/theme.ts`：
- `token.controlHeight` 改 `32`，`token.controlHeightSM` 改 `24`。
- `Layout`：`headerHeight: 48`，`headerPadding: '0 16px'`。
- `Card`：`bodyPadding: 16`，`headerPadding: 16`，`headerHeight: 48`。
- `Table`：`headerBg: color.bgSurface`，`rowHoverBg: color.primaryBg`，其余保持。
- `Modal` 增加 `borderRadiusLG: radius.card`；`Tabs` 增加 `inkBarColor: color.primary`（若已存在保持）。
- 保留 `primaryShadow/defaultShadow/dangerShadow: 'none'` 与现有组件 token。

修改 `frontend/web/src/styles/base.scss`：
- `body` 的 `color` 改为 `var(--color-text-primary)`，`line-height` 保持 `1.5715`。
- 不改 `prefers-reduced-motion` 与滚动条规则。

修改 `frontend/web/src/styles/custom.scss`，按下表替换硬编码值（保留选择器与注释风格）：
- `#3d7fff` → `var(--color-primary)`
- `#dfe0eb` → `var(--color-border)`
- `#d2c9ff` → `var(--color-border)`
- `#fff`（仅 `.ant-modal .ant-modal-close:hover`）→ `var(--color-bg-surface)`
- `border-radius: 12px`（`.custom-popover .ant-popover-inner`）→ `var(--radius-card)`
- `border-radius: 6px`（modal content）→ `var(--radius-card)`
- `border-radius: 2px`（pagination item）→ `var(--radius-control)`

- [ ] **Step 4: 运行测试确认通过并检查旧色**

Run: `pnpm --filter @corekg/web exec vitest run tests/v3-theme.test.ts`

Expected: PASS。

Run: `grep -nE "#(0073c7|0c99ff|3d7fff|dfe0eb|d2c9ff)" frontend/web/src/styles/base.scss frontend/web/src/styles/custom.scss frontend/web/src/v3/design/tokens.ts frontend/web/src/v3/design/theme.ts`

Expected: 无输出。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/v3/design/theme.ts frontend/web/src/styles/base.scss frontend/web/src/styles/custom.scss frontend/web/tests/v3-theme.test.ts
git commit -m "feat(ui): compact Pimcore antd theme and tokenize global styles"
```

### Task 3: 共享 Pimcore 外壳原语 + V3/Admin 接入

**Files:**
- Create: `frontend/web/src/components/PimcoreShell/index.tsx`
- Create: `frontend/web/src/components/PimcoreShell/style.css`
- Modify: `frontend/web/src/v3/shell/V3Shell.tsx`
- Modify: `frontend/web/src/v3/shell/TopBar.tsx`
- Modify: `frontend/web/src/v3/shell/NamespaceSidebar.tsx`
- Modify: `frontend/web/src/v3/router.tsx`
- Modify: `frontend/web/src/v3/style.css`
- Test: `frontend/web/tests/pimcore-shell.test.tsx`
- Test: `frontend/web/tests/v3-shell.test.ts`

**Interfaces:**
- Produces（供 Task 4 与后续页面使用）：
  - `PimcoreShell({ sidebar, topbar?, banner?, children, className? })`：渲染 `.pimcore-shell` + 侧栏插槽 + `.pimcore-shell-main`。
  - `PimcoreTopbar({ left?, right? })`：渲染 `.pimcore-topbar`。
  - `PimcoreSidebar({ header?, sections, footer?, collapsed?, onToggleCollapse?, collapseLabel?, expandLabel?, onNavigate?, ariaLabel, children? })`：渲染 `.pimcore-sidebar`，每个 section 为 `{ id: string; title?: string; items: PimcoreNavItem[] }`，`PimcoreNavItem = { key: string; label: string; icon?: ReactNode; to?: string; active?: boolean; onClick?: () => void }`；`to` 用 `NavLink` 渲染，激活加 `is-active`；折叠时项目带 `aria-label={label}`；`children` 可选，渲染在 sections 之后、footer 之前（供旧 SidebarWrapper 复用其现有导航内容）；`onToggleCollapse` 存在时渲染折叠切换按钮，`aria-label` 取 `collapsed ? expandLabel : collapseLabel`。
- Consumes: Task 1/2 的 token；现有 `sidebarSections`、`NamespaceSwitcher`、`TopBar` 数据逻辑。

- [ ] **Step 1: 写失败测试**

创建 `frontend/web/tests/pimcore-shell.test.tsx`：

```tsx
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { PimcoreShell, PimcoreSidebar, PimcoreTopbar } from '../src/components/PimcoreShell'

function renderShell(collapsed = false) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/b'] },
      createElement(
        PimcoreShell,
        {
          topbar: createElement(PimcoreTopbar, {
            left: createElement('span', null, '标题'),
            right: createElement('button', { 'aria-label': '用户' }, '用户'),
          }),
          sidebar: createElement(PimcoreSidebar, {
            ariaLabel: '测试导航',
            collapsed,
            sections: [
              {
                id: 'main',
                title: '主导航',
                items: [
                  { key: 'a', label: '甲', to: '/a' },
                  { key: 'b', label: '乙', to: '/b' },
                ],
              },
            ],
          }),
        },
        createElement('div', null, '内容'),
      ),
    ),
  )
}

describe('PimcoreShell', () => {
  it('renders shared shell, sidebar, topbar and active nav item', () => {
    const out = renderShell()
    expect(out).toContain('pimcore-shell')
    expect(out).toContain('pimcore-sidebar')
    expect(out).toContain('pimcore-topbar')
    expect(out).toContain('href="/a"')
    expect(out).toContain('href="/b"')
    expect(out).toContain('is-active')
    expect(out).toContain('内容')
  })

  it('keeps nav items accessible when collapsed', () => {
    const out = renderShell(true)
    expect(out).toContain('is-collapsed')
    expect(out).toMatch(/aria-label="甲"/)
    expect(out).toMatch(/aria-label="乙"/)
  })
})
```

更新 `frontend/web/tests/v3-shell.test.ts`：把 `.topbar` 断言改为匹配 `.pimcore-topbar[^}]*flex-wrap:\s*wrap`（新共享顶栏样式负责），保留 reduced motion 与 `max-height: calc(100vh - 96px)`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/web exec vitest run tests/pimcore-shell.test.tsx tests/v3-shell.test.ts`

Expected: FAIL，`src/components/PimcoreShell` 模块不存在。

- [ ] **Step 3: 创建共享外壳并接入 V3Shell / AdminLayout**

创建 `frontend/web/src/components/PimcoreShell/index.tsx`，导出上述三个组件：
- `PimcoreShell` 使用 `.pimcore-shell` flex 容器，子节点顺序 `sidebar`、`.pimcore-shell-main`（内含 `topbar`、`banner`、`.pimcore-shell-content` 包裹 `children`）。
- `PimcoreTopbar` 渲染 `<header className="pimcore-topbar">`，左/右插槽包裹在 `.pimcore-topbar-left` / `.pimcore-topbar-right`。
- `PimcoreSidebar` 渲染 `<aside className={collapsed ? 'pimcore-sidebar is-collapsed' : 'pimcore-sidebar'}>`：头部 `header`、`<nav aria-label={ariaLabel}>` 内按 section 渲染标题与条目、可选 `children`（渲染在 sections 之后）、`onToggleCollapse` 切换按钮（放在 footer 之前，类 `pimcore-nav-item pimcore-sidebar-toggle`，文本为 `collapsed ? expandLabel : collapseLabel`）、底部 `footer`；条目 `to` 存在时用 `<NavLink>`，否则 `<button type="button">`；`onClick` 先调用 `onNavigate?.()` 再调用 `item.onClick?.()`；折叠时条目加 `aria-label={item.label}` 并用 `Tooltip` 包裹（`placement="right"`）。

创建 `frontend/web/src/components/PimcoreShell/style.css`，使用任务 1 的 CSS 变量：
- `.pimcore-shell { display:flex; width:100%; height:100vh; overflow:hidden; background:var(--color-bg-page); color:var(--color-text-primary); }`
- `.pimcore-shell-main { flex:1; min-width:0; height:100vh; display:flex; flex-direction:column; overflow:hidden; }`
- `.pimcore-shell-content { flex:1; min-width:0; min-height:0; overflow:auto; }`
- `.pimcore-sidebar` 白底、`border-right:1px solid var(--color-border)`，默认 240px，`.is-collapsed` 64px；`.pimcore-nav-item` 36px 高、圆角 `var(--radius-control)`、hover `var(--color-bg-page)`、`.is-active` 用 `var(--color-primary-bg)` + `var(--color-primary)` + 600；`.is-collapsed .pimcore-nav-item-label` 隐藏；折叠时居中。
- `.pimcore-topbar` 白底、48px 高、底边 `var(--color-border)`、左右 flex；`@media (max-width: 768px) { .pimcore-topbar { flex-wrap: wrap; padding: 8px 12px; } }`；包含 `@media (prefers-reduced-motion: reduce)` 关闭动画过渡。
- 在 `frontend/web/src/v3/style.css` 顶部或 `v3/shell` 组件中确保该样式被全局引入（例如 `V3Shell.tsx` 与 `v3/router.tsx` 各 `import '@/components/PimcoreShell/style.css'`，或统一放入 `src/styles/index.scss`；保证 Admin 与 V3 都能加载）。

重构 `NamespaceSidebar`：改为渲染 `PimcoreSidebar`，`header={<NamespaceSwitcher />}`，sections 由 `sidebarSections(...)` 映射为 `{ id, title: t(section.titleKey), items: ... }`，保留 `ITEM_ICONS`、collapse toggle 与 `/namespaces` 入口作为 `footer`；保留 `NamespaceSidebarProps` 与 `ariaLabel={t('v3.namespace.shell.navLabel')}`，折叠时行为交给 `PimcoreSidebar`。

重构 `TopBar`：外层改用 `PimcoreTopbar`，保留菜单按钮 `data-v3-menu-button`、`aria-label`、搜索按钮与用户下拉逻辑。

重构 `V3Shell`：用 `PimcoreShell` 替换 `.v3-shell` / `.v3-shell-main` 手工结构，`sidebar` 插槽传入原有 `sidebarWrapClass` + `NamespaceSidebar`（中屏遮罩、窄屏 Drawer、Esc 关闭、焦点返回逻辑原样保留），`topbar={<TopBar ... />}`，`banner` 传插件错误 Alert，子节点为 `<Outlet />`；保留根 `v3-shell v3-shell--${breakpoint}` 类用于断点样式（可挂在 `PimcoreShell` className）。

重构 `AdminLayout`（`v3/router.tsx`）：保留 `getToken()` 重定向，使用 `PimcoreShell` + `PimcoreSidebar`（sections：`系统概览` `/admin`、`登录配置` `/admin/login-settings`、`JWT 配置` `/admin/jwt-settings`、`集成配置` `/admin/integrations`、`模型管理` `/admin/models`，footer `登录页` `/login`）+ `PimcoreTopbar`（左 title/说明）+ `<Outlet />`；图标用现有 `@ant-design/icons`。

- [ ] **Step 4: 运行相关测试确认通过**

Run: `pnpm --filter @corekg/web exec vitest run tests/pimcore-shell.test.tsx tests/v3-shell.test.ts tests/shell-ui.test.tsx tests/v3-admin-auth-settings.test.tsx tests/v3-admin-behavior.test.tsx tests/v3-admin-platform.test.tsx`

Expected: 全部 PASS（`shell-ui.test.tsx` 的详情导航、窄屏抽屉、命令面板用例不回归）。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/components/PimcoreShell frontend/web/src/v3/shell/V3Shell.tsx frontend/web/src/v3/shell/TopBar.tsx frontend/web/src/v3/shell/NamespaceSidebar.tsx frontend/web/src/v3/router.tsx frontend/web/src/v3/style.css frontend/web/tests/pimcore-shell.test.tsx frontend/web/tests/v3-shell.test.ts
git commit -m "feat(ui): add shared Pimcore shell for V3 and admin"
```

### Task 4: 旧 Settings/Profile 外壳接入共享 Pimcore 外壳

**Files:**
- Modify: `frontend/web/src/pages/settings/layout.tsx`
- Modify: `frontend/web/src/pages/settings/SettingsSidebar/index.tsx`
- Modify: `frontend/web/src/components/Layout/SidebarWrapper/index.tsx`
- Modify: `frontend/web/src/pages/profile/layout.tsx`
- Modify: `frontend/web/src/components/Layout/Layout/index.tsx`
- Test: `frontend/web/tests/settings-shell.test.tsx`

**Interfaces:**
- Consumes: Task 3 的 `PimcoreShell` / `PimcoreSidebar` / `PimcoreTopbar` 与 Task 1/2 的 token。
- Produces: `SettingLayout` 使用 `PimcoreShell` 承载 `SettingsSidebar` 与 `<Outlet />`；`SidebarWrapper` 保留全部组织切换/消息通知/用户菜单/退出逻辑与回调，只把最外层容器替换为 `PimcoreSidebar`（`header`/`footer`/`children` 插槽承接原有 JSX）；`SettingsSidebar` 保留原 `groups` 过滤逻辑与管理员/角色/版本/feature 判断；`ProfileLayout` 顶部面包屑改用 token 边框与面板背景。

- [ ] **Step 1: 写失败测试**

创建 `frontend/web/tests/settings-shell.test.tsx`：

```tsx
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import SettingsSidebar from '../src/pages/settings/SettingsSidebar'
import useLocalStore from '../src/stores/local'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import { initTestI18n } from './i18n'

beforeAll(async () => {
  await initTestI18n()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('legacy settings shell', () => {
  it('renders settings navigation inside the shared Pimcore sidebar', () => {
    useLocalStore.setState({
      token: 'token',
      userInfo: { id: 'u1', name: '张三', avatar: '', uinId: 1 },
      uinList: [{ id: 1, role: 'sys_admin', uinName: '张三', companyName: 'CoreKG' } as never],
    })
    const out = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ['/settings/profile'] },
        createElement(
          LoginGlobalContext.Provider,
          {
            value: {
              version: { refresh: () => {} },
              admin: { admin: [], adminIds: [] },
              commonInfo: { refresh: () => {} },
              messageNotificationCount: { count: 0, refresh: () => {} },
            } as never,
          },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/settings/profile',
              element: createElement(SettingsSidebar),
            }),
          ),
        ),
      ),
    )
    expect(out).toContain('pimcore-sidebar')
    expect(out).toContain('href="/settings/profile"')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @corekg/web exec vitest run tests/settings-shell.test.tsx`

Expected: FAIL，输出仍是旧 `SidebarWrapper` 结构，不含 `pimcore-sidebar`。

- [ ] **Step 3: 迁移旧 Settings/Profile 外壳**

修改 `frontend/web/src/components/Layout/SidebarWrapper/index.tsx`：
- 保留全部 state、事件处理（切换组织、通知、搜索、退出登录、用户下拉）与头部/底部 JSX；把最外层 `<div className={cn(..., collapsed ? 'w-16' : 'w-57.5', className)}>` 替换为 `PimcoreSidebar`。
- `PimcoreSidebar` 传入 `header`（原顶部 header/组织 logo/搜索通知区域）、`footer`（原底部用户信息区）、`sections={[]}`、`children`（原 `{children}` 导航内容）、`collapsed={expandableStatus === EExpandableStatus.FOLD}`、`ariaLabel={t('v3.namespace.shell.navLabel')}`、`onToggleCollapse={handleExpandableStatusChange}`、`collapseLabel={t('v3.namespace.shell.collapse')}`、`expandLabel={t('v3.namespace.shell.expand')}`；组件已有 `h-16`/`w-57.5` 样式不再保留外层，只保留内部布局。

修改 `frontend/web/src/pages/settings/SettingsSidebar/index.tsx`：
- 保留 `groups`/`items` 的版本、feature、adminOnly、hidden 过滤逻辑不变。
- `renderItem` 不再渲染旧 `Item` 组件，改为 `<Link className={equalPathActive(item.path) ? 'pimcore-nav-item is-active' : 'pimcore-nav-item'}>`，内部 `<span className="pimcore-nav-item-icon">{item.icon}</span><span className="pimcore-nav-item-label">{item.name}</span>`；继续把 `items.map(renderItem)` 作为 `SidebarWrapper` 的 children。

修改 `frontend/web/src/pages/settings/layout.tsx`：
- 保留路径 `/settings` 重定向到 `/settings/profile`、非管理员访问 organization/personnel 重定向与警告的逻辑。
- 返回 `<PimcoreShell sidebar={<SettingsSidebar />} topbar={<PimcoreTopbar left={<span>系统设置</span>} right={<VersionBtn />} />}><Outlet /></PimcoreShell>`（`VersionBtn` 从 `@/components/Layout/Header/Version` 导入）；保留原有 `useEffect` 与权限判断。

修改 `frontend/web/src/components/Layout/Layout/index.tsx`：保留 `Layout` 导出与 `header` prop 签名，内部把背景改为 `var(--color-bg-page)`，根容器保持 `w-full h-full flex overflow-hidden`、内容容器改 `flex-1 min-h-0 overflow-auto`，让页面自身滚动。

修改 `frontend/web/src/pages/profile/layout.tsx`：把 `border-[#EFF1F4]` 改成 `border-[var(--color-border)]`，`bg-white` 改成 `bg-[var(--color-bg-surface)]`，面包屑文案与跳转逻辑不变。

- [ ] **Step 4: 运行相关测试确认通过**

Run: `pnpm --filter @corekg/web exec vitest run tests/settings-shell.test.tsx tests/pimcore-shell.test.tsx tests/v3-shell.test.ts tests/shell-ui.test.tsx tests/legacy-tenancy.test.ts tests/legacy-models.test.ts tests/legacy-perm.test.ts`

Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/pages/settings/layout.tsx frontend/web/src/pages/settings/SettingsSidebar/index.tsx frontend/web/src/pages/profile/layout.tsx frontend/web/src/components/Layout/Layout/index.tsx frontend/web/tests/settings-shell.test.tsx
git commit -m "feat(ui): unify legacy settings shell with Pimcore shell"
```

### Task 5: 基础层整体验证

**Files:**
- No code changes expected; fix only failures caused by Tasks 1-4.

**Interfaces:**
- Consumes: Tasks 1-4 的全部产出。
- Produces: 可进入后续页面批次的 green 基础层。

- [ ] **Step 1: 运行类型检查、lint、测试**

Run: `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test`

Expected: 三条命令均成功；若因既有无关失败阻断，记录失败用例并在交付说明中列明，不放宽新功能的断言。

- [ ] **Step 2: 构建验证**

Run: `pnpm --filter @corekg/web build`

Expected: 构建成功，无新增 CSS 解析错误。

- [ ] **Step 3: 提交（如有修复）**

```bash
git add -A frontend/web
git commit -m "test(ui): verify Pimcore foundation shell"
```

---

## 后续计划（不在本计划内）

- 计划 2：V3 命名空间页面与认证/管理页面迁移到新 token/antd 风格。
- 计划 3：旧路由可达页面（登录/邀请/settings 各页/studios/公告/版本等）逐页重写。
- 计划 4：共享组件与自定义可视化组件（图谱/PDF/Sheet/grid-layout 等）内部控件重写与收尾硬编码扫描。
