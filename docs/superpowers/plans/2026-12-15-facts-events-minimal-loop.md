# Facts / Events 最小闭环 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 fact / event 候选走完“抽取候选 → 人工审核 → 发布/撤销 → 证据绑定 → 冲突检测 → space ACL”的最小闭环。

**Architecture:** 抽取模块新增 fact/event 候选 payload 与输出解析；curation 继续作为审核/发布入口，通过 semantic 的 publication writer 写入 `facts/fact_values/events`、绑定 `evidence_links` 并做事实冲突检测；semantic 提供 `GET /v3/facts/conflicts`，直接图谱路由统一补 space ACL。

**Tech Stack:** TypeScript、Fastify、Kysely、PostgreSQL、Zod、Vitest。

**Spec:** `docs/design/V3_3.2_事实与事件.md`、`docs/design/V3_3.4_抽取.md`、`docs/design/V3_3.6_发布与审核.md`

## Global Constraints

- V2 只读；不改生成文件；迁移之外只增不改。
- 业务逻辑在 `packages/modules/*`，`backend/*` 只装配。
- 依赖方向 `interfaces → application → domain`；模块外部只从包入口导入。
- 所有返回知识的接口做 space ACL；域服务签名不接受 `public_id`。
- 每条发布事实/事件绑定候选 `evidence_ids` 到 `evidence_links`。
- TypeScript strict，不用 `any`。

## Review Focus

- 跨 space / 跨 org 的 fact/event 发布与读取必须被 ACL 拒绝或 404。
- 发布与已有事实有效期重叠且值不同时必须标 `conflicted`，旧事实不变。
- 时间值经 JSONB 往返后仍是同一时刻；无效有效期/值必须 400/409 而非写坏数据。
- 重复 approve 已接受候选保持幂等，不重复写发布记录/证据链接。
- `/v3/facts/conflicts` 不能吞掉 `/v3/facts` 或泄露不可见空间。

---

### Task 1: 直接路由 space ACL

**Files:**
- Modify: `packages/modules/semantic/src/interfaces/{entity,relation,fact,event,resolution}.routes.ts`
- Modify: `packages/modules/semantic/src/module.ts`
- Test: `packages/modules/semantic/tests/routes.test.ts`

**Interfaces:**
- Consumes: `Authorizer.require({ principal, action, resourceType: "space", resourceId, spaceId })`
- Produces: 路由 deps 增加 `authorizer: Authorizer`，POST 需要 `write`，GET 需要 `read`。

- [x] **Step 1:** 路由测试注入 authorizer stub，增加“无空间权限返回 403”用例。
- [x] **Step 2:** 各直接路由解析 spaceId 后调用 `authorizer.require`；resolution 先取资源所属 space 再校验。
- [x] **Step 3:** 运行 `pnpm --filter @corekg/semantic test` 与 typecheck。

### Task 2: 事实冲突仓储与 `GET /v3/facts/conflicts`

**Files:**
- Modify: `packages/modules/semantic/src/application/ports.ts`
- Modify: `packages/modules/semantic/src/application/fact-service.ts`
- Modify: `packages/modules/semantic/src/infrastructure/postgres-fact.repository.ts`
- Modify: `packages/modules/semantic/src/interfaces/fact.routes.ts`
- Modify: `packages/modules/semantic/src/interfaces/serializers.ts`
- Test: `packages/modules/semantic/tests/fact-service.test.ts`, `packages/modules/semantic/tests/routes.test.ts`, `packages/modules/semantic/tests/integration/repositories.integration.test.ts`

**Interfaces:**
- `FactRepository.listConflicts(input: { orgId; spaceId; subjectId?; limit }): Promise<FactConflict[]>`
- `FactConflict = { existing: Fact; conflicting: Fact; overlapFrom: Date; overlapTo: Date | null }`
- `FactService.conflicts(input)`
- `GET /v3/facts/conflicts?space_id=&subject_id=&limit=` → `{ items: [{ subject, predicate, overlap_from, overlap_to, existing, conflicting }] }`

