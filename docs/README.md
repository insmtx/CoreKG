# CoreKG 文档索引（二级文档）

根 [README.md](../README.md) 面向使用者；本目录面向开发者、运维与历史参考。新增文档先按 [AGENTS.md](./AGENTS.md) 归位，并在这里登记入口。

## 使用与运维

| 文档 | 内容 |
| --- | --- |
| [deployment/env/README.md](../deployment/env/README.md) | 本地 / 单机编排、端口与全部环境变量 |
| [deployment/demo/README.md](../deployment/demo/README.md) | 离线演示环境（假模型）与验收脚本 |
| [deployment/ops/README.md](../deployment/ops/README.md) | 健康检查、备份恢复、升级回滚与常见故障 |
| [deployment/build/README.md](../deployment/build/README.md) | 镜像构建、nginx 路由与推送 |
| [docs/design/V3_5.4_部署.md](./design/V3_5.4_部署.md) | 部署拓扑、迁移初始化、发布与回滚（唯一出处） |
| [docs/product/企业知识基础设施产品宣讲.md](./product/企业知识基础设施产品宣讲.md) | 产品定位、价值与落地路径（对外宣讲） |
| [docs/roadmap/README.md](./roadmap/README.md) | 能力与实施路线图（目标态，非当前排期） |

## 开发入口

| 文档 | 内容 |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | 项目身份、开工顺序、目录职责与硬约束 |
| [docs/decisions/2026-12-04-v3-baseline.md](./decisions/2026-12-04-v3-baseline.md) | 架构决策基线与每类断言的唯一出处 |
| [docs/decisions/2026-12-25-namespace-resource-sharing.md](./decisions/2026-12-25-namespace-resource-sharing.md) | ADR：Namespace 资源隔离边界（当前不支持跨 Namespace 共享） |
| [docs/decisions/2026-12-25-namespace-rls-deferral.md](./decisions/2026-12-25-namespace-rls-deferral.md) | ADR：Namespace 复合约束与 RLS 暂缓 |
| [docs/decisions/2026-12-25-database-connection-authorization.md](./decisions/2026-12-25-database-connection-authorization.md) | ADR：数据库连接级资源授权模型 |
| [docs/V3_仓库目录划分.md](./V3_仓库目录划分.md) | 目录、服务清单、依赖矩阵、Singer 映射与命名空间 |
| [docs/V3_技术栈.md](./V3_技术栈.md) | 技术选型、适配器策略与 Go → TS 对照 |
| [docs/V3_SingerFramework规范.md](./V3_SingerFramework规范.md) | 分层、DI、模块通信、数据与架构防护规范 |
| [docs/design/V3_0_模块索引.md](./design/V3_0_模块索引.md) | 包清单、模块边界、ID、隔离列与设计文档索引 |
| [docs/design/V3_0_核心框架与插件化开发规范.md](./design/V3_0_核心框架与插件化开发规范.md) | 核心框架/平台内核/插件边界、框架能力调用方式、插件接入流程（单一现行基线） |
| [docs/V3_两级模块划分.md](./V3_两级模块划分.md) | 产品能力架构基线（M1–M5 逻辑视图） |
| [docs/V3_代码实现核对表.md](./V3_代码实现核对表.md) | V2 旧实现事实核对（历史参考） |
| [packages/modules/README.md](../packages/modules/README.md) | 业务模块目录与模板 |
| [frontend/web/README.md](../frontend/web/README.md) | 前端结构、命令与部署说明 |
| [backend/corekg/README.md](../backend/corekg/README.md) | CoreKG API 服务启动与配置 |
| [backend/insgraph/README.md](../backend/insgraph/README.md) | InsGraph API 服务启动与配置 |
| [backend/workers/pipeline/README.md](../backend/workers/pipeline/README.md) | Python 解析 Worker |
| [backend/cli/corekg/README.md](../backend/cli/corekg/README.md) | CoreKG CLI |
| [backend/cli/insgraph/README.md](../backend/cli/insgraph/README.md) | InsGraph CLI |
| [tests/integration/README.md](../tests/integration/README.md) | 独立集成测试项目与套件 |

## 设计文档

- 总索引与统一约定：[docs/design/V3_0_模块索引.md](./design/V3_0_模块索引.md)（包清单、模块边界、ID、隔离列与全部子模块文档）。
- 命名空间与插件架构：[docs/design/V3_0_命名空间与插件架构.md](./design/V3_0_命名空间与插件架构.md)（Organization → Namespace；M1 已实施，M2/M3 插件资源与处理工作流待实施，计划见 [docs/plans/2026-12-15-plugin-database-implementation.md](./plans/2026-12-15-plugin-database-implementation.md)）。
- 决策日志：[docs/design/V3_0_核对报告.md](./design/V3_0_核对报告.md)。
- 子模块方案按 `V3_<模块号>_<主题>.md` 放在 `docs/design/`，覆盖：
  - M1 Knowledge Core：`V3_1.1`–`V3_1.8`
  - M2 CoreKG：`V3_2.1`–`V3_2.6`
  - M3 InsGraph：`V3_3.0`–`V3_3.7`
  - M4 Knowledge Integration：`V3_4.1`–`V3_4.4`
  - M5 Knowledge Ops：`V3_5.2`–`V3_5.4`

