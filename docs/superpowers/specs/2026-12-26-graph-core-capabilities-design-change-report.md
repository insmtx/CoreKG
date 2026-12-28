# InsGraph 核心功能蓝图 v3 修订交付与一致性报告

- 日期：2026-12-26
- 状态：已按最终设计复审 4 项意见及 3 项实现契约精确化建议修正，待最终设计复审批准（不视为已批准）；本报告只记录设计文档修改，不授权编码
- 核心蓝图全文：`docs/superpowers/specs/2026-12-26-graph-core-capabilities-design.md`（v3 修订，待复审）
- 修订任务清单：`docs/superpowers/specs/2026-12-26-graph-core-capabilities-revision-tasks.md`（R1–R14）
- 授权范围：设计文档修改；未改代码、未改迁移、未进入实施计划

## 1. 本轮 4 项补充要求落点

| # | 要求 | 落点 |
| --- | --- | --- |
| 1 | R1：EOV 不可变，回滚通过新增绑定历史实现，不修改历史 EOV | 蓝图 §6.1 概念模型与升级流程第 5 点；EOV 表禁止 UPDATE/DELETE；回滚新增 `graph_ontology_binding_events` 并重新指向历史 EOV，历史升级记录保留；R1 验收更新 |
| 2 | R2：原始 Merge/Split 原子提交，反向操作允许条件恢复与部分成功 | 蓝图 §6.2 事务语义拆分：原始 merge/split 单事务整体提交、任一对象失败整笔回滚；`revert_merge/revert_split` 才允许 `partially_reverted`、冲突持久化与二次重试（`retry_of_operation_id`）；R2 验收更新 |
| 3 | R2：多对象锁定稳定排序、超时重试与幂等 | 蓝图 §6.2：对象类型固定顺序 `entity→relation→fact→event→alias→evidence_link` + 同类型 `target_id` 升序加锁；`lock_timeout`/`statement_timeout`、有限死锁重试、`idempotency_key` 幂等 |
| 4 | R11：读路径校验索引版本与权威对象版本 | 蓝图 §6.7：命中索引后校验权威 `version/status/content_hash`，不一致不得参与召回/聚合/计数/重排/答案；新索引未完成时降级权威查询或暂不返回该对象并标 `index_stale_fallback/degraded`；撤销/删除/合并及时标 stale；R11 验收更新 |
| 附 | R9 备注：持久化实际输出内容，不只输入快照 | 蓝图 §6.4：`extraction_runs.output_snapshot_ref` + `extraction_run_blocks.output_snapshot/output_content_hash`，保存模型原始响应、解析后输出与脱敏错误；R9 验收更新 |

## 1.1 最终设计复审 4 项内部一致性修正（2026-12-26）

