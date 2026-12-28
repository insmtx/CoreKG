# ADR-2026-12-28：InsGraph 独立仓库 + CoreKG submodule 组合开发

- 状态：现行
- 日期：2026-12-28
- 作用：确定 InsGraph 与 CoreKG 的代码仓库形态；产品关系、领域边界与集成契约沿用 InsGraph 仓库 `docs/decisions/2026-12-27-product-relationship.md`。

## 决策

InsGraph 是独立 Git 仓库（`github.com/insmtx/InsGraph`），拥有自己的文档、源码、迁移、测试、CI 与发布；CoreKG 仓库通过 git submodule 在 `products/insgraph` 挂载 InsGraph，以在同一工作区内组合开发和集成验证。

## 规则

1. 产品边界不变：图谱领域能力（Entity/Relation/Fact/Event/Ontology/抽取/审核/图查询/探索）归 InsGraph；CoreKG 只保留文档、IR、Passage、检索、来源证据与可选集成适配。
2. 组合开发：在 `products/insgraph` 内修改并先在 InsGraph 仓库提交推送，再在 corekg 更新 submodule 指针提交；不得只更新指针而未推送对应提交。
3. 独立构建：InsGraph 自包含 workspace/锁文件/CI，可单独克隆构建测试；corekg 根 workspace 不接管其依赖，根检查通过转发脚本调用。
4. 禁止事项：不因同一工作区或 submodule 引用而共享领域模型、数据库表、业务服务或内部包；跨产品仅经公开 API、事件与版本化集成契约协作。
5. CoreKG 内现有图谱实现（`semantic`/`extraction`/`curation`、`backend/insgraph`、图谱表、前端图谱页等）为待迁移存量；迁移按 InsGraph `docs/plans/2026-12-27-corekg-embedded-graph-convergence-audit.md` 分批执行，旧 `V3_3.x` 图谱文档标记 superseded。
