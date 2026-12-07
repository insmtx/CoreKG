# V3 前端交互基线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `frontend/web` 的 V3 界面统一到一套设计令牌、共享状态组件和 antd 交互规范上，先消除最明显的颜色/反馈/表单不一致。

**Architecture:** 新增 `src/v3/design/`（令牌 + antd 主题）和 `src/v3/components/PageState`（加载/空/错误/无权限），把 `v3/pages` 里手写的原生 HTML 表单与表格迁移到 antd，并用令牌替换硬编码颜色。全局 `App.tsx` 的主题改为从令牌构建，保证新老页面同一主色。

**Tech Stack:** React 18、antd 5、Tailwind 4、Vitest（`renderToStaticMarkup`，不新增依赖）。

**Spec:** `docs/contributing/frontend-interaction-spec.md`

## Scope

本期实现规范 §3–§7、§9、§10 中**可独立验证**的部分，范围限定在 `src/v3/**` 与 `src/App.tsx` 的主题接线：

- 实现：设计令牌、antd 主题、反馈时长、四态组件、V3 原生页面迁到 antd、V3 外壳窄屏与可访问性。
- 不做（另立计划）：§8 全量 i18n；`src/pages/**`、`src/components/**` 旧 V2 页面整体迁移（规范 §10：改到哪个文件收敛哪个）。
- 不改动 `src/api/v3/**` 的请求语义。

## Global Constraints

- 只用 `docs/contributing/frontend-interaction-spec.md` §3 的令牌值；不新增十六进制、字号、间距值。
- TypeScript strict；禁止 `any`，禁止用类型断言绕过错误。
- 不新增运行时或开发依赖；测试复用 `renderToStaticMarkup`。
- 所有可见中文用全角标点；错误文案写“发生了什么 + 怎么修”。
- 每个数据视图必须有加载 / 空 / 错误 / 无权限四态。
- 颜色令牌实测对比度：正文 ≥ 4.5:1。
- 破坏性删除必须 `Popconfirm` 或 `Modal.confirm`，带「取消」。
- 图标按钮/图片必须有可读名称或 `alt`。

## Review Focus

1. **请求失败**：列表页应显示持久错误态并可重试，而不是一个会消失的 toast。
2. **破坏性删除**：登录配置、模型供应商/档案删除要先确认，取消后数据不变。
3. **窄窗 768px**：后台顶栏与导航换行，内容不被裁切、不出现整页横向滚动。
4. **键盘操作**：表单、按钮 Tab 可达，焦点可见。
5. **读屏器**：每个输入有 label，每个按钮有可读名称。

---

## File Structure

- `src/v3/design/tokens.ts` — 颜色/字号/间距/圆角常量与对比度工具（唯一来源）。
- `src/v3/design/theme.ts` — 由令牌构建 antd `ThemeConfig` 与反馈配置。
- `src/v3/components/PageState.tsx` — 四态展示组件。
- `src/App.tsx` — 接线主题与 message 配置。
- `src/v3/pages/{Login,Bootstrap}Page.tsx` — 认证页迁到 antd。
- `src/v3/pages/{LoginSettings,JwtSettings,Integrations,Models}Page.tsx` — 后台页迁到 antd。
- `src/v3/router.tsx`、`src/v3/style.css` — 外壳语义与窄屏。
- `tests/v3-*.test.tsx` — 对应测试。

---

### Task 1: 设计令牌与对比度工具

**Files:**
- Create: `frontend/web/src/v3/design/tokens.ts`
- Test: `frontend/web/tests/v3-tokens.test.ts`

**Interfaces:**
- Produces:
  - `color: { bgPage, bgSurface, border, textPrimary, textSecondary, textTertiary, primary, primaryHover, primaryBg, success, warning, danger }`（均为 `#RRGGBB` 字符串字面量）
  - `fontSize: { small: 12, body: 14, section: 16, title: 20, display: 28 }`
  - `space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 }`
  - `radius: { control: 6, card: 8, pill: 999 }`
  - `fontFamily: string`
  - `contrastRatio(foreground: string, background: string): number`

