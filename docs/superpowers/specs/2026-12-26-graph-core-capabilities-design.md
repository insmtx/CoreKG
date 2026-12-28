# InsGraph 核心功能补齐设计总蓝图（v3 修订）

- 日期：2026-12-26
- 状态：已按最终设计复审 4 项意见及 3 项实现契约精确化建议完成修正，待最终设计复审批准（不视为已通过；修订清单见 `2026-12-26-graph-core-capabilities-revision-tasks.md`）
- 范围：M3 InsGraph（`semantic` / `extraction` / `curation`，跨 `retrieval` / `chat` / `frontend/web`）核心纯功能缺口
- 依据：`docs/design/V3_3.0`～`V3_3.7`（2026-12-15 核对）、`docs/roadmap/实施阶段.md`、`docs/decisions/2026-12-04-v3-baseline.md`、当前代码、2026-12-26 架构评审意见

## 1. 意图与为什么

InsGraph 的定位是 **CoreKG 的结构化知识治理引擎**，不是图数据库管理工具：把文档、对话、业务系统产生的非结构化和半结构化信息，转化为可追溯、可验证、可治理、可持续演进的知识资产，供 Lework、Agent、Chat、API 消费。图谱画布只是其操作界面之一。

现状能建图、画布编辑、从文档抽取候选、人工审核发布、简单查询和问答，但"发现 → 治理 → 可用 → 演进"的闭环有断点：实体重复与合并拆分不可用、事实/事件只有 API 骨架、本体只有图谱内标签、候选审批前不能改、抽取不可复现、无路径/子图/导出、图谱未接入统一检索。

本蓝图补齐这些能力，并把本体版本、实体操作、事实修订、知识生命周期等**语义底座**放在功能之前，避免功能建立在会漂移的语义上。

## 2. 知识生命周期领域模型（核心）

InsGraph 统一按以下生命周期组织所有知识对象：

```text
知识来源（文档 / 对话 / API / 人工录入 / 外部数据）
  → 抽取与识别（实体 / 关系 / 事实 / 事件 / 证据候选）
  → 知识治理（消歧 / 去重 / 冲突检测 / 本体校验 / 人工修正）
  → 可信知识（正式实体 / 关系 / 事实 / 事件）
  → 知识检索（关键词 / 向量 / 图遍历 / 统一检索）
  → 知识消费（Agent / MCP / Chat / API）
  → 反馈修订、追溯、重新治理 → 继续演进
```

六条不可违背的领域原则：

1. 候选知识不等于正式知识。
2. 正式知识不等于永远正确的知识。
3. 被撤销的知识不等于不存在的知识。
4. 被合并的实体不等于可以删除的实体。
5. 证据是知识的来源依据，不是知识本身。
6. 本体是知识的语义约束，不是简单的标签集合。

落点要求：

- 候选与正式对象分离存储（`candidates` vs `entities/relations/facts/events`），发布才建立正式对象，并记录候选→正式对象映射（§6.4）。
- 正式对象不物理删除历史；修订、撤销、恢复都保留历史版本与审计（§6.3、§6.6）。
- 合并/拆分是实体领域的原子操作；操作业务内容与对象变更集不可变，撤销永远创建新的反向操作，原操作恢复状态是受约束的生命周期投影（§6.2）。
- 证据独立建模并绑定来源版本与内容哈希（§6.4）。
- 本体以有效本体版本参与校验与解析（§6.1）。
- 所有发布/修订/撤销/合并/拆分/本体升级经 Outbox 发领域事件，下游索引与消费方可重建（§6.6、§6.7）。

### 2.1 对象级状态机（不统一为一个 status 枚举）

不同知识对象生命周期不同，各自定义状态与合法转换；语义约定如下：

| 对象 | 状态 | 合法转换与说明 |
| --- | --- | --- |
| Candidate | `proposed`、`under_review`、`conflicted`、`published`、`rejected` | `proposed → under_review → published / rejected`；本体/重复校验失败进入 `conflicted` 可编辑修复后回到 `under_review`；既有 `accepted` 映射为 `published`，`merged` 由 `candidate_publications` 的 `merged_into/split_into` 表达；`rejected` 候选不等于正式知识被撤销 |
| Entity | `active`、`deprecated`、`merged`（`merged_into` 指向 canonical） | `active → deprecated`（仅业务废弃，不表示被合并，也不等于物理删除）；`active → merged`（合并后 `status='merged'` 且 `merged_into` 非空，历史保留，可条件恢复）；**强制不变量：`status='merged'` 当且仅当 `merged_into IS NOT NULL`**（迁移归一化后由约束保证）；合并撤销恢复原始 `status`、`merged_into` 与版本；被合并实体不删除；旧数据映射：`published` → `active`，`merged_into IS NOT NULL` → `merged`，未发布的旧状态行不进入正式知识查询 |
| Relation | `published`、`deprecated`、`conflicted` | 有效边 `published`；业务废弃 `deprecated`；重叠不同值/重复边 `conflicted` 或 `deprecated` 并汇证据；自环/重指后 `deprecated`；合并重指以 `entity_operation_changes` 的 `merged_redirect` 动作记录，不是独立状态；不物理删除 |
| Fact / Event | `published`、`deprecated`、`conflicted` | 正常知识 `published`（可修订，每次修订追加版本）；业务废弃 `deprecated`（旧版本仍可按 `recorded_as_of` 查询）；冲突由重叠不同值计算并标 `conflicted`，处理动作明确落修订/发布记录，不静默覆盖；未发布旧状态行不进入正式知识查询 |
| Revision（fact/event） | `current`（`superseded_at IS NULL`）、`superseded`（`superseded_at` 非空） | 每次 publish/update/deprecate/restore/conflict_mark 追加新修订，旧修订置 `superseded`；`superseded` 仅表示被新认知替代，旧版本仍存在；`reverted/restored` 通过新修订的 `change_kind` 表达，历史不消失 |

补充语义：Deprecated ≠ 删除；Reverted ≠ 历史消失（撤销是新的反向操作/修订）；Superseded ≠ 旧版本不存在；Rejected 候选 ≠ 正式知识被撤销；所有状态转换写审计/发布记录并按 §6.6 发事件。

## 3. 目标 / 非目标 / 反目标

### 目标

- **G1 语义底座与实体治理**：有效本体版本锁定与逻辑身份；统一实体操作（合并/拆分/撤销）变更集；别名管理；消歧候选生成（可解释、可复现）与人工治理闭环；前端消歧中心/合并/拆分/别名。
- **G2 事实与事件**：事实/事件详情、时间线、编辑、撤销、冲突处理；保留修订历史并明确区分有效时间与系统记录时间；`as_of` 与 `recorded_as_of` 查询；撤销产生领域事件。
- **G3 本体**：通用 `/v3/ontologies` 读写/查询/校验/发布；三层本体按逻辑 key 继承；图谱绑定有效本体版本并可预览/接受升级；声明式规则校验。
- **G4 抽取与审核**：抽取运行快照与可复现；参数生效、预算中止、块级幂等重试；候选可编辑后再发布；逐候选可核验证据（版本+哈希+quote+偏移）；候选→正式对象身份映射。
- **G5 图探索与编辑**：路径、多节点子图、全局过滤视图；节点/关系改类型/可见性；批量操作带预览与事务模式；导出；前端普通编辑会话撤销/重做。
- **G6 检索与对外能力**：图谱关键词/向量检索（派生索引可失效、可校验）；统一检索接入（按意图与知识类型加权）；路径/子图/MCP 工具；证据融合。GraphRAG 后置到阶段 4。
- **G7 发布治理**：发布记录完整字段快照、历史查看与恢复（恢复生成新版本）；审核角色/禁止自审；自动发布与自动合并策略归入阶段 4。

### 前置 P0 安全加固（先于阶段 1，纳入实施计划）

- 图查询 SQL（节点/关系/遍历/证据）接入 `permission` 的 `ReadFilter` 与 `visibility=restricted` 行级过滤；证据查询补行级 ACL；`semantic.graph` 插件停用门控；递归 CTE 路径数组防环与 `statement_timeout`。
- 所有新增查询面（搜索/路径/子图/时间线/冲突/导出/检索/统计）必须复用同一过滤抽象，不得绕过；检索侧 ACL 必须在结果聚合、计数、重排和答案生成之前生效，不能只在最终返回时过滤。跨模块查询 Port（尤其 `GraphSearchPort`）必须在接口契约中显式接收服务端授权层构造的可信授权能力（opaque/branded，不可由业务调用方构造、不可伪造、调用方不能自定过滤扩大范围），不接受裸查询后由实现“内部可选”过滤。
- 验收必须包含三类负向测试（§10）：**间接泄漏**（节点/邻居/路径/搜索命中/子图截断/冲突计数不得推断不可见对象）、**证据权限继承**（实体可读不代表其引用文档/Passage/证据可读，需分别校验）、**异步任务权限**（执行时复核 Namespace、插件状态与资源当前可访问性）。

### 非目标（本期不做）

- AGE / Nebula / Neo4j 适配器与投影；图推理、社区发现、时态推理（阶段 4 以后另行立项）；跨 Namespace 资源共享或引用。
- 完整双时态历史回放（本期只保留修订历史与 `recorded_as_of` 查询，不宣称完整历史回放）；自动合并/自动发布（阶段 4 才做策略）。
- 通用规则推理引擎、可视化本体编辑器；跨语言实体对齐；全自动知识运营 Agent；插件/Tool/行业模板市场。

### 反目标（功能可用也算失败）

- 本体发布后历史对象语义被静默改变；未经预览/接受的升级影响图谱。
- 合并/拆分撤销丢失或覆盖后续人工修改；撤销后产生悬挂引用。
- 修订覆盖丢失过去认知；把有效时间查询宣传为历史回放。
- 自动行为（发布/合并）未经策略与审计；证据/本体校验被候选编辑或抽取绕过。
- 引入第二套存储/索引基础设施；跨模块直读数据库；前端 Undo 充当数据恢复手段。

## 4. 约束

