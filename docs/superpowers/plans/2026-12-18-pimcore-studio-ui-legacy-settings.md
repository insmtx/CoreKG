# Pimcore Studio UI 迁移计划 3（批次 B）：设置、个人中心、组织与成员页面

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `/settings/*` 路由可达的设置、个人中心、组织与成员管理页面从旧 hex/旧原生样式迁到 Pimcore Studio token 与 antd 控件，保持既有 API、权限、i18n 与业务行为不变。

**Architecture:** 不新增依赖、不改路由与接口；只替换页面与页面私有组件/样式模块中的硬编码颜色、旧容器布局和可访问性问题。颜色统一使用 `var(--color-*)` 或 antd 语义。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + TypeScript + Vitest

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 保持现有路由、API 调用、权限判断、i18n key/文案与业务行为不变；不修无关 bug。
- 不新增依赖；不新增硬编码 hex/rgb。
- 不改 `src/components/**` 共享组件与 `src/v3/**`；只改下列范围内页面与私有组件。
- 弹层沿用 antd Modal/Form/Button；图标按钮有 `aria-label`；破坏性操作有确认；窄屏不溢出。

## Task 1: settings 页面组

**Files:**
- `frontend/web/src/pages/settings/index.tsx`、`settings/components/**`、`settings/AccountBindings/**`、`settings/IndustryTerm/**`、`settings/model/**`、`settings/order-management/**`、`settings/Synonym/**`、`settings/Tag/**`、`settings/TagGroup/**`、`settings/MyLikes/**`、`settings/MyCollections/**`（仅路由可达页面，优先处理含硬编码颜色文件）

- [ ] **Step 1:** 将列表/弹层容器背景、边框、文字与状态色替换为 `var(--color-*)`，状态标签使用 antd `Tag`/token。
- [ ] **Step 2:** 将可点击 `div/span` 改为 antd `Button` 或补全键盘/角色；保留原有 i18n 文案与交互逻辑。
- [ ] **Step 3:** 移除私有 `.scss` 中硬编码颜色，保留布局规则。

## Task 2: profile / organization / personnel 页面组

**Files:**
- `frontend/web/src/pages/profile/**`
- `frontend/web/src/pages/organization/**`
- `frontend/web/src/pages/personnel/**`

- [ ] **Step 1:** 替换个人中心、API Key、用量/购买弹层、组织信息与成员管理页面中的 hex/rgb 为 token 或 antd 语义；保留原有表单、上传、权限与接口调用。
- [ ] **Step 2:** 私有 `.scss/.css` 中的硬编码颜色替换为 token 变量；检查窄屏布局。
- [ ] **Step 3:** 检查图标按钮与可点击元素可访问性，避免破坏已有测试。

## Task 3: 范围校验与验证

- [ ] **Step 1:** 扫描 `src/pages/settings src/pages/profile src/pages/organization src/pages/personnel` 无残留 hex/rgb（图片/SVG 与第三方覆盖除外需说明）。
- [ ] **Step 2:** `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test && pnpm --filter @corekg/web build`
- [ ] **Step 3:** 提交（与前一批次分开提交）：`git add -A frontend/web docs/superpowers && git commit -m "feat(web): migrate legacy settings pages to Pimcore styling"`。