| # | 复审意见 | 修正内容 | 落点 |
| --- | --- | --- | --- |
| 1 | Entity `merged` 与 `deprecated` 冲突 | 统一语义：`deprecated` 仅业务废弃、不表示合并；合并后实体 `status='merged'` 且 `merged_into` 非空；强制不变量 `status='merged' ⇔ merged_into IS NOT NULL`（迁移归一化后约束保证）；合并撤销恢复原 `status`/`merged_into`；禁止用 deprecated 表示合并 | 蓝图 §2.1、§6.2 合并/拆分、§7 回填与约束、§10 阶段 0/1；`V3_3.1`、`V3_3.6`、`V3_3.5`、`V3_3.0`、change-report |
| 2 | EOV 成员引用与版本归档冲突；`parent_id` 语义二义 | 成员引用资格与历史有效性分离：新建 EOV 只允许新增引用当前 `published` 的不可变版本；已引用版本后续 `archived` 时历史成员引用与解析继续有效，数据库约束区分插入时校验与历史完整性，禁止持续要求 `status='published'` 的触发器；`ontologies.parent_family_id` 只引用 `ontology_families.id`，不再存版本行 id，实际版本由 EOV 成员锁定与 `resolved_view` 记录；历史 EOV 只按自身成员/快照解析 | 蓝图 §6.1、§7、§10 阶段 0、§11；`V3_3.3`、`V3_3.0`、`V3_3.1`、`V3_3.5`、R1 |
| 3 | 操作日志追加语义与生命周期更新未统一；重试契约缺失；`failed` 状态无用途 | 明确不可变业务内容/快照/变更集与受约束生命周期投影（`status` 单调 `completed→partially_reverted→reverted`，`reverted_by_operation_id` 仅最终全部恢复时写，`revert_status`/`revert_summary` 由反向操作更新）；每个对象 `revert_status` 独立；首次撤销 `reverses_operation_id` 指向原操作，重试新反向操作始终 `reverses_operation_id` 指向原操作且 `retry_of_operation_id` 指向上次反向操作；已恢复项幂等跳过、剩余冲突按最新状态/版本重检不覆盖人工修改；同一 `idempotency_key` 重试返回同一结果；移除无用途 `failed` 状态（原始失败整笔回滚不留记录，反向全失败不落记录） | 蓝图 §6.2、§9 阶段 1、§10 阶段 1、§11、§7；R2；`V3_3.1`、`V3_3.5`、`V3_3.0` |
| 4 | ACL 过滤抽象未进入 GraphSearchPort 契约 | `GraphSearchPort` 契约改为 `search(params, auth: AuthorizedGraphReadContext)`，`auth` 必须由服务端应用层结合已认证主体与 `permission` 构造/校验（含 `ReadFilter`，不可伪造）；调用方不能自定义过滤扩大范围；缺失/伪造/跨 Namespace fail-closed；权限过滤在数据库查询/聚合/计数/重排前生效；证据 ACL 独立校验；`GraphRetriever` 禁止绕过 Port 直读图谱表 | 蓝图 §3 P0、§6.7、§8、§9 P0/阶段 1、§10 P0/阶段 3、§11；R11/R13；`V3_3.0`、`V3_3.7`、`V3_2.5` |

## 1.2 实现契约精确化（3 项建议，2026-12-26）

| # | 精确化内容 | 落点 |
| --- | --- | --- |
| 1 | 被 EOV 引用的 `ontology_version` 内容本身（含类/属性/关系/规则子表）发布后永久不可改删；`archived` 仅为生命周期状态变化，不是内容可变许可，同一版本 ID 历史解析结果不得变化 | 蓝图 §6.1、§10 阶段 0、§11；`V3_3.3`、R1 |
| 2 | 重试按对象状态分支：`restored` 幂等跳过；`conflict` 重新读取当前权威状态/版本/差异；仍冲突保留不覆盖；“冲突表象消失”不得直接恢复，必须重新通过完整恢复条件校验（状态与 `after_state` 一致、版本匹配、无后续冲突性操作）；每次重试创建新反向操作并保留原操作关联 | 蓝图 §6.2、§10 阶段 1；`V3_3.1`、`V3_3.5`、R2 |
| 3 | `AuthorizedGraphReadContext` 是仅由服务端授权层（应用层 + `permission`）构造的可信授权能力，opaque/branded 且构造函数不公开；业务调用方不可自建/伪造或传入任意 `ReadFilter`；Port 运行时校验来源/绑定主体，缺失/伪造/跨 Namespace fail-closed | 蓝图 §3 P0、§6.7、§8、§10 P0；`V3_3.0`、`V3_3.7`、`V3_2.5`、R11/R13 |

## 2. R1–R14 逐项修改对照