- **架构**：遵循 `AGENTS.md` 与 Singer 分层；业务落 `packages/modules/<context>`（`semantic`、`extraction`、`curation`、`retrieval`、`chat`、`permission`），`backend/insgraph` 只装配；模块间走公开 Port，`retrieval` 不直读图谱表。
- **隔离**：单 Namespace 隔离；知识对象带 `org_id + namespace_id`；平台/行业本体全局（`org_id IS NULL`），客户本体带 `org_id` 不带 `namespace_id`；图谱 Namespace 内唯一图谱不变。
- **ID**：对外只用 `public_id`（Tag/Edge 沿用数值 `ontology_classes.id` / `ontology_relations.id`，baseline §11）；内部 `bigint` 不进 API、事件、日志；现有 deprecate 路由补 `target_public_id` 兼容。
- **迁移**：`docs/contributing/migration-spec.md` forward-only、Expand → Migrate → Contract；JSONB 只放扩展/快照并带 `schema_version`，核心查询/过滤/时间字段必须是真实列；新表带 `org_id`、`namespace_id`（或可推导父外键）与 `(namespace_id, status)` 索引。
- **本体版本语义**：baseline §11 仅适用于图谱本地 Tag/Edge 行就地 bump；通用平台/行业/客户本体使用不可变版本行 + 草稿行；图谱有效语义由不可变 EOV 绑定决定（§6.1）。
- **版本标识区分（强制）**：`ontology_family_id` 标识本体逻辑家族；`ontology_version_id` 标识某家族的一个不可变成员版本；`effective_ontology_version_id`（EOV）标识解析后的完整有效本体不可变快照；`ontology_binding_id` 标识图谱当前绑定关系。历史知识对象只引用 `effective_ontology_version_id`，不得用成员版本字段代替；成员表只引用不可变 `published` 版本行。
- **事件**：Outbox + 领域事件；事件类型唯一清单在 `V3_1.6_事件.md` 与 `packages/contracts/src/events/registry.ts`，新增先登记 schema 与样例；事件只含内部 id、计数、哈希等。
- **契约与权限**：先改 `packages/contracts` 再生成客户端；新路由执行 Namespace 读/写 ACL 与插件门控。

## 5. 方案选择（Approaches）

| 主题 | 方案 | 结论与理由 |
| --- | --- | --- |
| 本体版本与继承 | A. 父本体发布后子本体自动解析最新版本<br>B. 每个图谱锁定不可变有效本体版本（EOV），升级显式预览/接受<br>C. 复制类定义到客户层 | **选 B**。A 导致历史语义漂移；C 违反行业本体复用不复制数据；B 用成员引用 + 内容哈希 + 解析快照保证不可变，升级有影响报告。 |
| 逻辑身份 | A. 依赖具体版本行 id + 显示名匹配<br>B. 类/属性/关系引入稳定逻辑 key，版本定义与逻辑身份分离 | **选 B**。类重命名/版本克隆不改变逻辑身份；跨本体继承按 key 而非显示名匹配，冲突可校验。 |
| 合并/拆分 | A. 只写 `merged_into` 查询跟随<br>B. 物理重指引用的统一领域操作（Merge/Split/Revert）+ 对象级 before/after 变更集 + 事务内加锁/乐观版本校验的原子条件恢复<br>C. 后台异步重指 | **选 B**。A 使事实/事件/别名/证据不一致；C 引入最终一致窗口；B 可完整恢复、不覆盖后续修改且并发安全。 |
| 时间模型 | A. 完整双时态<br>B. 只做有效时间 `as_of`，PATCH 覆盖当前行<br>C. 保留修订历史 + 有效时间 `as_of` + 系统记录时间 `recorded_as_of`（`[start,end)`、不重叠、双参数取交集），明确边界 | **选 C**。A 本期过重；B 丢失历史认知；C 满足审计与正确性且明确产品边界。 |
| 消歧匹配 | A. PG 内级联规则（精确名/别名/属性/向量/邻居/LLM），可解释、可复现<br>B. embedding/LLM 全量两两判定<br>C. 外接 ER 引擎 | **选 A**。属性区分标识/普通并支持负向证据；邻居按关系权重；LLM 输出结构化解释并留快照；无新基础设施。 |
| 候选证据与重试 | A. 模型输出 quote，按文档版本+passage 哈希+偏移核验；块级输入哈希幂等<br>B. 维持整批 passage / 数组重试 | **选 A**。可追溯、重解析不漂移、重试不重复发布。 |
| 检索架构 | A. `semantic` 暴露 `GraphSearchPort`，`retrieval` 内 GraphRetriever 参与统一检索与意图加权<br>B. 独立 graph-search API<br>C. chat 内拼接 | **选 A**。统一入口/权限/降级/证据；索引是派生数据，可校验可重建；B/C 碎片化。 |
| GraphRAG | A. 阶段 4 后置，先完成检索/证据融合并经业务验证，带指标<br>B. 与检索同批做 | **选 A**。基础不可靠时多跳放大错误；定义证据支持率、错误关系传播率、引用准确率。 |
| 阶段组织 | A. 数据安全与语义底座→治理闭环→本体抽取→知识消费→高级运营<br>B. 按原 B1–B4 功能包 | **选 A**（评审意见）。避免模块接口都完成但语义未闭环。 |

## 6. 详细设计

### 6.1 本体版本、逻辑身份与有效本体锁定（G3）

#### 概念与模型

- **本体家族与版本**：新增 `ontology_families(id, public_id, layer, org_id, name, description, created_by, created_at)` 标识逻辑本体；`ontologies` 每行是一个成员版本，带 `ontology_family_id` 与版本号。`ontology_family_id`、`ontology_version_id`、`effective_ontology_version_id`、`ontology_binding_id` 四者含义不同，禁止混用（§4）。
- **不可变发布版本**：平台/行业/客户本体编辑在 `draft` 行（含子表类/属性/关系/规则）就地修改；`publish` 把 `draft` 行原地提升为 `published`，同家族旧 `published` 行置 `archived`，子表行不复制（id 稳定）；下次编辑由服务克隆最新 `published` 行为新 `draft`（子表行克隆）。部分唯一索引 `(ontology_family_id) WHERE status='published'`（兼容 `(layer, org_id, name)`）。**成员引用资格与历史引用有效性分离**：创建/升级 EOV 时新增成员只允许引用当前 `published` 的不可变版本行，`draft` 不可被引用，`archived` 不得被新增引用；已被 EOV 引用的版本后续转为 `archived` 时，**历史成员引用与解析继续有效**，`archived` 仅禁止创建新的成员引用；**被 EOV 引用的 `ontology_version` 内容本身永久不可变**：已发布/归档版本行（含类/属性/关系/规则子表）禁止 UPDATE/DELETE，`archived` 仅是生命周期状态变化而非内容可变许可，历史 EOV 引用同一版本 ID 时解析结果不得变化。
- **逻辑 key**：`ontology_classes.class_key`、`ontology_properties.property_key`、`ontology_relations.relation_key`（varchar，创建时生成后不可变）；跨版本克隆保持一致；同一本体家族继承链内 key 唯一标识同一逻辑类/属性/关系。显示名 `name` 可变（重命名仅改显示名，不改 key）；同名不同 key 视为两个逻辑项。
- **图谱本地本体**：`graph:<public_id>` 仍就地 bump 行版本（baseline §11），不提供通用 publish；其定义在生成 EOV 时物化进 `resolved_view`，不写入成员表（成员表只引用平台/行业/客户本体版本行）。
- **有效本体版本 EOV**（新增表）：
  - `ontology_effective_versions(id, public_id, org_id, namespace_id, graph_id, content_hash, resolved_view jsonb, created_by, created_at)`：某图谱某一时刻的有效本体不可变快照（EOV，即 `effective_ontology_version_id` 所指）。`resolved_view`（schema_version）为按家族父链当前 `published` 版本 + 图谱本地定义合并后的有效类/属性/关系/规则定义，并记录本次实际使用的每个成员 `ontology_version_id` 来源（layer + 家族 + 版本）；`content_hash` 对规范化 `resolved_view` 计算。历史 EOV 的解析只读自身 `resolved_view` 与成员引用，不再随家族最新 `published` 重新解析。
  - `ontology_effective_version_members(effective_version_id, ontology_version_id)`：成员引用；新增成员时只允许目标为不可变且当前 `published` 的版本行（插入时校验/触发器 + 发布版本内容不可变保证），不引用 `draft`、可变行或图谱本地行；成员行一旦写入不可 UPDATE/DELETE；目标版本后续转 `archived` 不使既有成员引用失效，且目标版本内容在发布后（含 `archived`）永久不可改删，保证同一 `ontology_version_id` 的历史解析结果稳定。数据库约束必须区分**插入时资格校验**与**历史引用完整性**，不得用持续要求 `status='published'` 的外键触发器或约束检查历史行。图谱本地定义仅在 `resolved_view` 中，并纳入 `content_hash`。
  - `knowledge_graphs.ontology_binding_id` 指向当前 EOV；`graph_ontology_binding_events(id, graph_id, from_effective_version_id, to_effective_version_id, change_kind initial|local_change|upgrade|rollback, actor_id, impact jsonb, created_at)` 记录绑定历史，**只追加不可改删**。图谱本地 Tag/Edge 写入与新建图谱同事务生成新 EOV 并更新绑定。EOV 行创建后永远不可变（禁止 UPDATE/DELETE），任何升级或回滚都只产生新 EOV/新绑定事件。
- **继承解析规则**：父子本体继承关系固定通过 `ontologies.parent_family_id` 引用 `ontology_families.id`（只表示家族父子关系，不存版本行 id；`ontology_classes.parent_id` 仅用于同本体类继承，与本体继承分离）。生成新 EOV 时先沿 `parent_family_id` 父链取各家族当时 `published` 版本解析，再把本次实际解析使用的每个 `ontology_version_id` 锁定写入 `ontology_effective_version_members` 与 `resolved_view` 来源；历史 EOV 只按其锁定成员与快照解析。有效本体解析器分层合并：按逻辑 key 匹配类/属性/关系，子层可新增项、收紧 `required`（false→true）、收紧 `enum_values`（子集），不可改类型、放宽必填/enum、删除继承项；跨本体类继承按 key，同本体子类通过 `ontology_classes.parent_id`；属性与关系同样走有效解析器并带来源追踪。冲突返回校验错误。
- **类变更规则**：重命名 = 改 `name` 保留 key；废弃 = 新版本中类置 `deprecated`，若当前图谱存在使用该 key 的实体则升级/发布阻塞并返回影响；拆分 = 新 key + 显式迁移任务（本期只做规则、阻塞与影响报告，不做自动拆分迁移）；同 lineage 内 key 冲突校验失败。

