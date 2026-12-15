# 快速构建图谱 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在图谱详情页实现模板起步、批量粘贴/CSV 录入、画布编辑与抽取审核抽屉，并补齐 PATCH 节点/关系、审核筛选/证据、公开 ID 撤销接口。

**Architecture:** 后端按现有 semantic/curation 分层扩展：semantic 增加节点/关系原地更新与 PATCH 路由；curation 扩展审核列表筛选/证据并在 `deprecate` 使用公开 ID。前端详情页改为“画布 + 检查器 + 审核抽屉”，表格视图保留；导入、解析与画布交互均复用现有 API 客户端，不新增后端批量接口，不改 `GraphListPage` / `GraphEditPage`。

**Tech Stack:** TypeScript strict、Fastify、Zod、Kysely、Vitest、React、Ant Design、SVG。

**Spec:** `docs/superpowers/specs/2026-12-15-graph-quick-build-design.md`

## Global Constraints

- 新代码遵守 Singer 分层：`interfaces → application → domain`；不新增基础设施通道。
- 接口边界只使用公开 ID；节点/关系响应不返回内部数字 `id` 或 `target_id`。
- 不修改 `frontend/web/src/v3/pages/graph/GraphListPage.tsx` 与 `GraphEditPage.tsx`（与并行会话隔离）。
- 编辑节点/关系原地更新 `version + 1`，不写发布记录；`properties` 整体替换。
- 模板 P0 仅使用 V3 现有空白/供应链两份定义。
- 后端测试不依赖真实中间件（集成测试改动保持可跳过）。
- 完成后必须通过 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`。

## Review Focus

- PATCH 改名与同类型已有节点重名：返回 409，不静默改挂。
- PATCH 关系时 `valid_to <= valid_from` 或类型与起终点类不匹配：返回 400，不写库。
- 审核筛选 `limit > 200` 或非法 target_type / 置信度：返回 400；默认 limit 100。
- 候选证据批量查询只返回同 org/space 的 active 证据，且不含内部数字 ID。
- `deprecate` 传入不存在或跨图谱的 `target_public_id`：返回 404，不写发布记录。
- 批量导入超过 200 行、未知类型、CSV 带引号逗号：预览给出错误且不阻塞其他行。

---

### Task 1: Semantic 节点/关系 PATCH

**Files:**
- Modify: `packages/modules/semantic/src/application/ports.ts`
- Modify: `packages/modules/semantic/src/application/entity-service.ts`
- Modify: `packages/modules/semantic/src/application/relation-service.ts`
- Modify: `packages/modules/semantic/src/infrastructure/postgres-entity.repository.ts`
- Modify: `packages/modules/semantic/src/infrastructure/postgres-relation.repository.ts`
- Modify: `packages/modules/semantic/src/interfaces/schemas.ts`
- Modify: `packages/modules/semantic/src/interfaces/graph.routes.ts`
- Test: `packages/modules/semantic/tests/entity-service.test.ts`, `relation-service.test.ts`

**Interfaces:**
- Produces: `EntityService.update(input: { orgId, spaceId, publicId, name?, properties? }): Promise<Entity>`；`RelationService.update(input: { orgId, spaceId, publicId, relationTypeId?, properties?, validFrom?, validTo? }): Promise<Relation>`；`PATCH /v3/graphs/:id/nodes/:nodeId`、`PATCH /v3/graphs/:id/relations/:relationId`。

- [ ] 写服务层失败测试：改名成功 `version+1`；改名撞同类型其他节点 409；关系改类型/有效期校验与非法时间窗 400。
- [ ] 实现 repository `update` / relation `findByPublicId`、service update、Zod `updateNodeBody` / `updateGraphRelationBody` 与两条 PATCH 路由。
- [ ] 跑 `pnpm --filter @corekg/semantic test` 通过后提交。

### Task 2: Curation 审核筛选/证据与公开 ID 撤销

**Files:**
- Modify: `packages/modules/curation/src/application/ports.ts`
- Modify: `packages/modules/curation/src/application/curation-service.ts`
- Modify: `packages/modules/curation/src/interfaces/curation.routes.ts`
- Modify: `packages/modules/curation/src/interfaces/serializers.ts`
- Modify: `packages/modules/extraction/src/infrastructure/postgres-extraction.repository.ts`
- Modify: `packages/modules/extraction/src/infrastructure/review-candidate-store.ts`
- Modify: `packages/modules/semantic/src/infrastructure/graph-publication.writer.ts`
- Test: `packages/modules/curation/tests/curation-service.test.ts`、`curation.integration.test.ts`

**Interfaces:**
- Produces: `GET /v3/graphs/:id/reviews?target_type=&min_confidence=&max_confidence=&limit=` 返回 `{ items: [{ public_id, target_type, payload, confidence, status, evidence: [{ public_id, content, page, document_id }] }] }`；`POST /v3/graphs/:id/deprecate` body `{ target_type, target_public_id, reason? }`。

- [ ] 写失败测试：listReviews 透传筛选与 limit；deprecate 使用 targetPublicId 并在 writer 返回 targetId 后写发布记录。
- [ ] 实现候选筛选 SQL、证据批量查询（只同 org/space active，join 文档 public_id）、serializer 改 `evidence`、deprecate 契约解析与 writer 按 public_id 查找。
- [ ] 更新集成测试调用签名；跑 curation/semantic 测试通过后提交。

### Task 3: 前端 API 与导入解析

**Files:**
- Modify: `frontend/web/src/api/v3/domains/graph.ts`
- Create: `frontend/web/src/v3/pages/graph/importParser.ts`
- Create: `frontend/web/src/v3/pages/graph/templates.ts`
- Test: `frontend/web/tests/v3-graph-import.test.ts`

**Interfaces:**
- Produces: `listReviews(graphId, filters?)`、`deprecate(graphId, { target_type, target_public_id, reason? })`、`updateNode`、`updateRelation`、`ReviewEvidence`；`parseImportInput`、`buildImportPlan`；`V3_GRAPH_TEMPLATES`。

- [ ] 写解析测试：三元组 `甲 -[任职]-> 乙`、CSV 引号逗号、空行、错误行、>200 行、已有节点复用/未知类型映射。
- [ ] 实现 API 类型/函数、解析器与模板常量，跑 `pnpm --filter @corekg/web test -- v3-graph-import` 通过后提交。

### Task 4: 画布 + 检查器 + 详情页布局

**Files:**
- Modify: `frontend/web/src/v3/pages/graph/GraphCanvas.tsx`
- Create: `frontend/web/src/v3/pages/graph/GraphInspector.tsx`
- Modify: `frontend/web/src/v3/pages/graph/GraphDetailPage.tsx`

**Interfaces:**
- Produces: 默认画布视图、右侧检查器（选中节点/关系查看、编辑、移除）、空态模板起步与入口按钮、表格视图切换。

- [ ] 实现可拖拽节点、拖线建关系、双击空白建节点、双击节点展开邻居的画布；实现检查器 PATCH/撤销。
- [ ] 重排详情页：画布 + 检查器 + 审核抽屉按钮；空态模板/快速添加/文档抽取/手工新建。
- [ ] 跑前端 typecheck/lint 相关检查后提交。

### Task 5: 批量录入弹窗与审核抽屉

**Files:**
- Create: `frontend/web/src/v3/pages/graph/QuickImportModal.tsx`
- Modify: `frontend/web/src/v3/pages/graph/ReviewPanel.tsx`
- Test: `frontend/web/tests/v3-graph-review.test.tsx`（如可行）

**Interfaces:**
- Produces: 文本/CSV 粘贴预览与并发 4 导入；审核抽屉筛选、证据原文、批量通过/拒绝、`J/K/A/R` 快捷键。

- [ ] 实现导入弹窗（类型映射、预览状态、进度与失败清单）。
- [ ] 改造审核面板为抽屉内容并加入筛选/证据/快捷键/批量拒绝。
- [ ] 跑前端测试、lint、typecheck 通过后提交。

### Task 6: 全量检查与收尾

- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 全过。
- [ ] 检查 git diff 未触碰 `GraphListPage.tsx`、`GraphEditPage.tsx`。
- [ ] 主工作区合并本分支并解决 spec 副本冲突。