| 任务 | 修订主题 | 设计文档落点 | 同步文档 | 验收要点 |
| --- | --- | --- | --- | --- |
| R1 | 本体家族/版本/EOV/绑定四者分离；成员新增只引用当前 published（历史引用对 archived 仍有效）；`parent_family_id` 仅引用家族；回滚只追加绑定 | §4 强制约定、§6.1、§7 阶段 0、§10 阶段 0、§11 | V3_3.0、V3_3.3、V3_3.1、V3_3.5、baseline §11、V3_1.6 | 父本体发布不改当前 EOV；新建成员不能引用 draft/archived；版本归档后历史 EOV 仍可解析；parent_family_id 不承载版本；回滚不改历史 EOV/升级记录 |
| R2 | 统一实体操作变更集；原始原子 vs 反向部分成功；操作日志不可变内容与受约束生命周期投影；首次撤销/重试链/幂等；稳定锁顺序；冲突持久化；无 `failed` 状态 | §6.2、§7 阶段 0、§9、§10 阶段 1、§11 | V3_3.1、V3_3.5、V3_3.0 | 原合并任一失败整笔回滚且不留记录；撤销未改项恢复、改项冲突持久化；重试链可追溯原操作且已恢复项幂等跳过、不覆盖人工修改；并发不覆盖；死锁/重复 key 重试幂等 |
| R3 | 修订历史、双时间轴、`[start,end)`、记录区间不重叠、串行化、双参数交集 | §6.3、§7 阶段 1、§10 阶段 1 | V3_3.2、V3_1.6 | 旧认知可按 `recorded_as_of` 查；双参数交集；边界/无重叠/当前认知测试 |
| R4 | 自动发布/合并与 GraphRAG 后置阶段 4；治理闭环人工 | §5、§6.6、§6.7、§9 | V3_3.5、V3_3.6、V3_3.7、V3_2.5 | 阶段 1 无 PublishPolicy 也可验收；GraphRAG 阶段 4 带指标 |
| R5 | 统一生命周期六原则 + 对象级状态机（不统一枚举）；Entity merged/deprecated 不变量 | §2、§2.1、§6.2、§6.3、§6.6、§10 | V3_3.0、V3_3.1、V3_3.2、V3_3.6 | 状态语义与 API/检索过滤一致；merged ⇔ merged_into 非空；deprecated 不表示合并；Rejected 候选≠正式知识撤销 |
| R6 | 消歧识别属性/普通属性/负向证据；邻居加权与排斥；LLM 结构化解释与快照 | §6.2、§7 阶段 1 | V3_3.5、V3_2.5 | 属性冲突不高分；邻居权重/排斥生效；LLM 决策可审计复现 |
| R7 | 稳定逻辑 key；类继承与本体继承分离；属性/关系来源追踪；重命名/废弃/拆分规则 | §6.1、§6.2、§7 阶段 0 | V3_3.3、V3_3.1 | 重命名不改 key；同名不同 key 不合并；key 冲突校验失败 |
| R8 | 实体/关系/事实关联逻辑 key；新写入解析校验，旧数据兼容 | §6.1、§6.3、§6.4、§7 阶段 0 | V3_3.1、V3_3.2、V3_3.3 | 新写入带 key 可回溯本体；非法 predicate/关系类型被拒或进候选校验错误 |
| R9 | 运行快照 + 实际输出持久化；块级幂等重试；候选编辑/发布映射；证据版本/哈希/quote/偏移 | §6.4、§7 阶段 2、§10 阶段 2 | V3_3.4、V3_3.6 | 可审计复现（含实际输出）；不承诺 LLM 确定性重放；Code Point 左闭右开；重试不重复 |
| R10 | 批量预览与事务模式；治理操作服务端恢复，前端 Undo 边界 | §6.5、§9、§10 阶段 3 | V3_3.7、V3_3.6 | 预览返回逐项影响；删除/撤销默认预检整批拒绝；治理不依赖前端 Undo |
| R11 | 派生索引、事务性 Outbox、幂等、版本防覆盖、读路径版本校验、ACL 前置、意图权重；`GraphSearchPort` 强制授权上下文 | §6.7、§7 阶段 1/3、§8、§9、§10 阶段 3、§11 | V3_1.6、V3_2.5、V3_3.7、V3_3.5 | Outbox 不丢事件；旧索引不覆盖且窗口内不被读到；`graph.index.verify` 修复；ACL 前移与 GraphSearchPort 授权契约测试；意图权重可配置 |
| R12 | GraphRAG 阶段 4，检索/证据融合先验收，带三项指标 | §5、§6.7、§9、§10 阶段 4 | V3_2.5、V3_3.7 | 阶段 3 无 GraphRAG 闭环；阶段 4 报告含证据支持率/错误关系传播率/引用准确率 |
| R13 | P0 三类负向测试 + ACL 聚合前生效 + 跨模块查询 Port 授权上下文契约 | §3、§6.7、§8、§10 P0 | V3_3.0、V3_3.7、V3_2.5 | 间接泄漏、证据权限继承、异步任务权限复核、ACL 前移全部通过；缺失/伪造/跨 Namespace 授权 fail-closed；`GraphRetriever` 不能绕过 Port 直读图谱表 |
| R14 | 阶段 0–4 重排；每阶段列明领域能力/接口 Port/仅数据库底座 | §9 阶段交付契约表、§7 迁移、§10 验收 | V3_3.0～V3_3.7、V3_1.6、V3_2.5 | 阶段 0 交付可复用 Port；每阶段验收不依赖后续阶段能力 |