#### 升级流程（父本体升级不自动改变图谱）

1. 平台/行业/客户本体发布新版本后，绑定旧 EOV 的图谱被标记 `upgrade_available`（按父链最新 published 组合计算候选 EOV 定义）。
2. `GET /v3/graphs/:id/ontology-upgrades`：返回可升级候选（成员版本组合、`content_hash`）、**影响报告**（受影响实体/关系/事实/事件计数与 public_id 样例、新增必填/废弃类/规则新增违规、阻塞项）。
3. `POST /v3/graphs/:id/ontology-upgrades/accept`（body `{candidate_hash | target_member_ids, reason?}`）：仅当无阻塞性破坏时生成新 EOV 并切换 `ontology_binding_id`，写绑定事件与 `ontology.updated`；存在阻塞项返回 409 `ontology_upgrade_blocked` + 影响清单，用户先修正/改类再接受。
4. 历史对象（实体/关系/事实/事件/候选/抽取 run/发布记录）增 `effective_ontology_version_id` 记录创建/抽取时的 EOV（旧数据迁移为 NULL，逐步回填或标注 legacy）；升级不改写历史对象此列。`ontology_version_id` 只用于引用单个不可变本体成员版本，不得用来表示 EOV。当前校验/发布/编辑使用图谱当前绑定 EOV；发布记录快照记录本次校验使用的 `effective_ontology_version_id`。
5. 图谱绑定回滚为显式操作（`rollback`），同样出影响报告；回滚**不是修改或删除历史 EOV**：创建新的 `graph_ontology_binding_events` 记录，把 `ontology_binding_id` 重新指向此前已绑定且仍存在的 EOV；此前所有已接受升级及其 EOV 行、绑定事件全部保留，历史对象引用的 EOV 不变。回滚目标必须属于该图谱历史绑定；历史 EOV 及其成员引用永久有效（成员版本即使已 `archived` 也不影响解析，不按最新家族 published 重新解析）；只读目标 EOV 的 `resolved_view` 与成员；目标 EOV 或图谱不存在返回 404/409。

#### 本体管理与规则接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v3/ontologies?layer=&parent_family_id=&include_archived=` | 平台/行业全局只读 + 本组织客户本体；含版本、状态、家族信息 |
| POST | `/v3/ontologies` | 创建客户本体草稿（`layer=customer`；body `name, description?, parent_family_id?`）；平台/行业仅迁移/种子创建 |
| GET | `/v3/ontologies/:id` | 详情（含父家族、版本链） |
| PATCH | `/v3/ontologies/:id` | 仅 `draft` 可改名称/描述/`parent_family_id` |
| DELETE | `/v3/ontologies/:id` | 仅未被引用且未发布过的 `draft` 可删；其余 409 |
| GET/POST/PATCH/DELETE | `/v3/ontologies/:id/classes...`（含 `:classId/properties...`、`/relations...`、`/rules...`） | 类/属性/关系/规则维护；继承项只读（可收紧）；逻辑 key 创建后不可改 |
| POST | `/v3/ontologies/:id/validate` | 结构、循环、继承约束放宽、key 冲突、规则引用；返回 `{errors, warnings, impact}` |
| GET | `/v3/ontologies/:id/impact` | 影响报告 |
| POST | `/v3/ontologies/:id/publish` | 校验必须通过；阻塞返回 409 `ontology_breaking_change` + impact；通过后提升 `draft` 为 `published`，旧 `published` 置 `archived` |
| GET | `/v3/graphs/:id/ontology-view`（并扩展 tags/edges 响应 `inherited`/`source`） | 当前绑定 EOV 的有效本体：继承项只读 + 本地 Tag/Edge 可写 |
| GET/POST | `/v3/graphs/:id/ontology-upgrades`、`/accept`、`/rollback` | 升级预览与显式接受/回滚；接受生成新 EOV，回滚只追加新绑定事件指向历史 EOV，不修改/删除历史 EOV 与升级记录 |

规则 DSL：`ontology_rules.expr_json jsonb`（schema_version；旧 `expr` 列保留不读写）；支持属性值比较/范围/正则/枚举/条件必填、关系基数（至少/至多/唯一有效边）、事实有效期不重叠等声明式约束；保存时校验语法与引用；执行点：候选发布前、实体/关系/事实更新前、本体升级影响检查；违规 422 `ontology_rule_violation` 并列出规则与对象。

抽取遇本体非法（未知类/关系类型不匹配/predicate 解析失败/规则违规）：不再直接进 `failures` 丢弃——写候选并标 `validation_errors` 进入人工审核（可编辑修正）；仅模型输出畸形等不可恢复错误进 `failures`。

行业本体复用：平台/行业全局只读目录，客户本体通过 `parent_family_id` 引用本体家族，不复制数据；具体版本由 EOV 成员锁定。保留最小平台本体，另加一个示例行业本体种子用于多客户引用验收。

#### 前端

- 组织级「本体管理」页：本体列表/家族视图、类树（含父类/继承来源）、属性/关系/规则编辑、校验与影响报告、版本历史。
- 图谱「本体」视图：当前绑定的有效本体；继承项只读带来源层标签；本地 Tag/Edge 可编辑；升级可用提示、升级影响预览与接受/回滚入口。
- 节点/事实编辑弹窗按 EOV 展示必填、类型、枚举与规则错误。

### 6.2 实体治理（G1）

#### 别名接口

- `GET /v3/entities/:id/aliases`、`POST /v3/entities/:id/aliases`（`{alias}`）、`DELETE /v3/entities/:id/aliases/:aliasId`；`POST /v3/entities` 与节点更新可带 `aliases[]`。
- 归一化后同 Namespace 唯一（现有唯一键）；被其他实体占用返回 409 `alias_conflict` 并给出占用方 `public_id`，不自动合并；`source` 扩展 `manual | extraction | merge`。

#### 消歧匹配与候选

`ResolutionMatcher` 级联，产出 `(entity_a, entity_b, score, method, explanation)`：

| 层级 | method | 条件与评分 |
| --- | --- | --- |
| 1 | `exact_name` | 同 Namespace、同逻辑类、归一化名相同且均存活实体 |
| 2 | `alias` | 一方 canonical/别名与另一方 canonical/别名归一化相等；同逻辑类或一方缺类 |
| 3 | `property` | 同逻辑类：本体中标记 `is_identifier` 的属性（新增 `ontology_properties.is_identifier boolean`）一致 → 强匹配（高置信）；普通属性加权评分；**属性冲突作为负向证据扣分**，不得仅凭普通属性一致认定同一实体 |
| 4 | `embedding` | 同逻辑类，名称+描述向量余弦 ≥ 阈值（默认 0.86 可配） |
| 5 | `neighbor` | 已发布邻居按关系类型权重加权 Jaccard（`ontology_relations.match_weight` 可配）并排除标记为排斥/负向的关系类型（`ontology_relations.excludes_matching`）；阈值默认 0.5 |
| 6 | `llm` | 仅对 3～5 的 0.60～0.90 候选对，经模型网关判定；输出结构化 `{decision: same|different|uncertain, confidence, supporting_evidence[], contradicting_evidence[], reason}` |
| 7 | 人工 | 所有候选默认人工确认 |

- 候选表补列：`explanation jsonb`（schema_version，含匹配原因、LLM 结构化结果）、`match_input_hash`、`matcher_version`、`model_profile_id`、`prompt_version`、`decided_by`、`decided_at`、`reason`；重复命中保留更高 score/层级并更新解释；`(namespace_id, entity_a, entity_b)` 唯一，已拒绝不复活除非显式 `force=true`。
- 触发：`POST /v3/graphs/:id/resolutions/generate`（手动）与事件触发（实体/候选发布、合并、拆分、别名变更后对受影响实体重跑同步层；异步入队 `graph.resolve` 跑 4～6 层，队列按 Namespace 互斥，幂等键 `resolve:<graphId>:<entityId>:<stage>`）；LLM 判断保存模型/Prompt/输入实体快照哈希以复现。
- 向量存储用 `graph_search_vectors`（§6.7）；无 pgvector 时第 4 层降级不产出并记录。
- **自动合并不在治理阶段实现**：候选生成与人工治理在阶段 1；自动合并属阶段 4 策略能力，默认关闭。

#### 统一实体操作与变更集

合并、拆分、撤销均为领域操作，共享操作日志：

- `entity_operations(id, public_id, org_id, namespace_id, operation_type, status, idempotency_key, actor_id, actor_type, reason, before_snapshot jsonb, after_snapshot jsonb, reverses_operation_id, retry_of_operation_id, reverted_by_operation_id, revert_status, revert_summary jsonb, created_at)`，`operation_type IN ('merge','split','revert_merge','revert_split')`，`status IN ('completed','reverted','partially_reverted')`（**无 `failed` 状态**：原始操作失败整笔回滚不留记录；反向操作均未恢复任何项时按失败返回且不落反向操作记录）；`idempotency_key` 在 Namespace 内唯一。**不可变业务内容与受约束生命周期投影分离**：业务内容（`operation_type`、操作者、原因、before/after 快照、`reverses_operation_id`、`retry_of_operation_id`、`created_at` 等）只 INSERT 不可修改；生命周期投影仅限 `status`、`reverted_by_operation_id`、`revert_status`、`revert_summary` 由反向操作原子更新——原操作 `status` 只能单调 `completed → partially_reverted → reverted`，`reverted_by_operation_id` 仅在全部对象最终恢复完成后指向最后成功的反向操作；此外禁止 UPDATE/DELETE。投影也可由反向操作推导，但持久化列必须与推导一致。
- `entity_operation_changes(id, operation_id, target_type, target_id, target_public_id, change_action, before_state jsonb, after_state jsonb, before_version bigint, after_version bigint, revert_status, revert_result jsonb, created_at)`，`target_type IN ('entity','relation','fact','event','alias','evidence_link')`；`state` JSONB 带 schema_version，包含完整业务字段（status、merged_into、version、归属实体、evidence links 等）；before/after 快照与版本不可修改；每个对象独立的 `revert_status IN ('pending','restored','conflict')` 与 `revert_result` 是受约束的对象级恢复投影（`pending → restored` 或 `pending → conflict → restored/conflict`），由反向操作更新，**不得用原操作整体状态替代对象级状态**；冲突项必须显式记录，不得静默跳过。每次反向操作自身也生成 `entity_operations` 行与独立变更集记录本次尝试结果、关联原操作/上次反向操作；原操作变更集对象级投影反映累计最新恢复状态。
- **两个层次的事务语义**：原始 `merge`/`split` 是原子领域操作，必须在单个事务内整体提交；任一对象写入失败则整笔回滚并返回错误，不落操作记录、变更集或半成品关系/事实/证据，不存在“只合并了一半却标成功”的状态。反向 `revert_merge`/`revert_split` 才允许条件恢复与部分成功，`status` 为 `reverted` 或 `partially_reverted`；不得把部分成功语义混入原始合并/拆分。

