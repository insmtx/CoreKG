# Namespace 遗留彻底收敛

日期：2026-12-26

## 目标

Namespace 是唯一隔离边界。删除 `namespace_grants`、`namespaces.public_scope` 与全部多 Namespace 业务作用域，将所有资源、会话、项目与评估请求收敛到单个 Namespace；不保留历史数据兼容，只新增迁移 `v3.5_0010`。

## 决策

1. **权限**：`check` 顺序固定为 API-key scope → 主体可达（`role_bindings`）→ explicit deny/allow → role allow → deny。删除 `isCompanyScope`、`space_company_scope`、`getSpaceScope`、`namespace_grants` 展开与 `public_scope='company'` 全员可见。
2. **Namespace ACL**：保留 manager/viewer 角色绑定，删除 `public_scope` 读写；DTO 暂保留 `manager_ids`、`scope_ids` 字段名（`scope_ids` 语义为 viewer ids）。
3. **Chunk ACL**：`aclOrg` 默认 false，仅由显式 `resource_acl.subject_type='company'` 决定。
4. **检索 / 上下文**：请求与内部输入改为单 `namespaceId`。单 Namespace 未授权返回 403 `permission_denied`（code `namespace_read_denied`）；未知/跨组织仍 404 `namespace not found`。删除 `skipped_spaces` 降级枚举与 `skippedNamespaceIds`。
5. **会话 / 项目**：`chat_sessions.namespace_id bigint NOT NULL REFERENCES namespaces(id)`；`chat_projects.namespace_id bigint NOT NULL REFERENCES namespaces(id)`。创建项目要求 `namespace_id`；创建/移动会话校验项目与会话 Namespace 一致（不一致 400 `project_namespace_mismatch`）。OpenAI 兼容接口 `namespace_id` 可选，缺省走 `direct`。
6. **评估**：数据集行、runner、ports、报告统一 `namespace_id`。
7. **Graph/Agent**：业务作用域单 `namespaceId`；权限可达集合列举继续保留内部集合。
8. **前端 / SDK / MCP / CLI**：v3 与 legacy 适配器改为单 Namespace，ACL 表单删除 scope；同步测试与文档。

## 实施顺序

1. 迁移 `v3.5_0010__converge_namespace_isolation.sql`：drop `namespace_grants`、drop `namespaces.public_scope`（含约束与索引）、`chat_sessions` 回填并改为 `namespace_id`、`chat_projects` 增加 `namespace_id`、约束与索引。
2. `@corekg/contracts`：retrieval/context/chat 单 `namespace_id`，删除 `skipped_spaces`。
3. `@corekg/permission` 与 `@corekg/tenancy`：删除 company scope / grants 路径与 ACL `scope`；检索 ACL 单 Namespace 判定。
4. `@corekg/retrieval`、`@corekg/context`、`@corekg/query` adapter。
5. `@corekg/chat`、`@corekg/semantic` graph chat port、`backend/corekg` 路由/装配。
6. `@corekg/evaluation` 与数据集文件。
7. `packages/contracts/sdk`、CLI、前端 v3/legacy 适配器与页面。
8. 更新受影响测试、`tests/ai-testing` 场景与文档。
9. `pnpm build` 后运行 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`，再用测试库跑受影响包集成测试。

## 验收

- 迁移后库中不存在 `namespace_grants` 表与 `namespaces.public_scope` 列；`chat_sessions.namespace_id`、`chat_projects.namespace_id` 存在且非空。
- 未绑定角色成员无法读取任意 Namespace；`company` ACL 行只影响显式资源 ACL。
- 全仓无 `namespace_grants`、`public_scope`（仅历史迁移与文档说明除外）、`skipped_spaces`、业务 `namespace_ids` 字段引用。
- 四项检查全绿，受影响包真实 DB 测试全绿。