## 3. 未采纳项及原因

| 未采纳/保持边界 | 原因 |
| --- | --- |
| 不做完整双时态历史回放 | 保留修订历史与 `as_of`/`recorded_as_of` 交集查询已满足审计与正确性；完整双时态留阶段 4 后评估 |
| 原始 Merge/Split 不做逐对象部分成功 | 原始操作必须原子，避免半合并数据；只有反向撤销允许部分成功并记录冲突 |
| 回滚不修改/删除历史 EOV，不新建“回滚版本表” | EOV 永远不可变；绑定历史只追加即可完整表达回滚，避免历史引用与升级记录不一致 |
| 不承诺 LLM 抽取确定性重放 | LLM 同配置重跑输出不保证一致；只承诺可审计复现（输入/配置/实际输出可还原） |
| 事实冲突不建独立冲突表 | 冲突由已发布事实有效区间重叠且值不同实时计算；操作恢复冲突持久化在操作变更表 |
| 阶段 1 不做自动合并/自动发布 | 治理先人工闭环，自动策略与审计归阶段 4，默认关闭 |
| 阶段 3 不做 GraphRAG | 先交付检索/路径/子图/证据融合并经业务验证，GraphRAG 阶段 4 带指标 |
| 不新增分布式锁/第二套存储或 Outbox 基础设施 | 复用 PG 事务行锁/乐观锁与现有框架 Outbox/队列；只增加稳定锁顺序与幂等重试 |
| 阶段 0 不交付完整本体管理 UI/规则编辑 | 阶段 0 只交付可复用服务端语义能力与 Port；管理与 UI 在阶段 2 落地 |

## 4. 阶段依赖与验收摘要

- P0（先于阶段 1，可与阶段 0 并行合入但先验收）：行级 ReadFilter/`visibility=restricted`、证据 ACL、插件门控、异步任务权限复核、三类负向测试与 ACL 聚合前生效。
- 阶段 0 语义底座：交付 EOV/逻辑 key 解析与绑定、`EntityOperationService` 基础与条件恢复原子能力、修订写入抽象、Outbox 事务/幂等基础、`ontology.updated` 等 schema；不交付本体管理 UI/规则编辑。阶段 1/2 直接依赖这些 Port，不得各自重实现语义。
- 阶段 1 知识治理闭环：别名、消歧候选（人工确认、无自动合并）、合并/拆分/撤销（原操作原子、反向条件恢复）、事实/事件修订与双时间查询、冲突中心、时间线、证据追溯、实体向量索引与嵌入（检索 UI 归阶段 3）。
- 阶段 2 本体与抽取闭环：通用本体 CRUD/校验/发布/继承/规则、行业本体复用、图谱升级预览/接受/回滚（只追加绑定）；抽取快照与实际输出、预算中止、块级幂等重试、候选编辑/证据核验/发布映射、发布快照恢复/历史、禁止自审；无自动发布/合并。
- 阶段 3 知识消费：路径/子图/批量预览/导出/编辑；GraphSearchPort 完整版、Outbox 索引一致性、读路径版本校验、统一检索 GraphRetriever 与意图权重、证据融合、MCP 工具；无 GraphRAG。
- 阶段 4 高级知识运营：`PublishPolicy` 自动发布/自动合并（默认关）、高级批量治理、GraphRAG（证据支持率/错误关系传播率/引用准确率门禁）、更完整时间回放评估。
- 每阶段验收前：`make check` 四项全过、设计文档回写、负向测试与迁移校验通过、阶段交付契约检查通过。

## 5. 跨文档同步与一致性检查