**合并**（`POST /v3/resolutions/:id/merge` 或 `POST /v3/entities/:id/merge` body `{into, reason}`）：

1. 校验同 Namespace、同逻辑类、均未合并、乐观锁；在**单个事务**内按固定锁顺序锁定全部受影响对象并记录双方实体完整 before_state 与版本号。
2. 重指：关系 subject/object → canonical（重指后自环置 `deprecated`；同类型有效区间重叠的重复边保留先发布者，其余 `deprecated` 并汇证据）；事实 subject → canonical（重叠不同值标 `conflicted`，不覆盖旧值）；事件 subject → canonical；别名迁到 canonical，canonical 已有同归一化别名/merged 名时补 merged 名为别名（`source='merge'`），冲突别名丢弃；`evidence_links` 实体目标重指 canonical；对每个受影响对象记录 before_state/after_state。
3. merged 实体 `merged_into=canonical`、`status='merged'`、`version+1`（保持 `status='merged' ⇔ merged_into IS NOT NULL`；原 status、原 `merged_into` 与 visibility 记录于变更集）；写 `entity_operations`+`entity_operation_changes`；候选标 `published`（兼容旧 `accepted` 映射）；发 `entity.merged`/`entity.updated`。以上全部在同一事务提交，任一步失败整笔回滚（关系、事实、事件、别名、证据链接与操作日志均不落半成品）。不得用 `deprecated` 表示合并。

**拆分**（`POST /v3/entities/:id/split`，兼容旧 `names[]`）：

```json
{"reason":"...","splits":[{"name":"...","merged_entity_public_id":"...?","relations":["..."],"facts":["..."],"events":["..."],"aliases":["..."]}]}
```

- 目标实体：提供 `merged_entity_public_id` 且其 `merged_into=source`、`status='merged'` 时恢复原状态（按变更集恢复原 `status`、`merged_into` 与版本约束，`version+1`；不得恢复为 `deprecated`）；否则新建同逻辑类实体（继承 source 可见性，`effective_ontology_version_id` 用当前绑定 EOV）；未指定任何迁移项时只建/恢复实体。
- 校验所选对象属于 source 且同 Namespace；重指后按合并同样规则处理自环/重复/事实冲突/别名唯一性；每个对象记录 before/after_state；拆分同样在单个事务内整体提交，任一对象失败整笔回滚，不允许部分拆分成功。

**撤销（原子条件恢复）**：`POST /v3/entity-operations/:id/revert`：

- 在**单个数据库事务**内执行；多对象锁定按稳定顺序：固定对象类型顺序 `entity → relation → fact → event → alias → evidence_link`，同类型内按内部 `target_id` 升序加行级锁（`SELECT ... FOR UPDATE`），并以 `before_version/after_version` 乐观版本校验；锁定、版本校验与状态恢复在同一事务完成，比较后不得有并发修改窗口。
- 设置事务超时（`lock_timeout`/`statement_timeout`）与死锁重试策略（有限次数、退避）；重试必须幂等：请求携带 `idempotency_key`，重试复用同一操作记录与结果，已提交成功的操作按幂等键返回原结果，不重复写变更集或版本号。
- 校验该操作未被撤销、无后续冲突性操作（canonical 未再被合并等）；逐条比较受影响对象当前状态与 `after_state` 且 `version == after_version`：完全一致才恢复 `before_state`（恢复后版本递增；实体恢复原 `status`/`merged_into` 并保持 merged 不变量）；已被后续修改/人工调整/二次合并/版本变化的项不覆盖，**持久化为显式冲突状态**（`revert_status='conflict'` + `revert_result` 存当前状态与 diff），不得静默跳过。
- 允许部分成功：全部成功为 `reverted`，部分成功为 `partially_reverted`，均落 `revert_summary`；每个 `entity_operation_changes.revert_status/revert_result` 独立记录对象级恢复结果。首次撤销调用 `POST /v3/entity-operations/:id/revert`（`:id` 为原始 merge/split 操作；body 带 `idempotency_key`）生成新的反向操作（`revert_merge`/`revert_split`，`reverses_operation_id` 指向原始操作，`retry_of_operation_id = NULL`）与独立变更集；原操作仅全部成功时才写 `reverted_by_operation_id` 并置 `reverted`。
- **部分恢复后的重试**：剩余冲突项可由用户处理冲突后再次调用同一接口 `POST /v3/entity-operations/:id/revert`（仍以原始操作为 `:id`，body 使用新的 `idempotency_key`）；每次重试生成新的反向操作：`reverses_operation_id` 始终指向原始 merge/split（保证可追溯），`retry_of_operation_id` 指向紧邻的上一次反向操作；历史尝试与结果全部保留。重试按对象当前 `revert_status` 分支处理：
  - `restored`：直接幂等跳过，不重写对象、不重复递增版本。
  - `conflict`：重新读取当前权威对象状态、版本及与 `before_state`/`after_state` 的差异。
  - 重读后仍不满足恢复条件：保留 `conflict` 与最新差异，绝不覆盖新的人工修改。
  - 原冲突表象消失：**不得直接视为可恢复**，必须重新通过完整恢复条件校验（当前权威状态与 `after_state` 一致、`version == after_version`、无后续冲突性操作）后才写 `before_state`；校验不通过仍保持 `conflict`。
  - 全部对象恢复后原操作 `status` 从 `partially_reverted` 变为 `reverted`，`reverted_by_operation_id` 指向最后成功的反向操作。
- **重试幂等**：相同 `idempotency_key` 重复/死锁重试返回同一反向操作与结果，不新建操作、不重复写变更集或递增版本；不同 key 才创建新的重试反向操作。重试请求不得修改原始操作或历史反向操作的不可变业务内容。
- 并发场景：另一请求先修改对象时，撤销事务要么在锁等待后看到新版本并判为冲突，要么提交后使对方基于旧版本的写入因乐观锁失败（409），不得发生覆盖。
- 响应返回 `{operation_status, restored[], conflicts:[{target, diff}]}`；均未恢复任何项时按失败返回错误且不落反向操作记录；历史遗留（本设计前）的合并无变更集，撤销返回 409 `operation_not_revertable`。

#### 前端

- 图谱「治理」页签/消歧中心：候选列表（双方实体卡片、类、别名、属性对比、匹配方法/分数/解释与证据、LLM 理由）、筛选、合并/拒绝；合并/拆分历史与撤销（冲突项展示 diff 与需人工处理项）。
- GraphInspector 节点面板：别名增删；「与节点合并」选择器（搜索同 Namespace 同逻辑类或选候选）；「拆分」弹窗（勾选迁移的关系/事实/事件/别名）；操作历史入口。
- 合并后画布刷新为 canonical，旧 public_id 解析跳转。

### 6.3 事实与事件（G2）

#### 时间模型与修订历史

明确两个时间轴、统一边界与产品边界：

- **有效时间（valid time）**：事实 `valid_from`/`valid_to`，事件 `occurred_at`/有效期；`as_of` 按现实世界成立时间过滤。所有时间区间统一左闭右开 `[start, end)`（含 `valid_from`/`valid_to`、`recorded_at`/`superseded_at`、查询 `from`/`to`）。
- **系统记录时间（transaction time）**：`recorded_at` / `superseded_at`；`recorded_as_of` 按系统当时认知查询修订版本，命中条件 `recorded_at <= t AND (superseded_at IS NULL OR t < superseded_at)`；`superseded_at IS NULL` 表示当前系统认知版本。
- **同事实记录区间不重叠**：同一逻辑事实的修订记录时间区间不得重叠；数据库以 `EXCLUDE USING gist (fact_id WITH =, tstzrange(recorded_at, COALESCE(superseded_at, 'infinity'), '[)') WITH &&)` 或等效约束保证（事件同理）。同一事实/事件的 PATCH、撤销、恢复、冲突处理必须通过事实/事件单行锁（或版本乐观锁）串行化，在同一事务内写新修订并把前一修订 `superseded_at` 设为同一时间戳，避免并发产生重叠/空洞。
- **双参数组合语义**：`as_of` 与 `recorded_as_of` 同时传入时执行两个维度交集过滤，语义为“系统在 `recorded_as_of` 时所掌握的、在现实时间 `as_of` 有效的事实/事件”。例：`as_of=2026-01-01` 且 `recorded_as_of=2026-02-01`，返回在 2026-02-01 认知下仍被系统认为于 2026-01-01 有效的版本（先按记录区间命中修订，再按有效区间命中）。

本期不做完整双时态历史回放，但**不得覆盖丢失历史认知**：

- 新增 `fact_revisions`：`(id, fact_id, version, org_id, namespace_id, subject_id, predicate, property_key, property_id, object_type, object_value, value jsonb, valid_from, valid_to, recorded_at, superseded_at, change_kind, changed_by, reason, created_at)`；`change_kind IN ('publish','update','deprecate','restore','conflict_mark')`。当前 `facts` 行保存当前状态，每次变更追加修订并给前一修订写 `superseded_at`；`public_id` 为逻辑事实身份跨修订稳定。
- 新增 `event_revisions`：同结构含 `event_type, subject_id, occurred_at, properties`，`change_kind` 同上。
- `facts`/`events` 补 `version integer NOT NULL DEFAULT 1`、`updated_by`、`effective_ontology_version_id`；事实增 `property_key`、`property_id`（可空兼容旧数据；新写入必须解析到有效本体属性，否则 422 `unknown_predicate` / 候选 `validation_errors`）。
- 迁移为现存事实/事件回填首条修订（version=1，superseded_at NULL，recorded_at=原 recorded_at），并校验无重叠区间。

