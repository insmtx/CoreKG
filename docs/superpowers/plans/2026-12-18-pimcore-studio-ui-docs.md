# Pimcore Studio UI 迁移计划 3（批次 D）：文档/知识库页面

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将旧路由可达的 `src/pages/app/docs/**`（文档列表/详情/CAD/DB/Excel/QA 等知识库页面）从旧 hex 样式迁到 Pimcore token 与 antd 风格，保持行为、API、i18n 不变。

**Architecture:** 只改页面及其私有组件/样式的表现层；颜色统一使用现有 `var(--color-*)` 变量或 antd 语义。表格/预览/图谱等核心逻辑不动。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + TypeScript + Vitest

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 保持现有路由、API 调用、权限判断、i18n key/文案与业务流程不变；不修无关 bug。
- 不新增依赖；不新增硬编码 hex/rgb；视觉资产（SVG/图片/图表分类色）保留需说明。
- 不改 `src/components/**`、`src/v3/**`、其他 `src/pages` 目录与 locale JSON。
- 图标按钮有 `aria-label`；可点击非按钮元素改 antd Button 或可访问按钮；窄屏不溢出。

## Task 1: 文档页面组

**Files:** `frontend/web/src/pages/app/docs/**`

- [ ] **Step 1:** 扫描并替换范围内硬编码 hex/rgb 与 Tailwind 灰阶/彩色类为 `var(--color-*)` token 或 antd 语义。
- [ ] **Step 2:** 检查可点击元素与图标按钮可访问性，修复明确缺口但不重构核心逻辑。

## Task 2: 验证与提交

- [ ] **Step 1:** 扫描 `src/pages/app/docs` 确认无残留 hex/rgb（保留项需列明）。
- [ ] **Step 2:** `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test && pnpm --filter @corekg/web build`。
- [ ] **Step 3:** 提交：`git add -A frontend/web docs/superpowers && git commit -m "feat(web): migrate legacy docs pages to Pimcore styling"`。
