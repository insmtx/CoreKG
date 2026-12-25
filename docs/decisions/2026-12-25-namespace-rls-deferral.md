# ADR：Namespace 数据库约束与 RLS 暂缓（2026-12-25）

- 状态：已采纳；复合约束与隔离测试已实施（2026-12-25，迁移 `v3.5_0006__namespace_composite_constraints.sql`），RLS 后续评估。
- 关联：`docs/design/V3_0_命名空间与插件架构.md` §4.2。

## 决策

本阶段必须做：

1. 关键表补 `UNIQUE (namespace_id, id)` 与引用方复合外键 `(namespace_id, <fk>) REFERENCES ...`。
2. 查询侧强制带 `namespace_id` 条件。
3. 补 Namespace 隔离架构测试。

本阶段暂不全线启用 PostgreSQL RLS；表结构按可兼容 RLS 设计。启用 RLS 前必须补全：

- 连接池正确设置并清理 Namespace 上下文，防止连接复用污染；
- Worker 明确运行身份与访问范围；
- Migration、管理任务与系统任务的绕过策略；
- 超级用户、表所有者、`BYPASSRLS` 等绕过行为测试。

## 实施状态（2026-12-25）

- 核心表已补 `UNIQUE (namespace_id, id)`、文档/证据/Pipeline/标签词表父子链复合外键与缺失的 `fk_*_namespace`；`evidences.passage_id` 使用 `ON DELETE SET NULL (passage_id)`。
- 新增真实数据库约束测试（跨 Namespace 行被拒绝）与查询侧 Namespace 隔离架构 ratchet 测试（既有已授权路径登记 allowlist，不新增）。
- PostgreSQL RLS 保持暂缓；表结构未引入与未来 RLS 冲突的设计。

## 理由

仅添加 Policy 会在缺少上述配套时制造虚假安全感；先以数据库约束、查询条件与测试保证隔离，后续再评估 RLS。