- [x] **Step 1:** 集成/单测覆盖：有效期重叠且值不同 → 返回冲突；端点相接或值相同 → 不返回。
- [x] **Step 2:** 仓储用 SQL 自连接求冲突对，service 校验 space/limit，路由注册在 `/v3/facts` 前并做 read ACL。
- [x] **Step 3:** 运行 semantic 相关测试。

### Task 3: Publication writer 支持 fact/event、证据绑定、撤销与冲突

**Files:**
- Modify: `packages/modules/semantic/src/infrastructure/graph-publication.writer.ts`
- Modify: `packages/modules/curation/src/application/ports.ts`
- Modify: `packages/modules/curation/src/application/curation-service.ts`
- Modify: `packages/modules/curation/src/interfaces/curation.routes.ts`
- Test: `packages/modules/curation/tests/curation-service.test.ts`, `packages/modules/curation/tests/curation.integration.test.ts`

**Interfaces:**
- `PublishOutcome` 发布目标支持 `entity | relation | fact | event`。
- fact payload：`{ subject_name?, subject_tag_id?, subject_id?, predicate, value: {type,value}, valid_from?, valid_to?, visibility? }`
- event payload：`{ subject_name?, subject_tag_id?, subject_id?, event_type, occurred_at, properties?, visibility? }`
- 发布成功后按 `(evidence_id, target_type, target_id, 'supports')` 写 `evidence_links`。
- 撤销支持 `target_type=fact|event`，返回目标 public_id 写入 `publish_records`。

- [x] **Step 1:** 单测补 approve fact/event、deprecate fact/event、证据链接 input。
- [x] **Step 2:** writer 解析 payload、验证有效期/值、解析/创建 subject 实体；fact 发布前查有效期重叠且值不同的 published 事实，命中返回 `conflict`；否则写 fact+fact_values/event 并标 `published`；绑定证据。
- [x] **Step 3:** curation deprecate 放开四类 target；撤销时更新状态并记录 target_public_id。
- [x] **Step 4:** 集成测试覆盖发布 fact/event 后 GET 可见、证据在 evidence_links、冲突不覆盖旧值、撤销后 GET 不可见。
- [x] **Step 5:** 由 curation 集成测试覆盖发布/冲突/撤销全链路（未另起 HTTP 服务做 curl）。

### Task 4: 抽取产出 fact/event 候选

**Files:**
- Modify: `packages/modules/extraction/src/domain/extraction.ts`
- Modify: `packages/modules/extraction/src/application/extraction-output.ts`
- Modify: `packages/modules/extraction/src/application/extraction-enqueuer.ts`（prompt version 如需 bump）
- Test: `packages/modules/extraction/tests/extraction-output.test.ts`

**Interfaces:**
- `CandidatePayload = EntityPayload | RelationPayload | FactPayload | EventPayload`
- 输出 schema `{entities, relations, facts?, events?}`；fact subject 关联已抽实体 class，无匹配时 `subject_tag_id=null`。
- fact value 时间接受 ISO 字符串；payload 落库为 JSON 可往返值。

- [x] **Step 1:** 单测覆盖 facts/events 解析、未知/非法字段进 failures、subject tag 映射。
- [x] **Step 2:** 实现 schema、prompt 与候选生成，保持 entities/relations 兼容。
- [x] **Step 3:** 运行 `pnpm --filter @corekg/extraction test`。

### Task 5: 收尾验证

- [ ] 更新 `docs/decisions/2026-12-04-v3-baseline.md` 与 `docs/design/V3_3.2_事实与事件.md`、`V3_3.4_抽取.md`、`V3_3.6_发布与审核.md` 的完成状态。
- [ ] 运行 `pnpm --filter @corekg/semantic test && pnpm --filter @corekg/curation test && pnpm --filter @corekg/extraction test` 及对应 typecheck；报告实际输出。
