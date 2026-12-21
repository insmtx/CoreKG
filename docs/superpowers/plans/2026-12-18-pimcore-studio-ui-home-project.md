# Pimcore Studio UI 迁移计划 3（批次 C）：旧首页与项目聊天页面

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将旧路由可达的 `src/pages/app/home/**`（检索/问答首页、GlobalHome）与 `src/pages/project/**`（项目对话/图谱/知识/引用）页面从旧 hex 样式迁到 Pimcore token 与 antd 风格，保持行为、API、i18n 不变。

**Architecture:** 只改页面内部样式/token 与明确可访问性缺口；不改路由、状态逻辑、接口调用与流式对话行为。颜色统一使用现有 `var(--color-*)` 变量或 antd 语义。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + TypeScript + Vitest

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 保持现有路由、API 调用、权限判断、i18n key/文案与业务流程不变；不修无关 bug。
- 不新增依赖；不新增硬编码 hex/rgb；视觉资产（SVG/图片/图表分类色）保留需说明。
- 不改 `src/components/**`、`src/v3/**`、`src/pages/app/docs/**`、`src/pages/settings|profile|organization|personnel/**` 与 locale JSON。
- 图标按钮有 `aria-label`；可点击非按钮元素改 antd Button 或可访问按钮；窄屏不溢出。

## Task 1: 旧首页页面组

**Files:** `frontend/web/src/pages/app/home/**`

- [ ] **Step 1:** 将硬编码 hex/rgb 与 Tailwind 灰阶/彩色类替换为 `var(--color-*)` token 或 antd 语义；保留布局与交互。
- [ ] **Step 2:** 检查可点击元素与图标按钮可访问性，修复明确缺口但不重构。

## Task 2: 项目聊天页面组

**Files:** `frontend/web/src/pages/project/**`

- [ ] **Step 1:** 将硬编码 hex/rgb 与 Tailwind 灰阶/彩色类替换为 token 或 antd 语义；保留图表/图谱渲染逻辑与数据。
- [ ] **Step 2:** 检查可点击元素与图标按钮可访问性，修复明确缺口但不重构。

## Task 3: 验证与提交

- [ ] **Step 1:** 扫描 `src/pages/app/home src/pages/project` 确认无残留 hex/rgb（保留项需列明）。
- [ ] **Step 2:** `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test && pnpm --filter @corekg/web build`。
- [ ] **Step 3:** 提交：`git add -A frontend/web docs/superpowers && git commit -m "feat(web): migrate legacy home and project pages to Pimcore styling"`。