## 贡献规范

| 文档 | 内容 |
| --- | --- |
| [docs/contributing/migration-spec.md](./contributing/migration-spec.md) | 迁移文件、命名、执行与兼容规则（唯一出处） |
| [docs/contributing/integration-tests.md](./contributing/integration-tests.md) | 集成测试项目、套件与阈值（唯一出处） |
| [docs/contributing/frontend-interaction-spec.md](./contributing/frontend-interaction-spec.md) | 前端交互、视觉与文案规范（唯一出处） |
| [tests/integration/README.md](../tests/integration/README.md) | 集成测试运行方式 |

## 计划与决策

| 文档 | 状态 / 内容 |
| --- | --- |
| [docs/plans/2026-12-04-v3-implementation.md](./plans/2026-12-04-v3-implementation.md) | 现行：v1 知识库主链路实施计划 |
| [docs/plans/2026-12-04-v3-knowledge-graph.md](./plans/2026-12-04-v3-knowledge-graph.md) | 现行：知识图谱实施计划与核对状态 |
| [docs/plans/2026-12-04-v3-m4-chat-context.md](./plans/2026-12-04-v3-m4-chat-context.md) | 已完成：M4 问答与会话 |
| [docs/plans/2026-12-04-v3-m3-passage-retrieval.md](./plans/2026-12-04-v3-m3-passage-retrieval.md) | M3 语段与检索 |
| [docs/plans/2026-12-04-v3-m5-frontend.md](./plans/2026-12-04-v3-m5-frontend.md) | M5 前端 |
| [docs/plans/2026-12-04-v3-m7-access.md](./plans/2026-12-04-v3-m7-access.md) | M7 接入 |
| [docs/plans/2026-12-04-v3-v2-parity.md](./plans/2026-12-04-v3-v2-parity.md) | V2 对等范围与里程碑 |
| [docs/plans/2026-12-04-v3-graph-product.md](./plans/2026-12-04-v3-graph-product.md) | 图谱产品容器与前端 |
| [docs/plans/2026-12-04-v3-account-login.md](./plans/2026-12-04-v3-account-login.md) | 账号与登录 |
| [docs/plans/2026-12-04-logging-observability.md](./plans/2026-12-04-logging-observability.md) | 日志与可观测 |
| [docs/plans/2026-12-05-v3-m8-acceptance.md](./plans/2026-12-05-v3-m8-acceptance.md) | M8 验收、部署与阻塞项记录 |
| [docs/plans/2026-12-07-v3-frontend-interaction-baseline.md](./plans/2026-12-07-v3-frontend-interaction-baseline.md) | 前端交互基线 |
| [docs/decisions/2026-12-04-v3-baseline.md](./decisions/2026-12-04-v3-baseline.md) | 现行架构决策与冲突裁决 |
| [docs/decisions/2026-12-25-database-connection-authorization.md](./decisions/2026-12-25-database-connection-authorization.md) | ADR：数据库连接级资源授权模型（P0 待实施） |
| [docs/decisions/2026-12-25-namespace-resource-sharing.md](./decisions/2026-12-25-namespace-resource-sharing.md) | ADR：当前不支持跨 Namespace 资源共享 |
| [docs/decisions/2026-12-25-namespace-rls-deferral.md](./decisions/2026-12-25-namespace-rls-deferral.md) | ADR：Namespace 复合约束与 RLS 暂缓 |
| [docs/plans/2026-12-24-CoreKG裁剪与研发设计文档智能平台集成方案.md](./plans/2026-12-24-CoreKG裁剪与研发设计文档智能平台集成方案.md) | 分析/迁移方案，非现行架构基线，未批准实施 |
| `docs/superpowers/specs/`、`docs/superpowers/plans/` | 各主题设计与实施记录 |

## 历史与参考（只读）

以下文档描述 V2 旧 Go 实现、目标态设计或历史决策，只作行为与结论参考；现行写法以 [docs/V3_技术栈.md](./V3_技术栈.md) 与 [docs/decisions/2026-12-04-v3-baseline.md](./decisions/2026-12-04-v3-baseline.md) 为准。

| 目录 / 文档 | 内容 |
| --- | --- |
| [docs/V2/](./V2/) | V2 行为、架构、本地开发与集成参考 |
| [docs/workflow/00-overview.md](./workflow/00-overview.md) | V2 工作流引擎文档 |
| [docs/troubleshooting/README.md](./troubleshooting/README.md) | V2 问题排查记录 |
| [docs/roadmap/](./roadmap/) | 目标态能力总树、实施阶段与核心接口 |
| [docs/superpowers/](./superpowers/) | 历史设计与实施计划 |
| [docs/V3_企业知识基础设施V2PRD.md](./V3_企业知识基础设施V2PRD.md) | 目标态 PRD |
| [docs/V3_企业知识平台重构设计.md](./V3_企业知识平台重构设计.md) | 目标态重构设计 |
| [docs/V3_方案对比与工作项清单.md](./V3_方案对比与工作项清单.md) | 历史估算 |
| [docs/plans/2026-07-21-kealgo-nats-worker-part1.md](./plans/2026-07-21-kealgo-nats-worker-part1.md) 等 `2026-07-*`、`2026-08-18-*`、`2026-12-02-*` | 历史计划，步骤不照抄 |