#### 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v3/facts/:id`、`GET /v3/events/:id` | 详情：当前值、有效期、记录时间、证据、版本、冲突、来源候选 |
| PATCH | `/v3/facts/:id`、`PATCH /v3/events/:id` | body 带 `version` 乐观锁；事务内锁事实/事件行串行化；本体/规则校验；追加新修订（旧修订写同一时间戳 `superseded_at`）；写 publish_record `update` |
| POST | `/v3/facts/:id/deprecate`、`/v3/events/:id/deprecate` | 置 `deprecated`、追加修订、写发布记录、发 `fact.deprecated`/`event.deprecated` |
| GET | `/v3/facts/:id/revisions`、`/v3/events/:id/revisions` | 修订历史列表（含 valid/recorded 区间、操作人、原因） |
| GET | `/v3/facts`、`/v3/events` | 过滤：`subject`、`predicate`/`event_type`、`as_of`（有效时间）、`recorded_as_of`（系统记录时间，按 `[recorded_at, superseded_at)` 命中修订，`superseded_at IS NULL` 视为无限上界）、两参数同时传入时做两维度交集过滤、`from`/`to`（`[from, to)`）、游标分页；默认只返回当前 `published` 状态行，`include_deprecated`/`revisions=true` 可查历史 |
| GET | `/v3/graphs/:id/nodes/:nodeId/timeline` | 节点时间线：主体事实/事件 + 入出关系有效期，支持 `as_of` 与 `recorded_as_of` |
| GET | `/v3/graphs/:id/conflicts` | 冲突中心：事实冲突对（public id、值、有效期、证据、已有处理记录）、关系冲突/重复摘要 |
| POST | `/v3/graphs/:id/conflicts/resolve` | body `{fact_a, fact_b, action: keep_a|keep_b|deprecate_both|mark_review, reason?}`；动作写 publish_records/修订，不静默覆盖；幂等 |

冲突不建新表：由已发布事实有效区间重叠且值不同实时计算（与现有 `GET /v3/facts/conflicts` 同定义）；`mark_review` 通过标 `conflicted` + 审核记录承载。节点详情 `GET /v3/graphs/:id/nodes/:nodeId` 扩展返回 `facts/events/aliases/merged_into` 摘要并支持 `as_of`/`recorded_as_of`；节点列表支持 `q`、`tag_ids[]`、`as_of`。

#### 前端

- 节点面板事实/事件/修订历史页签（按有效时间或系统记录时间切换，标签清晰注明）；新增/编辑/撤销弹窗带本体字段校验。
- 图谱表格视图事实/事件列表与过滤；冲突中心并排对比处理。
- 发布历史可查看 fact/event 修订与差异（只读）。

### 6.4 抽取与审核增强（G4）

#### 数据模型

- `extraction_runs`：补 `effective_ontology_version_id`、`max_input_chars`、`retry_count`、`run_snapshot jsonb`（schema_version）、`output_snapshot_ref`（模型原始响应与解析后结果的对象存储引用或内联 JSONB 上限，附内容哈希）。`run_snapshot` 固化可审计复现要素：`document_version_id` 与内容哈希、Passage 集合哈希、`effective_ontology_version_id`、`model_profile_id` 及解析后的模型/供应商/模型版本、`prompt_version` 与 prompt 模板内容哈希、渲染后 prompt 哈希、参数、输出 schema 版本、pipeline 版本。**实际输出必须持久化**：模型原始响应、解析后输出快照（块级/运行级）与失败错误原文（脱敏后）随 run/块落库或写入受控对象存储并记录哈希，不只保存输入快照。唯一索引改为 `(document_version_id, pipeline_version, prompt_version, model_profile_id) NULLS NOT DISTINCT`。**复现边界**：可审计复现 = 可还原当时输入/模型配置/Prompt/参数/实际输出，用于审计与对比；确定性重放 = 仅确定性算法在相同输入与代码版本下重建相同结果，不做 LLM 输出一致承诺。
- 新增 `extraction_run_blocks(id, run_id, block_index, input_hash, passage_ids bigint[], status, attempt, error, output_snapshot jsonb, output_content_hash, created_at, updated_at)`，`status IN ('queued','running','succeeded','failed','skipped_budget')`，唯一 `(run_id, block_index, input_hash)`：重试按块执行，成功块不再跑、候选不重复；每块持久化模型原始响应与解析后输出（或受控存储引用+哈希）；运行前按 `max_input_chars` 预算把超限块标 `skipped_budget`，全部块处理完仍有 skipped 则 run 为 `budget_exceeded`（已产出候选保留）。
- `candidates`：补 `version`、`edited_by`、`edited_at`、`validation_errors jsonb`、`effective_ontology_version_id`；payload 的 `evidence_spans` 绑定 `document_version_id`、`passage_public_id`、`passage_content_hash`、`quote`、`start_offset`、`end_offset`。`start_offset`/`end_offset` 统一以 **Unicode Code Points** 计量、左闭右开 `[start, end)`，跨语言实现（TS/JS 需按 code point 而非 UTF-16 code unit 计算）必须一致；无效或越界偏移记 `validation_errors`。
- 新增 `candidate_edits(id, candidate_id, version, payload jsonb, reason, edited_by, created_at)` 只追加。
- 新增 `candidate_publications(id, candidate_id, target_type, target_id, target_public_id, link_kind, publish_record_id, created_at)`，`link_kind IN ('created','merged_into','split_into','updated')`：候选→正式对象身份映射；发布写入时落映射，合并/拆分产出的关联对象补 `merged_into/split_into`；正式对象历史可反查来源候选。

#### 抽取参数、预算、快照与重试

- `POST /v3/graphs/:id/extractions`：`document_ids?`/`document_version_ids?`、`model_profile_id?`、`prompt_version?`（默认 v1）、`max_input_chars?`（默认 200000，上限 2,000,000）；model profile 经模型网关校验为 `extraction` 场景可用；落 run 与 `run_snapshot`；幂等键含模型 profile。
- 逐候选证据：模型必须输出引用 quote（可带 passage 序号）；runner 在对应 Passage 内容中做子串核验（按 Unicode Code Point 与 `[start, end)` 计算偏移），通过则绑定该 Passage 的 `document_passage` 证据并记录版本/哈希/偏移；核验失败记 `validation_errors` 并回退该批次全部 Passage 证据，不丢弃候选；文档重解析产生新版本后，旧证据仍按旧 `document_version_id` + 哈希可追溯。
- `POST /v3/extractions/:id/retry`：仅 `failed`/`budget_exceeded`；重入队未成功块（`failed`/`skipped_budget`），参数不变（改参数走新触发建新 run）；运行/成功返回 409；队列幂等键 `extract-block:<runId>:<blockIndex>:<inputHash>:<attempt>`；失败块重试与发布幂等由块状态和候选发布映射保证。
- 抽取批次/候选列表补分页与 `status`、`target_type`、`has_validation_errors` 过滤；图谱抽取列表返回文档标题/版本与运行状态供前端选文档重抽。

#### 候选编辑与审核

- `PATCH /v3/candidates/:id`（body `{payload, version, reason?}`）：仅 `proposed`/`under_review`/`conflicted` 可改；按抽取输出 schema + 当前图谱绑定 EOV 的本体与规则校验（含 predicate/关系 key 解析）；通过后写 `candidate_edits`、更新 payload/payload_hash/version/edited_*、清 `validation_errors`、更新 `evidence_spans`（引用的 passage 必须属于该候选批次与同 Namespace）；非法返回 422 指出字段；与其他候选 payload_hash 冲突返回 409。
- 审核 approve/publish 用候选当前 payload 再次校验本体/规则/冲突；发布写 `publish_records` 快照（§6.6）与 `candidate_publications`；本体非法候选可在审核中编辑修复。
- 前端 ReviewPanel：运行/文档选择器（状态与重试）、候选编辑弹窗（四类目标字段、本体校验错误提示、证据 quote/页码/偏移高亮）。抽取详情展示 `run_snapshot` 可复现要素与块进度。

### 6.5 图探索与编辑（G5）

#### 查询

- `POST /v3/graphs/:id/paths`：`{from, to, max_depth(1..5 默认 3), limit(1..20 默认 5), direction?, edge_type_id?, as_of?, recorded_as_of?}`；按长度升序返回最短路径集合 `{paths:[{nodes, edges, length}], truncated}`；CTE 用路径数组 `NOT (edge.id = ANY(path))` 防环；`statement_timeout` 5s（可配）；命中 limit/深度上限返回 `truncated=true`。
- `POST /v3/graphs/:id/subgraph`：`{start_ids[1..50], depth(1..3), direction?, edge_type_id?, tag_ids?[], as_of?, limit(1..500)}` → `{nodes, edges, truncated}`；复用多起点 CTE。
- 查询统一：`trace_id`（响应头）、`truncated`、超时配置；只返回 `published` 且未合并节点；权限过滤与 P0 同一抽象；不可见对象不得影响计数/路径/截断信号（间接泄漏测试）。
- 节点搜索：关键词由名称/别名/属性文本（tsvector/trigram）匹配；语义/混合模式走 §6.7 图谱检索接口 `GET /v3/graphs/:id/nodes/search?q=&mode=keyword|semantic|hybrid`。
- 列表返回统一游标、`aliases`、`effective_ontology_version_id`（不对外暴露内部名时可省略）；节点详情支持 `as_of`/`recorded_as_of`（同时传入时按 §6.3 交集语义）。

#### 实体/关系更新与变更

- `PATCH /v3/graphs/:id/nodes/:nodeId`（及 `PATCH /v3/entities/:id`）：可改 `class`（body 用逻辑 key/公开类标识）、`visibility`、`aliases`、`properties`、`name`。改类前按当前绑定 EOV 校验现有关系/事实/规则兼容性，不兼容返回 409 `class_change_blocked` + 受影响对象 public_id 列表；变更写 publish_record 快照。
- `PATCH /v3/graphs/:id/relations/:relationId`：可改关系类型、有效期、属性、可见性；同校验。
- 删除：普通编辑允许删除无引用对象；已发布知识优先 deprecate；`DELETE` 成功后写 publish_record `delete` 快照，支持恢复生成新对象（`restored_from`）。

#### 批量操作（预览 + 事务模式）