| 文档 | 同步内容 |
| --- | --- |
| `docs/design/V3_3.0_图谱容器.md` | EOV 绑定/回滚只追加绑定事件与归档历史有效规则、对象生命周期、操作日志投影、P0 权限/Port 授权上下文与阶段归属 |
| `docs/design/V3_3.1_实体与关系.md` | `class_key`/`relation_key`/EOV 字段、别名接口、merged/deprecated 不变量、统一原子合并/拆分/撤销、操作日志不可变与生命周期投影、重试链与锁顺序幂等 |
| `docs/design/V3_3.2_事实与事件.md` | 修订表、时间区间 `[start,end)`/不重叠/串行/双参数交集、冲突中心与时间线、状态机 |
| `docs/design/V3_3.3_本体.md` | `ontology_families`、四类版本标识、成员新增资格与 archived 历史引用规则、`parent_family_id` 家族引用、逻辑 key、EOV 升级/回滚、规则 DSL |
| `docs/design/V3_3.4_抽取.md` | run_snapshot + 实际输出持久化、块级重试、Code Point 偏移、候选编辑/发布映射、可审计复现边界 |
| `docs/design/V3_3.5_消歧.md` | 加权/负向证据/LLM 结构化、候选解释列、统一实体操作原子性、操作日志投影/重试与条件恢复、自动合并阶段 4 |
| `docs/design/V3_3.6_发布与审核.md` | 对象级状态机（merged/deprecated 不变量）、发布快照/恢复/动作、审核角色/禁止自审、自动策略阶段 4、事件清单 |
| `docs/design/V3_3.7_图存储与查询.md` | P0 ACL、路径/子图/搜索/导出/批量、GraphSearchPort 强制授权上下文契约、Outbox/读路径版本校验/一致性校验、GraphRAG 阶段 4 |
| `docs/design/V3_1.6_事件.md` | 新增事件登记、`ontology.updated` EOV payload、Outbox 同事务/幂等消费/索引版本校验 |
| `docs/design/V3_2.5_检索.md` | GraphRetriever 只经 GraphSearchPort（不可绕过）、授权上下文契约、意图权重、索引读路径版本校验与降级、ACL 聚合前生效 |
| `docs/decisions/2026-12-04-v3-baseline.md` | 增加蓝图待复审状态登记；§11 标注本地 bump 保留 + EOV 快照目标态修订待复审后生效 |

一致性检查结论：

- 全文中历史知识对象统一使用 `effective_ontology_version_id`；`ontology_version_id` 仅表示成员不可变版本；成员表列名为 `ontology_version_id` 且仅允许引用 `published` 版本行。
- EOV 行、绑定历史、历史对象 EOV 引用均不可变；回滚只追加绑定事件；EOV 成员新增只引用当前 `published` 版本，历史成员引用在版本 `archived` 后保持有效；被 EOV 引用版本内容（含子表）永久不可改删，归档后同一版本 ID 解析结果不变；`parent_family_id` 只引用家族，版本由成员锁定。
- Entity 状态统一：`deprecated` 仅业务废弃；合并后 `status='merged'` 且 `merged_into` 非空，`status='merged' ⇔ merged_into IS NOT NULL` 约束保证；合并撤销恢复原状态/`merged_into`，不再用 deprecated 表示合并。
- 原始实体操作为原子事务，反向撤销为允许部分成功的条件恢复；操作业务内容/快照/变更集不可变，仅生命周期投影列受约束更新；每个对象 `revert_status` 独立；首次撤销 `reverses_operation_id` 指向原操作，重试链 `retry_of_operation_id` 指向上次反向操作且始终可追溯原操作；重试时 `restored` 幂等跳过、`conflict` 重读状态/版本/差异，仍冲突保留不覆盖，冲突表象消失也须重新通过完整恢复条件校验后才可恢复；每次重试新建反向操作；同 `idempotency_key` 幂等；无 `failed` 状态。
- `GraphSearchPort` 授权上下文进入接口契约且为可信授权能力：`search(params, auth: AuthorizedGraphReadContext)` 的上下文只能由服务端授权层构造（opaque/branded、构造函数不公开），业务调用方不可自建/伪造或传任意 `ReadFilter`，Port 运行时校验来源/绑定主体；ACL 在数据库查询/聚合/计数/重排/答案与证据拼接前生效；证据 ACL 独立校验；`GraphRetriever` 只能经 Port 访问图谱。
- 对象状态机与现有数据库枚举映射保持显式化：Entity `published→active`、`merged_into` 非空 `→merged`；Relation/Fact/Event 正式状态为 `published/deprecated/conflicted`，未发布旧状态行不进入正式知识查询；候选写 `published`。
- 检索写路径有事务性 Outbox 与版本防覆盖；读路径有权威版本校验、过期降级与失效规则；ACL 在聚合/计数/重排/答案前生效。
- 所有同步段落均标注“目标态增量（2026-12-26 蓝图 v3，待最终复审）”，未将未实现能力写成当前实现事实。
