# docs/AGENTS.md

父级规则见 `../AGENTS.md`。本目录只放文档，是面向开发者的二级文档；根 `README.md` 只面向使用者，不写开发/架构细节。

## 归位

- `README.md`：本目录总索引；新增或移动文档时同步更新入口。
- `decisions/`：架构决策与冲突裁决；每类断言的唯一出处登记在 `decisions/2026-12-04-v3-baseline.md`。
- `V3_仓库目录划分.md`：目录、服务、依赖矩阵、Singer 映射、命名空间。
- `V3_技术栈.md`：现行技术栈、适配器策略、Go → TS 对照。
- `design/`：V3 分域方案，按 `V3_<模块号>_<主题>.md` 命名；`V3_0_模块索引.md` 是包清单与统一约定的唯一出处。
- `design/V3_0_核对报告.md`：决策日志，保留历史结论。
- `contributing/`：贡献规范；`migration-spec.md` 是迁移规则的唯一出处，`integration-tests.md` 是独立集成测试的唯一出处。
- `plans/`：实施计划，按 `YYYY-MM-DD-<topic>.md` 命名；现行计划是 `2026-12-04-v3-implementation.md`。
- `roadmap/`：能力与接口规划（目标态）。
- `product/`：面向客户的产品宣讲与介绍文档，突出定位、价值与落地路径，不写实现细节。
- `workflow/`：V2 工作流引擎历史文档，只读参考。
- `troubleshooting/`：可复现的问题分析与结论。
- `V2/`、`superpowers/`、`plans/2026-07-*`、`plans/2026-08-18-*`、`plans/2026-12-02-*`：历史文档，只读参考，不改写结论。

## Singer §12.5 映射

- `docs/architecture/*` → `docs/design/` + 根目录 `V3_*.md`。
- `docs/development/*` → `docs/contributing/`。
- `docs/decisions/ADR-*` → `docs/decisions/`。

## 规则

- 同一断言只写一次：先查 `decisions/2026-12-04-v3-baseline.md` 的“唯一出处”，在对应文档维护，其它文档只链接。
- 改代码前读对应设计；实现与设计不一致时，先改设计文档再改代码。
- 根目录布局以 `../AGENTS.md` 与 `V3_仓库目录划分.md` 为准；两者冲突时以根 `AGENTS.md` 为准。
- 新增规范或架构决策写成文档，不只在对话里说。
- 历史文档里的 Go 路径、`go test`、`gorm` 等只代表 V2，不要照抄进新方案；现行写法见 `V3_技术栈.md`。
- 目标态文档（PRD、重构设计）不是当前排期；v1 范围以 `plans/2026-12-04-v3-implementation.md` 为准。