- `POST /v3/graphs/:id/bulk/preview`：body 同 bulk，返回逐项可执行性、受影响对象与阻塞原因，供确认前展示。
- `POST /v3/graphs/:id/bulk`：`{op, target_type, ids[], patch?, mode?}`，单次 ≤200；事务模式：
  - `update_visibility`：默认部分成功，返回 `{succeeded, failed[]}`；
  - `update_class`：先预检，默认部分成功（失败项列原因）；
  - `deprecate` / `delete`：默认先预检、存在阻塞项则整批拒绝并返回明细；显式 `mode='partial'` 才部分成功；
  - 合并/拆分不进批量接口，每个合并/拆分是独立原子领域操作。

#### 撤销/重做的边界

- 前端会话撤销/重做栈仅覆盖画布普通编辑（新增/修改/删除节点与关系，最多 50 步，不跨刷新持久化），通过反向 API 调用实现。
- 服务端操作日志负责治理操作恢复：合并/拆分/撤销合并/撤销拆分（`entity_operations`）、本体升级（绑定事件）、知识发布/修订/撤销/删除恢复（`publish_records` 快照）。前端 Undo 不作为这些操作的恢复手段。

#### 导出

- `GET /v3/graphs/:id/export?format=json`：`{schema_version, graph, ontologies:{local, inherited_refs}, entities[], relations[], facts[], events[]}`，仅 published，引用用 public_id，顺序稳定；与导入解析器 round-trip 兼容。
- `format=csv`：实体与关系（对齐 QuickImport CSV 列）；完整导出用 JSON。

#### 前端

- 画布：框选/多选、批量预览与执行、会话撤销/重做；节点/关系改类型与可见性；多起点子图；路径分析弹窗高亮；导出下载。
- 表格/全局视图：按类型/可见性/时间点过滤，展示事实/事件/别名/来源候选。动作均经权限与 EOV 校验。

### 6.6 发布治理与事件（G7）

#### 发布快照与恢复

- `publish_records` 扩展：`action` 追加 `update`、`delete`、`restore`（保留 `publish`/`deprecate`）；新增 `snapshot_before jsonb`、`snapshot_after jsonb`（schema_version）、`effective_ontology_version_id`、`auto boolean DEFAULT false`、`actor_type varchar(16) DEFAULT 'user'`、`policy_hash varchar(64)`；`published_by` 系统操作可空。
- 写入点：publish、deprecate、update（PATCH）、delete、restore、冲突处理动作；合并/拆分/撤销走 `entity_operations`（不重复写 publish_records，但相关对象版本变化写事件）；本体发布/升级走绑定事件与发布行，不写 publish_records。
- 接口：`GET /v3/graphs/:id/publish-records` 支持 `target_type`/`target_public_id`/`action`/游标；`GET /v3/publish-records/:id` 返回快照差异；`GET /v3/entities/:id/history`（关系/事实/事件同理）返回发布/修订/关联操作记录与来源候选；`POST /v3/publish-records/:id/restore` 以快照恢复为新版本（对象存在则更新 `version+1`，已删除则新建并记 `restored_from`），写 `restore` 新记录，恢复前重新校验权限/EOV/规则/冲突。
- `/v3/graphs/:id/deprecate` 接受 `target_public_id`（保留 `target_id` 兼容）。

#### 审核权限与自动策略

- 审核接口（approve/reject/publish）要求 Namespace `write` + 插件门控；新增图谱配置 `prevent_self_review`（默认 false）与 `require_reviewer_role`（`manager`），通过 `permission` 暴露的 `NamespaceRolePort` 查询主体绑定；禁止候选创建者/抽取触发者本人 approve/publish（403 `self_review_forbidden`），系统自动操作不受限。
- **自动发布策略与自动合并归入阶段 4**：图谱级 `publish_policy`（`auto_publish`、`confidence_threshold`、`auto_publish_targets`、`auto_publish_exclude_classes`、`require_evidence`、`auto_merge`）默认关闭；开启后高置信、有证据、无校验错误/冲突的抽取候选自动发布（写 `auto=true`、`policy_hash`、`reason='auto_publish'`）；自动合并仅限高置信 `exact_name`/`alias` 同逻辑类候选，写操作日志 actor=system。策略接口 `GET/PATCH /v3/graphs/:id/publish-policy`、`graph.publish_policy.updated` 事件在阶段 4 落地。

#### 事件清单（V3_1.6 登记 + contracts schema/样例）

- 已有清单落地生产端：`entity.created/updated/merged/deleted`、`relation.created/updated/deleted`、`fact.proposed/published/deprecated`、`event.published`、`ontology.updated`、`review.decided`、`evidence.created/invalidated`。
- 新增：`fact.updated`、`event.created/updated/deprecated`、`graph.publish_policy.updated`（阶段 4），以及本体升级/绑定事件复用 `ontology.updated`（payload 含图谱 id、EOV、change_kind、content_hash，不含定义明文）。
- 事件信封与幂等遵循 1.6；下游消费者：图谱检索索引失效/重建（`graph.index`）、chat 图谱上下文缓存失效、未来派生投影；生产者与业务写同事务写 outbox。

### 6.7 检索与对外能力（G6）

#### 派生索引与 GraphSearchPort

- 权威数据始终是 `entities/relations/facts/events` 与本体表；向量/关键词索引为派生：
  - 新增 `graph_search_vectors`（pgvector 条件建表，模式同 `memory_vectors`）：`(id, org_id, namespace_id, target_type, target_id, target_public_id, target_version, content_hash, model_profile_id, embedding vector(1024), status active|stale|building, indexed_at, updated_at)`；唯一 `(namespace_id, target_type, target_id, model_profile_id)`；关键词检索使用源表 tsvector/trigram 索引，无 pgvector 时 semantic 模式降级并标 `degraded:'vector_unavailable'`。
  - **事务性 Outbox**：发布/修订/撤销/合并/拆分/删除/候选发布等业务写入与 outbox 记录在**同一数据库事务**提交（复用框架 Outbox 基础设施，不新增通道）；事务提交成功则事件必可被投递，失败则业务与事件一起回滚。
  - **幂等消费与版本防覆盖**：Outbox 消费者按事件幂等键去重，触发 `graph.index` 队列重算/失效；每个索引任务携带 `target_version` 与 `content_hash`，写入索引前再次读取权威对象校验 `version`/`content_hash`（构建后、落库前校验），不匹配则丢弃本次写入并重排；旧版本任务不得覆盖新版本索引（比较 `target_version`，只能前进不能回退）；删除/撤销/合并将旧索引标 `stale` 或移除。
  - **读路径版本校验（一致性窗口内不得返回旧知识）**：检索命中索引后必须读取/校验权威对象的当前 `version`、`status` 与 `content_hash`，索引的 `target_version`/`content_hash` 与权威不一致时不得作为有效知识参与召回、聚合、计数、重排或答案；新索引尚未完成时允许降级到权威数据查询或暂时不返回该对象，并在响应中标记 `index_stale_fallback`/`degraded`；撤销/删除/合并写路径同步使旧索引 `stale`，读路径仍以权威版本为准，确保 Outbox 最终一致窗口内不返回旧对象。
  - **定期一致性校验**：`graph.index.verify` 周期/运维触发任务比对权威 `version/status/content_hash` 与索引，修复缺失、过期或孤儿索引并暴露指标；大 Namespace 分批游标执行避免长事务。
- `semantic` 暴露 `GraphSearchPort`，**授权上下文是必需契约而非可选参数**：
  ```ts
  search(params: { query: string; kinds?: GraphKind[]; mode?: 'keyword'|'semantic'|'hybrid'; limit: number; cursor?: string; as_of?: string },
         auth: AuthorizedGraphReadContext): Promise<GraphSearchResult>
  interface AuthorizedGraphReadContext { orgId: bigint; namespaceId: bigint; actorId: bigint; readFilter: ReadFilter; permissionVersion: string; }
  ```
  - **构造边界**：`AuthorizedGraphReadContext` 是仅由服务端授权层（应用层结合已认证主体与 `permission` 模块）构造的**可信授权能力**，不是普通公开参数类型；对外暴露 opaque/branded 类型且构造函数不公开，业务调用方不能自行创建、拼装或传入任意 `ReadFilter`；HTTP body/调用方输入不得参与 `readFilter` 构造或放宽可见范围。Port 入口必须校验能力来源/签名/绑定主体与权限版本，缺失、伪造、Namespace 不匹配或权限版本失效一律 fail-closed 拒绝；Port 不接受可扩大可见范围的原始 SQL/过滤条件。`GraphSearchPort` 必须在数据库查询、分组计数、分数聚合、重排、token 预算之前应用 `ReadFilter` 与 `visibility=restricted` 行级过滤。
  - 返回实体/关系/事实/事件分组结果、分数与证据摘要；`mode=keyword|semantic|hybrid`；命中项携带并校验索引 `target_version`/`content_hash`，版本不一致按上述降级策略处理。
  - 引用证据由证据自身的授权上下文（文档/Passage/证据 ACL，可复用 `EvidenceAuthorizer`/`ReadFilter`）独立校验后才可出现在摘要/结果/答案中；实体可读不代表证据可读。
  - `GraphRetriever` 只能通过 `GraphSearchPort` 访问图谱数据，禁止直接导入 `semantic` 仓储或查询图谱表；契约测试覆盖伪造/缺失授权、跨 Namespace、restricted 行计数/聚合泄漏与证据 ACL 独立校验。
- `POST /v3/graphs/:id/search-index/rebuild`（重建，仅管理权限）。

#### 统一检索与意图权重

- `retrieval` 新增 `GraphRetriever`（实现现有 Retriever Port），通过 `GraphSearchPort` 调 `semantic`；`/v3/retrieval/query` 在 Namespace 启用 `semantic.graph` 且请求允许知识类型时合并图谱结果，与 Passage 结果一起走现有 RRF/rerank/token 预算；结果项新增 `kind: entity|relation|fact|event`，证据与引用格式与文档一致。插件停用或 Port 不可用跳过图谱检索器并标 `degraded`；图谱结果为空不算失败。
- RRF 不默认均权：检索计划层加入**意图与知识类型权重**——精确事实型问题（如“某公司的法人是谁”）提高 fact/relation 检索器权重与精确匹配优先；解释/综述型问题保留文档与关系扩展权重；权重可配置并有评估用例。意图判定先采用规则/轻量策略，后续可接模型。
- 权限：图谱结果与引用证据分别按文档/Passage/证据权限过滤（依赖 P0 证据权限继承）。**ACL 必须在检索聚合、计数、重排、证据拼接和答案生成之前生效**：调用方必须向 `GraphSearchPort` 传入服务端构造的 `AuthorizedGraphReadContext`（含 `ReadFilter`），Port 在查询/聚合前应用过滤与证据独立 ACL，使不可见对象不参与分组计数、分数融合、rerank、token 预算与最终答案上下文；不得先取全量再在最终返回时过滤，`GraphRetriever` 不得绕过 Port 直读图谱表。
- MCP/SDK：注册缺失工具 `list_entities`、`list_relations`、`list_facts`、`list_events`、`get_entity`、`search_graph`（含路径/子图参数），复用 `/v3` 路由与权限；先改 `packages/contracts`（OpenAPI/SDK/事件）再生成客户端。