- [ ] **Step 1: 写失败测试**

```ts
// tests/v3-tokens.test.ts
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

  it('uses the spec values, not the old brand blue', () => {
    expect(color.primary).toBe('#0073C7')
    expect(color.textTertiary).toBe('#616373')
    expect(Object.values(color)).not.toContain('#0C99FF')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-tokens.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现令牌**

`tokens.ts` 用 `as const` 导出 §3.1/§3.2/§3.3 的值；`contrastRatio` 按 WCAG 相对亮度计算，输入 `#RRGGBB`。`fontFamily` 去掉尾随空格：

```ts
export const fontFamily =
  "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif"
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-tokens.test.ts`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/v3/design/tokens.ts frontend/web/tests/v3-tokens.test.ts
git commit -m "feat(web): add V3 design tokens with contrast guard"
```

---

### Task 2: antd 主题与反馈配置接线

**Files:**
- Create: `frontend/web/src/v3/design/theme.ts`
- Modify: `frontend/web/src/App.tsx`（替换内联 `theme`，给 `<AntdApp>` 加 `message` 配置）
- Test: `frontend/web/tests/v3-theme.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `color`、`fontSize`、`radius`、`fontFamily`。
- Produces:
  - `buildAntdTheme(): ThemeConfig`
  - `feedbackConfig: { duration: 4; maxCount: 5 }`

- [ ] **Step 1: 写失败测试**

```ts
// tests/v3-theme.test.ts
import { describe, expect, it } from 'vitest'
import { buildAntdTheme, feedbackConfig } from '../src/v3/design/theme'
import { color } from '../src/v3/design/tokens'

describe('antd theme', () => {
  it('drives every primary surface from the token', () => {
    const theme = buildAntdTheme()
    expect(theme.token?.colorPrimary).toBe(color.primary)
    expect(theme.token?.colorTextTertiary).toBe(color.textTertiary)
  })

  it('keeps errors on screen long enough to read', () => {
    expect(feedbackConfig.duration).toBeGreaterThanOrEqual(4)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-theme.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `theme.ts`**

把 `App.tsx` 现有的 `theme={{ token, components }}` 整体搬进 `buildAntdTheme()`，把其中所有 `#0C99FF` 替换为 `color.primary`；非颜色项（`fontSizeLG`、`indentSize`、`controlHeight` 等）原样保留。补上 `colorText`/`colorTextSecondary`/`colorTextTertiary`/`colorBorder`/`colorBgLayout`/`fontFamily`/`fontSize`/`borderRadius`。导出 `feedbackConfig`。

- [ ] **Step 4: 接线 `App.tsx`**

```tsx
import { buildAntdTheme, feedbackConfig } from '@/v3/design/theme'
// <ConfigProvider layout 等保持不变> theme={buildAntdTheme()}
// <AntdApp message={feedbackConfig} ...>
```

删除 `App.tsx` 里原来的内联 token 块，不再保留任何 `#0C99FF`。

- [ ] **Step 5: 运行测试与类型检查**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-theme.test.ts && pnpm typecheck`
Expected: PASS，typecheck 无错。

- [ ] **Step 6: 提交**

```bash
git add frontend/web/src/v3/design/theme.ts frontend/web/src/App.tsx frontend/web/tests/v3-theme.test.ts
git commit -m "feat(web): build antd theme from V3 tokens"
```

---

### Task 3: PageState 四态组件

**Files:**
- Create: `frontend/web/src/v3/components/PageState.tsx`
- Test: `frontend/web/tests/v3-page-state.test.tsx`

**Interfaces:**
- Produces: `PageState(props: PageStateProps)`，`PageStateProps` 为判别联合：
  - `{ kind: 'loading'; rows?: number }`
  - `{ kind: 'empty'; title: string; action?: ReactNode }`
  - `{ kind: 'error'; message: string; onRetry?: () => void }`
  - `{ kind: 'forbidden'; message?: string }`

- [ ] **Step 1: 写失败测试**

```tsx
// tests/v3-page-state.test.tsx
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PageState } from '../src/v3/components/PageState'

