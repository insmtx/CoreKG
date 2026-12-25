# ADR：Namespace 资源隔离边界（2026-12-25）

- 状态：已采纳；复合约束与隔离架构测试已实施（2026-12-25，`v3.5_0006__namespace_composite_constraints.sql`），遗留跨 Namespace 机制收敛仍是迁移缺口。
- 关联：`docs/design/V3_0_命名空间与插件架构.md` §4.2、§4.5。

## 决策

当前阶段**不支持跨 Namespace 资源共享**：

1. Namespace 是资源隔离的基本边界；Document、Passage、Evidence、CatalogAsset 等资源归属唯一 Namespace。
2. 禁止通过直接引用 ID 跨 Namespace 访问资源。
3. 禁止检索时跨 Namespace 混合查询。
4. 禁止插件配置绕过 Namespace 边界。
5. 未来若需跨 Namespace 复制，作为显式复制操作处理，不作为共享引用。

数据库设计保留未来扩展空间，但当前不引入资源级 ACL、权限继承与跨 Namespace 共享模型。

## 现状与迁移缺口

- 已实施：核心表 `UNIQUE (namespace_id, id)`、复合外键与缺失 Namespace 外键，以及跨 Namespace 插入拒绝与查询侧隔离架构 ratchet 测试；详见 `docs/decisions/2026-12-25-namespace-rls-deferral.md`。
- 仍未收敛（迁移缺口）：现有 `namespace_grants` 跨 Namespace 授权读取、`namespaces.public_scope='company'` 组织范围可见，以及多 Namespace 检索/会话字段保留但不得新增依赖，后续按本决策收敛。
