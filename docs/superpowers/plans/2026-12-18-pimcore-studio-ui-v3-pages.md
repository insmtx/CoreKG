# Pimcore Studio UI 迁移计划 2：V3 页面与认证/管理页面（阶段 2）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 核对并收口 `frontend/web/src/v3/**` 页面，使 V3 命名空间页面与认证/管理页面完全符合 Pimcore Studio 风格：无硬编码色值、使用 antd 控件与统一 token/class、图标按钮可访问、窄屏可用，行为与测试语义不变。

**Architecture:** V3 页面在前序提交中已完成 token 化（全目录已无硬编码 hex）；本轮只替换残留的原生表单控件为 antd 等价物，并审计可访问性与响应式缺口，不重构业务逻辑、不改 API/权限/i18n。

**Tech Stack:** React 18 + antd 5 + Tailwind 4 + TypeScript + Vitest + jsdom

**Spec:** `docs/superpowers/specs/2026-12-18-pimcore-studio-ui-design.md`

## Global Constraints

- 保持现有路由、API 调用、权限判断、i18n key 与业务行为不变。
- 不新增第三方 UI/样式依赖；禁止新增硬编码十六进制色值。
- 图标按钮必须有 `aria-label`；破坏性操作保持确认；保留测试依赖的 `aria-label` 与可查询结构。
- 全部检查：`pnpm --filter @corekg/web typecheck`、`lint`、`test`、`build`。

## Task 1: V3 残留原生表单控件替换为 antd

**Files:**
- `frontend/web/src/v3/pages/graph/QuickImportModal.tsx`
- `frontend/web/src/v3/pages/namespace/ExcelPage.tsx`
- `frontend/web/src/v3/pages/namespace/QaPage.tsx`
- `frontend/web/src/v3/pages/namespace/DocumentsPage.tsx`

- [ ] **Step 1:** 将 `QuickImportModal.tsx` 的文件选择标签与 `<textarea>` 替换为 antd `Button`/`Upload`（或按钮触发文件选择）与 `Input.TextArea`，保留解析与清空行为。
- [ ] **Step 2:** 将 `ExcelPage.tsx` 的 `<textarea>` 替换为 `Input.TextArea`，保留 `aria-label`、`rows`、`maxLength`、样式与提交逻辑。
- [ ] **Step 3:** 将 `QaPage.tsx` 的可见原生文件输入改为 antd `Upload`（不自动上传），保留测试可定位的 `input[type="file"]` 与导入/解析/预览流程。
- [ ] **Step 4:** 将 `DocumentsPage.tsx` 抽屉内的版本文件输入改为 antd `Upload` + `Button`（或保留隐藏输入并由 antd 按钮触发），保留 `aria-label="选择新版本文件"` 与测试行为。
- [ ] **Step 5:** 运行相关测试：`pnpm --dir frontend/web exec vitest run tests/excel-page.test.tsx tests/qa-page.test.tsx tests/documents-page.test.tsx`。

## Task 2: V3 页面可访问性与规范审计

**Files:** `frontend/web/src/v3/**`

- [ ] **Step 1:** 扫描 `src/v3`：确认除 `src/v3/design/tokens.ts` 外无硬编码 hex/rgb；确认无裸露的原生 `input`/`textarea`/`select` 表单控件（隐藏文件输入除外）。
- [ ] **Step 2:** 检查仅图标按钮是否带 `aria-label`；检查 V3 认证/管理页面（`LoginPage`、`BootstrapPage`、`LoginSettingsPage`、`JwtSettingsPage`、`IntegrationsPage`、`ModelsPage`）与命名空间页面的响应式样式与状态呈现，修复发现的明确缺口，不做无关重构。
- [ ] **Step 3:** 运行 `pnpm --dir frontend/web lint` 确认无新增错误。

## Task 3: 验证与提交

- [ ] **Step 1:** `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web lint && pnpm --filter @corekg/web test && pnpm --filter @corekg/web build`
- [ ] **Step 2:** 提交：`git add -A frontend/web docs/superpowers && git commit -m "feat(web): finish Pimcore styling for V3 pages"`。