#### GraphRAG（阶段 4 后置）

- 阶段 3 先交付：实体关键词检索、实体语义检索、关系/事实检索、邻居扩展、证据融合与引用，并经过真实业务验证。
- GraphRAG 作为阶段 4 独立子项：检索计划支持从命中实体扩展 1～2 跳关系/事实/事件，与文档证据一起进入回答；验收必须包含**答案证据支持率、错误关系传播率、引用准确率**指标基线，不能只看召回率；不新增独立 API。

### 6.8 知识消费（Chat / MCP）

- `chat` 图谱模式已有；统一检索结果项通过 `context` 引用装配消费（证据签名与文档一致），不在 chat 内直查图谱表；图谱停用/不可用降级不影响普通问答。
- MCP 补齐见 §6.7；SDK 类型与工具定义随契约生成，不手写重复逻辑。

## 7. 数据与迁移要点

迁移按阶段拆分、随阶段提交（forward-only；文件序号计划阶段定稿）：

1. **阶段 0（语义底座）**：`ontology_families`；`ontology_effective_versions`、`ontology_effective_version_members`（插入时成员仅允许引用当前 `published` 版本行，成员行不可改删，目标版本后续 `archived` 不改写既有成员引用）、`graph_ontology_binding_events`（只追加）、`knowledge_graphs.ontology_binding_id`；`ontologies.ontology_family_id/version` 与 `ontology_classes.class_key`、`ontology_properties.property_key/is_identifier`、`ontology_relations.relation_key/match_weight/excludes_matching`、`ontologies.parent_family_id/description/published_at/created_by`、`ontology_rules.expr_json`、同家族唯一 published 部分索引、行业种子本体；`entities/relations/facts/events/candidates/extraction_runs.effective_ontology_version_id`、`entities.class_key`、`relations.relation_key`、`facts.property_key/property_id`；实体状态归一化并加 `(status='merged') = (merged_into IS NOT NULL)` 约束；`entity_operations`（status/idempotency_key/retry_of_operation_id/revert_status/revert_summary）与 `entity_operation_changes`（before_version/after_version/revert_status/revert_result）；现有实体/关系/事实迁移 key 回填（按当前本体 class/relation 名生成，无法推导的保持 NULL 标 legacy）。P0 安全加固按当前 schema 实施（如有索引/约束补充并入本阶段）。
2. **阶段 1（治理闭环）**：`resolution_candidates` 解释/决策列；别名无需新表（唯一键/索引补充）；`facts/events.version/updated_by/effective_ontology_version_id`、`fact_revisions`、`event_revisions`（回填现存行首条修订；加同事实/事件记录区间不重叠约束与串行锁所需索引）；`graph_search_vectors`（pgvector 条件建表，含 target_version/content_hash/status 与唯一索引）；治理相关检索/关键词索引。
3. **阶段 2（本体与抽取闭环）**：`extraction_runs.effective_ontology_version_id/max_input_chars/retry_count/run_snapshot/output_snapshot_ref`、唯一索引替换；`extraction_run_blocks`（含 output_snapshot/output_content_hash）；`candidates.version/edited_by/edited_at/validation_errors/effective_ontology_version_id`、`candidate_edits`、`candidate_publications`；`publish_records` 快照/auto/actor_type/policy_hash/effective_ontology_version_id 与 action 枚举扩展。
4. **阶段 3（知识消费）**：默认无必需迁移（路径/检索如缺索引补 `v3.6_000x`）；其余沿用阶段 1 检索索引；Outbox 消费者/校验任务配置不新增表。
5. **阶段 4（高级运营）**：`knowledge_graphs.publish_policy`（策略字段）与所需索引。

兼容与回填：旧 `ontologies` 按 `(layer, org_id, name)` 生成家族并关联版本，`parent_family_id` 按原家族引用回填（不再写版本行 id）；已发布/归档版本内容不可变，历史 EOV 成员引用在版本归档后保持有效；当前图谱本地本体生成首个 EOV 绑定；旧对象 `effective_ontology_version_id` 回填为其图谱首个 EOV（或 NULL 逐步回填）；旧实体 `published→active`、`merged_into` 非空 `→merged` 后加 merged 不变量约束；旧 `resolution_candidates` 决策列可空；既有历史合并无变更集不可撤销；旧 `publish_records` 快照为空；旧 `ontology_rules.expr` 文本无法转 `expr_json` 时置空并报 warning/迁移清单；现有事实/事件修订回填为 version 1 并校验记录区间无重叠。

## 8. 模块与文件落点

- `packages/modules/semantic`：EOV/逻辑 key 解析器与升级影响分析、本体管理服务与规则 DSL、别名服务、`ResolutionMatcher`（加权/负向证据/LLM 解释快照）、`EntityOperationService`（Merge/Split/Revert + 不可变变更集 + 受约束生命周期投影 + 条件恢复与重试）、事实/事件修订与冲突查询、图查询扩展（路径/子图/时间线/搜索）、`GraphSearchPort` 索引实现（强制授权上下文契约）。
- `packages/modules/extraction`：运行快照、块级执行表与幂等重试、预算中止、证据 quote 核验与版本/哈希/偏移、本体非法候选、候选编辑与校验、候选发布映射。
- `packages/modules/curation`：发布快照与恢复、发布/撤销/更新记录、审核角色与禁止自审、冲突处理；阶段 4 的自动发布/合并策略。
- `packages/modules/retrieval`：`GraphRetriever`（只能经 `GraphSearchPort` 并传入服务端构造的授权上下文，禁止直读图谱表）、意图权重与 RRF 配置、降级、结果项契约。
- `packages/modules/permission`：如需要暴露 `NamespaceRolePort`（不改权限模型）；P0 行级过滤实现；`AuthorizedGraphReadContext` 作为可信授权能力的唯一构造方与运行时校验方（opaque/branded，不向业务模块公开构造函数），以及负向测试支撑。
- `packages/contracts`：路由 DTO、事件 schema/registry、SDK 类型、样例；`backend/*` 装配与队列消费者（`graph.resolve`、`graph.index`、`graph.index.verify`、`ontology.remediation` 如需要）；`frontend/web` 各页面。
- 文档：先更新 `V3_3.0`～`V3_3.7`、`V3_1.6`、`V3_2.5`、`V3_4.1`、`V3_4.2`、baseline 与 `V3_0_模块索引` 相关约定，再改代码；每阶段结束回写"当前实现状态"。

## 9. 分阶段实施边界

一份实施计划覆盖 P0 + 阶段 0～4，按阶段设验收门；每阶段自包含、不依赖后续阶段能力。**每个阶段必须列明三类交付**：领域能力（可运行、可测试的语义行为）、供后续阶段直接依赖的接口/Port、仅数据库底座（表/列/回填，不构成独立能力）。阶段 0 不得只建表和加字段。

| 阶段 | 领域能力（本阶段验收） | 供后续阶段直接依赖的接口/Port | 仅数据库底座 |
| --- | --- | --- | --- |
| P0（先于阶段 1，可与阶段 0 并行合入但先验收） | §3 P0 安全加固 + 间接泄漏/证据权限继承/异步任务权限三类负向测试 | `ReadFilter`/证据 ACL 过滤抽象与 `AuthorizedGraphReadContext` 契约（所有查询面与跨模块 Port 必须显式携带） | 补索引/约束（如有） |
| 阶段 0 语义底座 | 本体家族与不可变版本、EOV 生成/绑定/升级预览与接受/回滚解析器；逻辑 key 解析；现有对象 `effective_ontology_version_id` 迁移回填；`EntityOperationService` 基础与条件恢复原子能力（阶段 1 只接 API/UI）；修订写入抽象与当前认知查询基础；Outbox 事务性写入与幂等消费基础；`ontology.updated` 等事件 schema 落地 | `OntologyResolverPort`（按 key 解析有效定义/校验）、`EffectiveOntologyBindingPort`（当前/升级 EOV）、`EntityOperationService`（merge/split/revert 变更集与条件恢复）、`EntityRevisionStorePort`（修订追加/串行/区间查询）、Outbox 发布接口、对象状态机约束 | 迁移表/列/索引/回填（无独立外部行为） |
| 阶段 1 知识治理闭环 | 别名管理；消歧候选生成（1～6 层可解释/可审计复现，人工确认；**无自动合并**）；人工合并/拆分/撤销（使用阶段 0 `EntityOperationService`，含首次撤销与冲突后重试、前端消歧中心/历史/diff）；事实/事件详情、修订历史、编辑/撤销、冲突中心、时间线、`as_of`/`recorded_as_of` 与前端；证据追溯展示；实体向量索引与嵌入任务（供消歧第 4 层，关键词/语义检索 UI 归阶段 3） | `AliasService`、`ResolutionMatcher`/候选生成 Port、`EntityOperationService` 完整操作 API（含幂等重试）、`EntityRevisionStorePort` 完整查询 API、`GraphSearchPort` 初版（实体向量检索，必须使用 `AuthorizedGraphReadContext`，阶段 3 扩展） | 候选解释列、修订表/约束、索引表 |
| 阶段 2 本体与抽取闭环 | 通用本体 CRUD/校验/发布、三层继承解析与来源追踪、规则 DSL 与校验执行、行业本体复用；图谱有效本体视图与升级预览/接受/回滚（回滚只追加绑定事件）+ 前端本体管理（复用阶段 0 解析/绑定 Port）；抽取运行快照与实际输出持久化、参数落库、预算中止、块级幂等重试、抽取触发文档/版本选择；逐候选证据核验（Code Point 偏移）；候选编辑与发布映射；审核发布快照/恢复/历史、审核角色/禁止自审；**自动发布/自动合并不做** | 完整本体管理与升级 API/Port、规则校验 Port、`ExtractionRunService`（快照/输出持久化/块重试/证据）、候选编辑与 `CandidatePublicationPort`、`PublishRecordService`（快照/恢复） | 抽取块表、候选映射表、发布记录扩展列 |
| 阶段 3 知识消费 | 图探索编辑（路径、子图、批量预览与事务模式、会话撤销、导出、改类/可见性、表格视图增强）；图谱关键词/语义检索与一致性校验（Outbox/幂等/版本防覆盖/ACL 前移）；统一检索 `GraphRetriever` 与意图权重、证据融合；MCP 新工具与契约/SDK 更新。GraphRAG 不做 | 完整 `GraphSearchPort`、`GraphRetriever`、路径/子图查询 Port、导出 Port、MCP 工具注册 | 路径/检索索引补齐（如需） |
| 阶段 4 高级知识运营 | `PublishPolicy` 与自动发布/自动合并（默认关）、高级批量治理（跨操作/治理建议）、GraphRAG（带证据支持率/错误关系传播率/引用准确率指标）、更完善的时间回放（在修订历史基础上再评估双时态） | 策略评估 Port、自动操作审计接口、GraphRAG 检索计划扩展 | `publish_policy` 字段与索引 |

