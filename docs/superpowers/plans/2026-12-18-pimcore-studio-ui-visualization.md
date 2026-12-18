# Pimcore Studio UI 迁移计划 4（批次 B）：自定义可视化组件

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `Neo4jGraph`、`ForestGraph`、`PDFViewer`、`grid-layout`、`SheetViewer`、`MediaViewer` 的内部工具栏、面板、按钮、弹层与界面配色迁到 Pimcore token/antd 风格；保留核心渲染、布局、预览与业务逻辑。

**Architecture:** 只改表现层与交互外壳。图数据分类色板/画布渲染色可集中保留并注释，不改数据结构、事件回调与渲染接口。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + SCSS + TypeScript + Vitest

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 保留原有核心渲染/预览/拖拽/缩放/数据加载逻辑与对外 API。
- 不新增依赖；UI chrome 不新增硬编码 hex/rgb；图表分类色板如保留需集中定义并注释。
- 图标按钮补 `aria-label`；弹层/按钮使用 antd 语义与 token。
- 不改 `src/pages/**`、`src/v3/**`、`src/components` 其他目录与 locale JSON。

## Task 1: 可视化组件

**Files:**
- `frontend/web/src/components/Neo4jGraph/**`
- `frontend/web/src/components/ForestGraph/**`
- `frontend/web/src/components/PDFViewer/**`
- `frontend/web/src/components/grid-layout/**`
- `frontend/web/src/components/SheetViewer/**`
- `frontend/web/src/components/MediaViewer/**`

- [ ] **Step 1:** 将界面 chrome（工具条/面板/按钮/弹层/文字/边框/背景）的 hex/rgb 替换为 `var(--color-*)` 或 antd 语义；图分类色板集中到命名常量并加注释。
- [ ] **Step 2:** 检查内部按钮/可点击元素的 antd 化与 `aria-label`，不改变渲染接口与事件回调。
- [ ] **Step 3:** 扫描范围确认仅剩已注释的集中色板/第三方渲染例外，并在交付说明列明。

## Task 2: 验证与提交

- [ ] **Step 1:** `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test && pnpm --filter @corekg/web build`。
- [ ] **Step 2:** 提交：`git add -A frontend/web docs/superpowers && git commit -m "feat(web): restyle visualization components with Pimcore tokens"`。