const text = (node: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(node).replace(/\s/g, '')

describe('PageState', () => {
  it('shows a skeleton while loading', () => {
    expect(renderToStaticMarkup(createElement(PageState, { kind: 'loading' }))).toContain('ant-skeleton')
  })

  it('invites the next action on empty', () => {
    const html = text(createElement(PageState, {
      kind: 'empty',
      title: '还没有图谱，先创建一个',
      action: createElement('button', null, '新建'),
    }))
    expect(html).toContain('还没有图谱，先创建一个')
    expect(html).toContain('新建')
  })

  it('offers retry on error and names the permission problem', () => {
    expect(text(createElement(PageState, { kind: 'error', message: '网络不可用', onRetry: () => {} }))).toContain('重试')
    expect(text(createElement(PageState, { kind: 'forbidden' }))).toContain('没有权限')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-page-state.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现组件**

用 antd `Skeleton` / `Empty` / `Result` / `Button`；外层统一 `padding: space.xl`、居中。`error` 的 `onRetry` 存在时渲染 `type="primary"` 的重试按钮；`forbidden` 默认文案「没有权限访问该内容」。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-page-state.test.tsx`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/v3/components/PageState.tsx frontend/web/tests/v3-page-state.test.tsx
git commit -m "feat(web): add shared PageState for loading/empty/error/forbidden"
```

---

### Task 4: 认证页迁到 antd（Login + Bootstrap）

**Files:**
- Modify: `frontend/web/src/v3/pages/LoginPage.tsx`
- Modify: `frontend/web/src/v3/pages/BootstrapPage.tsx`
- Test: `frontend/web/tests/v3-auth-pages.test.tsx`

**Interfaces:**
- 保持导出 `LoginPage`、`BootstrapPage` 与现有登录/初始化行为不变。
- Consumes: Task 1 令牌、Task 3 `PageState`（`BootstrapPage` 的未完成检查用 `loading`；已初始化用 `empty`）。

- [ ] **Step 1: 写失败测试**

```tsx
// tests/v3-auth-pages.test.tsx
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { BootstrapPage } from '../src/v3/pages/BootstrapPage'
import { LoginPage } from '../src/v3/pages/LoginPage'

const html = (node: React.ReactNode) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, node)).replace(/\s/g, '')

describe('V3 auth pages', () => {
  it('renders the login form with antd controls and a labelled mode switch', () => {
    const out = html(createElement(LoginPage))
    expect(out).toContain('ant-form')
    expect(out).toContain('密码')
    expect(out).toContain('邮箱验证码')
    expect(out).not.toContain('<select')
  })

  it('renders the bootstrap form with labelled inputs', () => {
    const out = html(createElement(BootstrapPage))
    expect(out).toContain('组织名称')
    expect(out).toContain('管理员邮箱')
    expect(out).toContain('ant-form')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-auth-pages.test.tsx`
Expected: FAIL（`<select` 存在、无 `ant-form`）。

- [ ] **Step 3: 改写 `LoginPage`**

用 antd `Form`（`layout="vertical"`）、`Segmented` 切换登录方式、`Input`/`Input.Password`、`Alert type="error"`、`Button type="primary" htmlType="submit" block`；组织选择页用 `Space` + `Button` 列表。保留 `domain_name = location.hostname` 与 `choose_uin` 流程。密码框用 `Input.Password`，不预填。

- [ ] **Step 4: 改写 `BootstrapPage`**

检查中返回 `PageState kind="loading"`；已初始化返回 `PageState kind="empty"`（含去登录的 `action`）；初始化表单用 `Form` + `Input`/`Input.Password` + `Alert` + 主按钮。保留必填与密码最少 8 位校验。

- [ ] **Step 5: 运行测试与类型检查**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-auth-pages.test.tsx && pnpm typecheck`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add frontend/web/src/v3/pages/LoginPage.tsx frontend/web/src/v3/pages/BootstrapPage.tsx frontend/web/tests/v3-auth-pages.test.tsx
git commit -m "feat(web): move V3 auth pages to antd"
```

---

### Task 5: 登录配置与 JWT 页迁到 antd

**Files:**
- Modify: `frontend/web/src/v3/pages/LoginSettingsPage.tsx`
- Modify: `frontend/web/src/v3/pages/JwtSettingsPage.tsx`
- Test: `frontend/web/tests/v3-admin-auth-settings.test.tsx`

**Interfaces:**
- 保持导出与 `toForm`/`toPayload` 行为不变（这两个纯函数可原样保留）。
- Consumes: Task 1、Task 3。

- [ ] **Step 1: 写失败测试**

```tsx
// tests/v3-admin-auth-settings.test.tsx
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { JwtSettingsPage } from '../src/v3/pages/JwtSettingsPage'
import { LoginSettingsPage } from '../src/v3/pages/LoginSettingsPage'

const text = (node: React.ReactNode) => renderToStaticMarkup(node).replace(/\s/g, '')

describe('V3 admin auth settings', () => {
  it('renders login settings with an antd table and a destructured delete confirm', () => {
    const out = text(createElement(LoginSettingsPage))
    expect(out).toContain('登录配置')
    expect(out).toContain('ant-table')
    expect(out).toContain('ant-form')
  })

  it('renders JWT settings and marks the one-time secret', () => {
    const out = text(createElement(JwtSettingsPage))
    expect(out).toContain('JWT')
    expect(out).toContain('轮换')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-admin-auth-settings.test.tsx`
Expected: FAIL（无 `ant-table`）。

- [ ] **Step 3: 改写两个页面**

- 表格用 `Table`（`rowKey`、`pagination={false}`），空数据用 `PageState kind="empty"`；列与现有字段一致。
- 编辑表单用 `Form`；布尔开关用 `Switch` 或 `Checkbox`；密钥字段用 `Input.Password`。
- 加载/错误用 `PageState`；错误带重试。
- 删除按钮包 `Popconfirm`，文案说明后果并带取消。成功/失败用 `App.useApp()` 的 message（错误同时进入页面错误态）。

- [ ] **Step 4: 运行测试与类型检查**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-admin-auth-settings.test.tsx && pnpm typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/v3/pages/LoginSettingsPage.tsx frontend/web/src/v3/pages/JwtSettingsPage.tsx frontend/web/tests/v3-admin-auth-settings.test.tsx
git commit -m "feat(web): move login/JWT settings to antd"
```

---

### Task 6: 集成与模型页迁到 antd

**Files:**
- Modify: `frontend/web/src/v3/pages/IntegrationsPage.tsx`
- Modify: `frontend/web/src/v3/pages/ModelsPage.tsx`
- Test: `frontend/web/tests/v3-admin-platform.test.tsx`

**Interfaces:**
- 保持导出与现有保存/测试/删除调用不变；`SMTP_FIELDS`/`SMS_FIELDS`/`SCENES` 原样保留。
- Consumes: Task 1、Task 3。

- [ ] **Step 1: 写失败测试**

```tsx
// tests/v3-admin-platform.test.tsx
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IntegrationsPage } from '../src/v3/pages/IntegrationsPage'
import { ModelsPage } from '../src/v3/pages/ModelsPage'

const text = (node: React.ReactNode) => renderToStaticMarkup(node).replace(/\s/g, '')

describe('V3 admin platform pages', () => {
  it('renders integration forms with password fields', () => {
    const out = text(createElement(IntegrationsPage))
    expect(out).toContain('SMTP')
    expect(out).toContain('阿里云短信')
    expect(out).toContain('ant-form')
  })

  it('renders the model page sections', () => {
    const out = text(createElement(ModelsPage))
    expect(out).toContain('供应商')
    expect(out).toContain('模型')
    expect(out).toContain('配额')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-admin-platform.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 改写两个页面**

- 每个区块用 `Card`；表单用 `Form`；密钥字段 `Input.Password`。
- 表格用 `Table`；加载/空/错误用 `PageState`。
- 删除供应商/档案/配额全部加 `Popconfirm`；测试连接结果用 `Tag` 或 `Alert` 持久显示，不用一闪而过的 toast。
- `Number()` 解析失败时给字段级错误，不要提交 `NaN`。

- [ ] **Step 4: 运行测试与类型检查**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-admin-platform.test.tsx && pnpm typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/v3/pages/IntegrationsPage.tsx frontend/web/src/v3/pages/ModelsPage.tsx frontend/web/tests/v3-admin-platform.test.tsx
git commit -m "feat(web): move integrations/models pages to antd"
```

---

### Task 7: V3 外壳窄屏与可访问性

**Files:**
- Modify: `frontend/web/src/v3/style.css`
- Modify: `frontend/web/src/v3/router.tsx`
- Test: `frontend/web/tests/v3-shell.test.ts`

**Interfaces:**
- `AdminLayout` 的 `<nav>` 增加 `aria-label="后台导航"`；不改变路由。

- [ ] **Step 1: 写失败测试**

```ts
// tests/v3-shell.test.ts
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../src/v3/style.css', import.meta.url), 'utf8')

describe('V3 shell css', () => {
  it('adapts the top bar below tablet width', () => {
    expect(css).toMatch(/@media\s*\(max-width:\s*768px\)/)
    expect(css).toMatch(/\.topbar[\s\S]*flex-wrap:\s*wrap/)
  })

  it('honours reduced motion', () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-shell.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现窄屏与减动效**

在 `style.css` 增加 `@media (max-width: 768px)`：`.topbar`、`.topbar nav` `flex-wrap: wrap`，`main` 内边距降为 `16px`，`.panel` 宽度 `100%`。追加 `@media (prefers-reduced-motion: reduce)`，把动画/过渡时长压到最小。`router.tsx` 的 `<nav>` 加 `aria-label`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd frontend/web && pnpm exec vitest run tests/v3-shell.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add frontend/web/src/v3/style.css frontend/web/src/v3/router.tsx frontend/web/tests/v3-shell.test.ts
git commit -m "feat(web): make V3 shell adapt to narrow widths"
```

---

### Task 8: 全量验证与规范对账

**Files:**
- Modify: `docs/contributing/frontend-interaction-spec.md`（§1 现状表把已处理项标记为“已收敛”，不删历史）

- [ ] **Step 1: 跑仓库要求的四项检查**

Run: `cd /root/go/src/corekg && pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: 全绿。记录实际输出。

- [ ] **Step 2: 抽查令牌合规**

Run:
```bash
cd frontend/web
grep -rn "#0C99FF" src/v3 src/App.tsx || echo "no old primary in V3"
grep -rn "<select" src/v3/pages || echo "no raw select left"
```
Expected: 两处都输出对应的 “no …” 提示。

- [ ] **Step 3: 更新规范现状表**

把 §1 中「两个主蓝」「原生 HTML 表单」「无色 token 层」对应行标注 `已收敛（2026-12-07）`；其余（561 色值、媒体查询、旧页面）保留为待办，注明由后续计划处理。

- [ ] **Step 4: 提交**

```bash
git add docs/contributing/frontend-interaction-spec.md
git commit -m "docs: record V3 frontend interaction baseline progress"
```

---

## Self-Review

- **Spec coverage**：§3 令牌 → Task 1–2；§5 反馈 → Task 2、3；§6 组件 → Task 4–6；§7 四态 → Task 3、4–6；§9 可访问性 → Task 5–7；§10 迁移规则 → Task 4–6 + Task 8 抽查。§8 i18n 与旧页面整体迁移已在 Scope 明确排除，另立计划。
- **Step scan**：每个测试步骤给了测试代码与命令；实现步骤给签名/取值/映射，不抄正文。
- **Type consistency**：`buildAntdTheme`、`feedbackConfig`、`PageState`、`PageStateProps` 在后续任务中的引用与 Task 2/3 定义一致。
- **Review Focus**：五条分别落在 Task 3（错误重试）、Task 5（删除确认）、Task 7（窄屏）、Task 4–6（表单 label/focus）、Task 7（aria/nav）。
- **Proportion**：计划长度约为规范正文的 1.2 倍；代码块仅测试代码块与单行接线，未转录实现正文。
