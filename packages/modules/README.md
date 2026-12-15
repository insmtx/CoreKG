# 业务模块

每个子目录是一个 bounded context 包（`@corekg/<name>`），按 `domain / application / infrastructure / interfaces` 分层；唯一公开入口是 `src/index.ts`。

- `template/`：新模块骨架（复制为 `packages/modules/<domain>/`）。
- `pipeline/`：处理链 profile、run/step 账本、事件编排、dispatcher（v1）；治理规则与 findings 归 `governance`（Plan 2）。

包清单与依赖规则见 `docs/design/V3_0_模块索引.md` 与 `docs/V3_仓库目录划分.md`。
