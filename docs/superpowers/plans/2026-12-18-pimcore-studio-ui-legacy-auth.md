# Pimcore Studio UI 迁移计划 3（批次 A）：认证、邀请与公告等旧页面

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将旧路由可达的认证、邀请、版本、公告与相关页面从旧 hex 样式迁到 Pimcore Studio token（CSS 变量）与 antd 控件，保持既有行为、接口调用与 i18n 文案不变。

**Architecture:** 不改路由与 API；只替换页面内部样式、布局与控件。颜色统一使用 `var(--color-*)`（`bg-page`/`bg-surface`/`border`/`text-primary`/`text-secondary`/`text-tertiary`/`primary`/`primary-hover`/`primary-bg`/`success`/`warning`/`danger`）或 antd 语义，不新增硬编码 hex/rgb。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + TypeScript + Vitest

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 保持现有路由、API 调用、权限判断、i18n key/文案与业务行为不变；不修无关 bug。
- 不新增依赖；不新增硬编码 hex/rgb；不删除死代码（除明确无引用且本批次范围外的模块不动）。
- 弹层沿用 antd Modal/Form/Button；可点击非按钮元素改为按钮或补键盘可达性；窄屏不溢出。
- 不改动 `src/components/**` 共享组件（留给后续批次），只改下列范围内的页面。

## Task 1: 登录与回调页面

**Files:**
- `frontend/web/src/pages/other/login/**`（`index.tsx`、`PasswordLogin.tsx`、`WechatLogin.tsx`、`ChooseUin.tsx`、`CreateCompany.tsx`、`components/*`）
- `frontend/web/src/pages/other/callback/index.tsx`
- `frontend/web/src/pages/other/cli-authorize/index.tsx`
- `frontend/web/src/pages/other/dotpen-web/index.tsx`
- `frontend/web/src/pages/other/test.tsx`
- `frontend/web/src/pages/other/register/index.tsx`

- [ ] **Step 1:** 替换 `ForgotPasswordModal.tsx`、`PasswordChangeReminderModal.tsx`、`PasswordModalForLogin.tsx`、`ChooseUin.tsx` 中的硬编码颜色/灰色 Tailwind 色为 token 或 antd 语义，保留原有文案与交互。
- [ ] **Step 2:** 检查登录主页面与子步骤的按钮/链接（如“忘记密码”改为 antd Button type="link" 或可访问按钮），保持 i18n 与回调行为。
- [ ] **Step 3:** 检查 callback/cli-authorize 页面的硬编码与外层容器样式，统一 token 背景/卡片。

## Task 2: 授权、邀请、版本、全局与公告页面

**Files:**
- `frontend/web/src/pages/auth/**`
- `frontend/web/src/pages/invite/**`
- `frontend/web/src/pages/version/**`
- `frontend/web/src/pages/global/index.tsx`
- `frontend/web/src/pages/app/announcement/**`
- `frontend/web/src/pages/app/studios/index.tsx`

- [ ] **Step 1:** 替换 `auth/applyAuth.tsx`、`auth/showInfo.tsx`、`auth/EditableAvatar/styles.module.scss` 中硬编码颜色为 token/antd 组件，保持授权轮询与展示行为。
- [ ] **Step 2:** 统一 `invite/**` 的容器/卡片为 token 与 antd 卡片布局，保留邀请码登录、微信登录与密码登录逻辑。
- [ ] **Step 3:** 替换 `version/**`、`global/index.tsx`、`app/announcement/**` 中硬编码颜色与旧容器样式为 token/antd；保留流式问答、公告渲染与表单提交行为。

## Task 3: 范围校验与验证

- [ ] **Step 1:** 范围扫描确认以下目录无新增/残留 hex 与 rgb：  
  `src/pages/other/login src/pages/other/callback src/pages/other/cli-authorize src/pages/other/dotpen-web src/pages/other/test.tsx src/pages/other/register src/pages/auth src/pages/invite src/pages/version src/pages/global src/pages/app/announcement src/pages/app/studios`  
  （Markdown 内容中的 SVG/图片资源、第三方覆盖除外，需在交付说明列明保留项。）
- [ ] **Step 2:** `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test && pnpm --filter @corekg/web build`
- [ ] **Step 3:** 提交：`git add -A frontend/web docs/superpowers && git commit -m "feat(web): migrate legacy auth pages to Pimcore styling"`。