每阶段合并前：`make check` 四项全过；设计文档回写；负向测试、迁移校验与阶段交付契约检查通过。

## 10. 验收要点

- **P0 安全**：同 Namespace `restricted`/显式 deny 的节点、关系、事实、事件、证据不出现在结果与计数；间接泄漏测试（节点/邻居/路径/搜索命中/子图截断/冲突计数）通过；证据权限继承分别校验文档/Passage/证据；异步任务执行期权限复核生效；`semantic.graph` 停用阻断写与新任务；查询/路径/子图/搜索负向测试全过；检索侧 ACL 在聚合、计数、重排、答案生成前生效（不可见对象不参与任何中间计算）；`GraphSearchPort` 授权上下文契约测试通过（`AuthorizedGraphReadContext` 仅服务端授权层可构造、业务调用方无法自建/伪造或以任意 `ReadFilter` 调用、缺失/伪造/跨 Namespace fail-closed、`GraphRetriever` 无法绕过 Port 直读图谱表、证据 ACL 独立校验）。
- **阶段 0 底座**：四类版本标识（`ontology_family_id`/`ontology_version_id`/`effective_ontology_version_id`/`ontology_binding_id`）语义分离；新建 EOV 成员无法引用 draft 或 archived；已被 EOV 引用的版本转为 `archived` 后历史 EOV 仍可正常解析且成员引用不被约束/触发器破坏；被 EOV 引用的本体版本内容（含子表）发布后不可改删，归档后同一版本 ID 解析结果不变；本体继承父链只通过 `parent_family_id` 引用家族，EOV 成员锁定实际解析版本；父本体发布新版本后已绑定图谱有效本体与历史实体语义不变；升级预览返回影响报告，接受升级生成新 EOV 并记录绑定事件，阻塞项阻止升级；回滚只追加新绑定事件并指向历史 EOV，历史 EOV 与已接受升级记录保持不变；历史对象保留 `effective_ontology_version_id`；实体/关系/事实逻辑 key 解析稳定；Entity `merged` 不变量（`status='merged' ⇔ merged_into IS NOT NULL`）与 `deprecated` 语义分离，合并撤销恢复原状态；实体操作不可变业务内容与受约束生命周期投影分离，对象级 `revert_status` 独立，首次撤销与重试均生成可追溯反向操作且幂等；阶段 0 交付的解析/绑定/操作/修订/Outbox Port 有接口测试可被阶段 1/2 直接依赖；事件 schema 与幂等测试通过。
- **治理（阶段 1）**：候选生成（手动/事件触发）产出可解释候选，属性冲突不产生高分、邻居按权重/排斥关系；LLM 判定含结构化解释且可审计复现；原始合并/拆分单事务整体原子提交，任一对象失败整笔回滚、不产生半合并、不留下操作记录/变更集；合并后实体为 `status='merged'` 且 `merged_into` 非空、`deprecated` 不用于表示合并；合并→修改部分对象→撤销：未改项完整恢复（含证据链接/状态/别名归属与实体原状态），被改项全部列出差异、持久化为显式冲突且不覆盖人工修改；首次撤销生成 `reverses_operation_id` 指向原始操作的反向记录，重试生成 `retry_of_operation_id` 指向上次反向操作且始终可追溯原操作；已 `restored` 项幂等跳过，剩余冲突重新读取当前状态/版本/差异，仍冲突则保留不覆盖，冲突表象消失也不得直接恢复、必须重新通过完整恢复条件校验后才写 `before_state`，最终全部恢复后置原操作为 `reverted`；并发撤销不覆盖新修改，部分成功记录整体状态与逐对象独立结果；多对象锁顺序固定，死锁重试同一 `idempotency_key` 幂等不重复操作/版本；拆分按选择迁移且可撤销；前端消歧中心完成全流程。对象级状态机按 §2.1 生效且不统一枚举；事实/事件修改不丢历史，记录区间不重叠，`superseded_at IS NULL` 为当前认知，`as_of`、`recorded_as_of` 各自及同时传入均返回正确交集结果并含 `[start,end)` 边界测试；冲突处理不静默覆盖旧值；撤销发事件。
- **本体与抽取（阶段 2）**：客户本体草稿→校验→发布版本行、旧版本归档、不复制子表；重命名不改逻辑 key；行业本体被多个客户引用不复制；升级影响报告与阻塞；规则违规对象无法发布且错误可读；抽取 run 快照与实际输出（模型原始响应/解析后结果）可还原当时输入/模型/Prompt/参数/输出（可审计复现），确定性后处理在相同输入与代码版本下结果一致、LLM 不承诺输出一致；参数落库生效；超预算中止保留候选；块级重试不重复候选/发布；候选编辑后本体校验通过可发布、非法被拒；每条候选证据可定位到核验 quote/版本/哈希/Code Point 左闭右开偏移（跨语言测试）；文档重解析后旧证据可追溯；候选→正式对象映射可双向追溯；发布快照/恢复生成新版本不改历史；禁止自审与 manager 角色生效；默认无自动发布/合并。
- **消费（阶段 3）**：路径/子图多跳正确且防环，超过限制标 `truncated`；批量预览返回影响，删除/撤销默认预检整批拒绝，部分成功按模式返回明细；改类不兼容被阻塞并列出对象；导出 JSON 可导入 round-trip；业务写与 Outbox 同事务提交，消费者重复投递幂等，索引任务携带 `target_version`/`content_hash` 并在落库前后校验权威版本，旧版本不覆盖新版本；读路径校验索引版本与权威对象版本，一致性窗口内版本不一致索引不得作为有效知识返回（降级权威查询或暂时不返回该对象），撤销/删除/合并及时失效旧索引；定期一致性校验可发现并修复索引与权威不一致；统一检索按知识类型返回图谱结果项并与文档结果按意图权重融合、带证据引用；图谱停用/向量不可用降级不影响文档检索；MCP 新工具权限一致可用。
- **高级运营（阶段 4）**：自动发布/自动合并默认关，开启后高置信无冲突候选自动发布并写 `auto=true`/策略哈希，冲突仍进人工；高级批量治理有预览/审计；GraphRAG 验收报告包含证据支持率、错误关系传播率、引用准确率三项指标且达标。

## 11. 风险与待定

- **阶段 0 底座工作量集中在语义变更**：EOV/逻辑 key/操作日志涉及实体、关系、事实、事件、候选、抽取 run 多个表与迁移回填，需要单阶段专注并充分测试历史数据兼容（NULL/legacy 行）。
- **EOV 解析快照体积与历史归档有效性**：`resolved_view` 为定义级（非实例数据），本体规模可控；若行业本体很大需评估压缩/按需解析缓存，但不可牺牲不可变性。历史 EOV 依赖成员版本永久保留与 `resolved_view` 快照解析，归档不得清理或改写被引用版本；成员表插入时校验与历史完整性约束必须分开实现，避免归档破坏历史引用。
- **合并/拆分原子性与条件恢复**：原始合并/拆分整笔事务，失败即回滚且不落操作记录（无 `failed` 状态），事务越大锁持有越久；反向撤销允许部分成功并保留冲突，需清晰 UI diff 与二次/多次重试入口，重试链需保持 `reverses_operation_id`/`retry_of_operation_id` 可追溯与幂等；固定顺序加行锁与乐观版本校验可能增加锁等待/死锁概率，需统一锁顺序、设置超时并监控；大实体合并事务锁范围压测超限再引入补偿任务（本期不做）。
- **修订历史与查询语义**：`recorded_as_of` 按 `[recorded_at, superseded_at)` 命中，双参数做交集；同事实记录区间不重叠依赖排他约束 + 行锁串行，高并发同一事实写入可能排队/冲突，需限时重试与清晰 409；旧数据回填需校验区间无重叠。
- **抽取快照与块级重试**：模型版本/内容哈希依赖模型网关能提供解析后模型信息，若网关缺失需在 run_snapshot 标 `unresolved` 并告警，不假装可审计复现；块输入哈希依赖 Passage 内容与 prompt/参数稳定；LLM 输出一致性不做承诺；Code Point 偏移需前后端/worker 统一实现并测试。
- **检索索引一致性与授权契约**：事务性 Outbox 保证事件不丢，但投递/重建存在最终一致窗口；读路径必须校验权威版本并对不一致/stale 索引降级或排除，降级权威查询会增加延迟；索引任务版本比较需覆盖并发重建与乱序消费；一致校验分批游标避免长事务；ACL 前移必须通过 `GraphSearchPort` 的强制授权上下文契约落实，确认所有聚合/计数/重排与 `GraphRetriever` 路径都无法绕过同一过滤抽象。
- **阶段交付契约**：阶段 0 若只建表而未交付解析/绑定/操作/修订/Outbox Port，阶段 1/2 会各自补语义；每阶段验收必须检查交付契约表。
- **待计划阶段细化**：迁移文件编号与拆分、队列并发/重试参数、前端路由/文案（遵循 `frontend-interaction-spec.md`）、阶段 4 自动策略与 GraphRAG 的阈值/预算。
