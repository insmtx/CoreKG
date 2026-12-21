# Pimcore Studio UI 迁移计划 4（批次 A）：共享组件与旧全局样式

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 清理 `frontend/web/src/components/**`（非自定义可视化组件）与 `frontend/web/src/styles/**` 中的硬编码十六进制/rgb 色值，统一到 Pimcore token 与 antd 语义，保持组件接口、业务行为与测试语义不变。

**Architecture:** 只改表现层：class/颜色变量/antd 控件语义，不改 props、事件回调、状态接口与数据逻辑。自定义可视化组件（`Neo4jGraph`、`ForestGraph`、`PDFViewer`、`grid-layout`、`SheetViewer`、`MediaViewer`）留给下一批次。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + SCSS + TypeScript + Vitest

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 保持组件 props/导出/事件回调/API/i18n 与行为不变。
- 不新增依赖；不新增硬编码 hex/rgb；图表/品牌色如确需保留集中到 token 并在交付说明列明。
- 图标按钮补 `aria-label`；可点击非按钮元素改 antd `Button` 或原生可访问按钮；不破坏既有测试 DOM 语义。
- 不改 `src/pages/**`、`src/v3/**`、locale JSON。

## Task 1: 共享组件与全局样式

**Files:**
- `frontend/web/src/components/**`（除 `Neo4jGraph/**`、`ForestGraph/**`、`PDFViewer/**`、`grid-layout/**`、`SheetViewer/**`、`MediaViewer/**`）
- `frontend/web/src/styles/**`

- [ ] **Step 1:** 将 `common/**`、`dialog/**`、`Layout/**`、`PersonnelTree/**`、`Summary/**`、`ItemCard/**`、`form/**` 中的 hex/rgb 与 Tailwind 灰阶色替换为 `var(--color-*)` token 或 antd 语义。
- [ ] **Step 2:** 将 `src/styles/**` 中硬编码颜色替换为 CSS 变量（保持选择器与 `!important` 行为），不删除现有样式规则。
- [ ] **Step 3:** 图标按钮/可点击非按钮元素补可访问性；避免无关结构重构。
- [ ] **Step 4:** 运行 `pnpm --dir frontend/web exec vitest run tests/namespace-ui.test.tsx tests/settings-shell.test.tsx` 与 `pnpm --dir frontend/web lint`。

## Task 2: 验证与提交

- [ ] **Step 1:** 扫描范围确认无残留 hex/rgb（SVG/组件内联 SVG 视觉资产与确需保留项需说明）。
- [ ] **Step 2:** `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test && pnpm --filter @corekg/web build`。
- [ ] **Step 3:** 提交：`git add -A frontend/web docs/superpowers && git commit -m "feat(web): migrate shared components and styles to Pimcore tokens"`。
