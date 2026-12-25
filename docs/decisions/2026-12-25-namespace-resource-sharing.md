# ADR：Namespace 资源隔离边界（2026-12-25）

- 状态：已采纳；工程实施见 P0 加固阶段。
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

- 现有代码仍存在 `namespace_grants` 跨 Namespace 授权读取、`namespaces.public_scope='company'` 组织范围可见，以及多 Namespace 检索/会话字段；这些机制按本决策在 P0 审计并收敛，不得新增依赖。
- 复合唯一键/复合外键、查询侧强制 Namespace 条件与隔离架构测试见 `docs/decisions/2026-12-25-namespace-rls-deferral.md`。
