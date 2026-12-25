# 处理链单一化与插件契约执行引擎设计（修订版）

- 日期：2026-12-25
- 状态：待评审（已按 2026-12-25 评审意见修订）
- 范围：`packages/framework`、`packages/contracts`、`packages/modules/pipeline`、`document`、`processing`、`passage`、`plugin`、`backend/corekg`、`backend/workers/ts`、`frontend/web`、迁移与文档
- 依据：`docs/superpowers/specs/2026-12-08-pluginized-ingest-governance-design.md`、`docs/plans/2026-12-16-knowledge-base-secondary-development-plan.md`、`docs/design/V3_0_模块索引.md`、`docs/decisions/2026-12-04-v3-baseline.md`

## 1. 背景与评审结论

现有两套入库链路由全局开关 `PIPELINE_ENABLED` 切换（旧链路 `document.parsed → passage-index` 固定消费 / pipeline 链路 `processing_profiles` + run/step 账本 + 阶段插件）。分歧来自 2026-12-08 插件化设计与 2026-12-16 二开方案的口径冲突。

2026-12-25 首版设计确认了方向（pipeline 唯一入库链路、按空间配置 profile、保留完整账本），评审指出必须修正的问题：

1. 自由编排缺少业务完整性约束；
2. Inputs/Outputs 只是字符串声明，不是类型化、可校验、可追溯的数据流契约；
3. 同一版本多个 run 并发执行缺少发布一致性与 fencing；
4. 删除唯一索引后 `initial` 幂等性没有并发保障；
5. 插件“存在 / 可执行 / 空间策略”三个概念混在一起；
6. `passage.publish` 的输入契约未定，index 与 publish 的职责与事务边界未定；
7. Run 未保存可独立还原的执行快照；
8. 异步阶段缺少失败恢复、重试与重复投递语义；
9. `stage` 标记与 `PluginKind` 的职责边界；
10. `document.parsed` 与 pipeline 事件的语义需要区分；
11. Workflows 页面需要从编辑器升级为调试器。

本修订版把 Pipeline 定义为**基于插件契约的、有状态的数据处理执行引擎**，并明确三个互不耦合的概念：

- **Pipeline / Profile**：执行目标（purpose）、阶段组合、插件版本与配置。
- **Plugin**：声明自己能否作为 Stage、输入/输出 Artifact 契约、配置 Schema，并提供 Handler。
- **Artifact**：阶段之间真实传递的、类型化、带版本、带生产者溯源的数据。

## 2. 已确认的需求决策

| # | 问题 | 结论 |
| --- | --- | --- |
| 1 | 按空间配置处理链 | 需要，`processing_profiles` 按空间维护 |
| 2 | run/step 账本与历史 | 保留完整账本与历史查询 |
| 3 | 前端页面 | 保留 Workflows 页面作为调试与排障页面，不依赖插件门控 |
| 4 | 存量/部署 | 无现网负担，硬切，不做兼容/灰度/双路径 |
| 5 | 阶段组合 | 不固定阶段种类、数量、顺序，由插件契约决定（含 `transform`） |
| 6 | 校验 | 插件存在、可执行资格、kind 匹配、supports、配置 Schema、Artifact 类型契约衔接、purpose 业务完整性 |
| 7 | 空壳 manifest | 删除 `processing.workflow`、`transform.multimodal`、`transform.asr`、`chunker.*` 目录项（切块策略留在代码中） |
| 8 | 重解析 | 统一走 pipeline，每次调用新建 run（带幂等键），保留历史 |
| 9 | profile 生效方式 | 只影响后续上传与手动重解析，不自动批量重跑存量 |
| 10 | 处理链插件门控 | 去掉处理链相关 `NamespacePluginGate`；插件/Handler 不可用直接失败，不静默跳过 |
| 11 | 开关 | 删除 `PIPELINE_ENABLED` 与旧链路分支，pipeline 成为唯一入库链路 |
| 12 | 业务完整性 | 用 profile `purpose` 定义最终产物要求，不用硬编码阶段顺序 |
| 13 | 并发与发布 | run 隔离产物 + 版本 generation/fencing + publish 原子提交，latest eligible wins |

## 3. 目标 / 非目标

### 目标

1. 删除 `PIPELINE_ENABLED` 与旧入库分支；上传、新版本、source 同步、重解析全部走 pipeline。
2. Profile 支持可执行阶段插件的自由组合，校验插件契约 + Artifact 类型契约 + purpose 业务目标。
3. Artifact 成为阶段之间的真实数据传递单元：类型化、带 schema 版本、带生产者溯源、运行期校验。
4. 每次 run 保存完整执行快照，历史 run 不受 profile 后续修改影响。
5. 同一版本可多次 reparse，每次独立 run 与独立索引产物；旧 run 不能覆盖更新 run 的发布结果。
6. 幂等启动（initial / 同一 idempotency key 重试）、步骤重试与尝试记录、worker 崩溃后可恢复。
7. 删除处理链相关门控与空壳 manifest；Workflows 页面常驻并支持自由阶段编辑与 run/step 调试。

### 非目标

- 不实现 `transform.multimodal` / `transform.asr` 的 handler（后续阶段 F 另行立项）。
- 不把 `source` 纳入处理阶段（Source → Document Version → Pipeline 生命周期分开）。
- 不做复杂 BPMN/DAG 工作流引擎；本版阶段按顺序执行，数据流校验基于 Artifact 契约。
- 不做 profile 批量重跑存量文档。
- 不改 Chat / 检索 / 图谱等模块的既有门控与对外口径。
- 不保留旧链路兼容数据或灰度切换。

## 4. 总体架构

```text
Processing Profile（purpose + stages + 插件版本/配置）
        │ compilePlan + validate（Catalog + Artifact 契约 + purpose）
        ▼
Pipeline Run 快照（profileSnapshot + 解析后的 manifest 契约/配置/configHash）
        │
        ▼
Pipeline Orchestrator（run 生命周期、generation/fencing、step 调度、重试）
        │  pipeline.step.requested（inputs = context + 已产出 artifacts）
        ▼
Plugin Registry / Dispatcher（判断 Handler 是否可用；不可用明确失败）
        │
        ▼
Stage Handlers（parser-router / passage.index / passage.publish / excel.publish / 未来 transform）
        │ 返回/回调 artifacts
        ▼
Artifact Registry（运行期校验输出、持久化溯源、计算下一步输入）
        │
        ▼
Run / Step / Attempt / Artifact Ledger（完整历史、输入输出、错误、耗时、重试）
```

- Artifact、Plugin、Pipeline 解耦：Pipeline 只决定执行顺序；Plugin 声明契约与行为；Artifact 记录实际传递的数据与来源。
- 模块归属不变：pipeline 仍是业务模块 `packages/modules/pipeline`，通用类型（ArtifactContract、PluginManifest）在 `packages/framework/src/plugins/`，对外契约在 `packages/contracts`。

## 5. Artifact 契约体系

### 5.1 定义

在 `packages/framework/src/plugins/types.ts` 定义，并通过 `packages/contracts` 暴露给 API/前端：

```ts
export interface ArtifactContract {
  key: string;                         // 运行内唯一产物名，如 "ir" / "passages"
  type: string;                        // 类型标识，如 "corekg.document.ir"
  schemaVersion: string;               // 如 "1.0"
  required: boolean;                   // 输入：消费必须存在；输出：生产者必须产出
  cardinality: "one" | "many";
}
```

`PluginManifest` 调整：

```ts
export interface PluginManifest {
  key: string;
  version: string;
  kinds: PluginKind[];
  configSchema: ZodType;
  inputs: ArtifactContract[];          // 由 string[] 升级
  outputs: ArtifactContract[];         // 由 string[] 升级
  /** 是否具备作为 Pipeline Stage 的资格；不代表当前部署一定有 Handler。 */
  stage?: boolean;
  // ...其余字段保持不变
}
```

- `stage: true` 只表达“阶段资格”，不表达存在/启用/授权。
- 不新增 `source` 到 `workflowStageKindSchema`；可编排阶段 kind 维持 `parser | transform | index | publisher`。

### 5.2 内置产物与阶段契约

| 产物 key | type | schemaVersion | 生产者 |
| --- | --- | --- | --- |
| `document_version` | `corekg.document.version` | `1.0` | Run 初始上下文（`document_version_id`、`document_id`、`content_kind`、`actor_id`），隐式产生 |
| `ir` | `corekg.document.ir` | `1.0` | `parser-router@1.0.0`（值含 `ir_uri`、`ir_version`、`parser`） |
| `passages` | `corekg.passages` | `1.0` | `passage.index@1.0.0`（值含 `version_id`、`passage_count`、`chunk_count`） |
| `published_version` | `corekg.document.publication` | `1.0` | `passage.publish@1.0.0` / `excel.publish@1.0.0`（值含 `version_id`、`run_id`） |

阶段插件输入/输出明确如下（替换首版“或按实际对齐”的未决项）：

| 插件 | kind | supports | inputs | outputs |
| --- | --- | --- | --- | --- |
| `parser-router@1.0.0` | parser | text, excel | `document_version`(required) | `ir`(required) |
| `passage.index@1.0.0` | index | text | `ir`(required) | `passages`(required) |
| `passage.publish@1.0.0` | publisher | text | `document_version`(required), `passages`(required) | `published_version`(required) |
| `excel.publish@1.0.0` | publisher | excel | `document_version`(required), `ir`(required) | `published_version`(required) |

### 5.3 index 与 publish 的职责边界

- `passage.index`：读取 `ir`，生成 passages/chunks/向量并写入 **run 隔离的 staged 产物**，输出 `passages`；不切换文档当前版本，不改全局 `index_status=indexed`。
- `passage.publish` / `excel.publish`：消费本 run 的产物，校验 fencing 后，在**单个数据库事务**内：
  - 将本 run 的 staged passages 置为 `active`，失效同版本其他 run 的 passages/chunks/vectors；
  - 更新 `document_versions.index_status`（excel 也需 parse 完成）、`published_run_id`；
  - 切换 `documents.current_version_id`（沿用现有 `switchCurrentVersion` 失效旧版本逻辑）；
  - 写入证据（文本证据从 index 阶段移到 publish 阶段，避免 staged 数据可见）；
  - 追加 `document.published` / `passage.created` / `index.switched` 等事件。
- 文本默认模板：`parser-router → passage.index → passage.publish`；excel 默认模板：`parser-router → excel.publish`。拆分 `passage.publish` 与 `excel.publish` 去掉“publish 按内容类型猜依赖”的隐式分支。
- `rollbackVersion` / 版本切换重建等非入库入口仍可调用 `PassageService` 的直接构建路径（`run_id = NULL`，写 active 并立即发布），不纳入本版 pipeline 重解析语义。

### 5.4 Profile 校验（保存 / 建版本 / 激活共用）

`validateProfile({ purpose, contentKind, stages }, catalog)`：

1. `stages` 非空（HTTP 契约上限 20 保留）。
2. 对每个 stage 顺序检查：
   - `plugin` 为 `name@version` 且 catalog 中存在；
   - manifest `stage === true`；
   - `stage.kind` 属于 manifest `kinds`；
   - `manifest.supports` 包含 `contentKind`；
   - `manifest.configSchema` 解析通过。
3. **类型化数据流衔接**：
   - 初始可用产物集合只含 `document_version`；
   - 每个输入契约：`required=true` 时，必须存在 key 相同且 `type`、`schemaVersion` 一致的可用产物；`required=false` 时可缺省，存在则类型必须一致；`cardinality` 需匹配（当前内置均为 `one`）；
   - 每个输出契约：key 不得与已有产物重复（**默认禁止同名产物覆盖**；需要转换时增加新的产物 key。显式替换声明留作后续扩展，本版不做）；校验通过后加入可用集合（即使下游消费后仍保留在集合中）。
4. **purpose 业务完整性**（终态约束，不硬编码顺序）：

| purpose | 终态必须产出的 artifact | 说明 |
| --- | --- | --- |
| `document_ingestion`（默认） | `published_version` | 文本链因 `passage.publish` 依赖 `passages`，自然保证经过 index；excel 链经 `excel.publish` 依赖 `ir` |
| `document_parsing` | `ir` | 仅解析/调试场景 |
| `custom` | 无 | 允许实验性组合，只要求 Artifact 契约自洽 |

- 因此不再硬编码 `parser 首且唯一`、`publisher 尾且唯一`、`index 最多一个`、`excel 仅 parser/publisher`；重复阶段只要产生同名产物会被冲突规则拒绝，顺序错误会被输入契约拒绝，缺少发布环节会被 purpose 拒绝。

### 5.5 运行期产物校验与溯源

- 新增 `pipeline_artifacts` 表：`run_id`、`step_id`（初始上下文可空）、`key`、`type`、`schema_version`、`cardinality`、`value jsonb`、`created_at`，唯一约束 `(run_id, key)`。
- Handler 完成结果统一为 Artifact 列表；orchestrator 在标记步骤成功前校验：
  - 输出 key 必须已在 manifest 声明；不得输出未声明产物；
  - 声明 `required=true` 的输出必须实际存在；
  - 实际输出的 `type`/`schemaVersion`/`cardinality` 必须与声明一致；
  - 产物未通过校验或持久化失败 → 步骤失败（`artifact_contract_violation`），不推进下一步。
- 步骤完成时把校验后的产物写入 `pipeline_artifacts` 与 `pipeline_steps.output_ref`；下一步输入从“run 初始上下文 + 已落账 artifacts”计算，写入 `pipeline_steps.input_ref` 并随 `pipeline.step.requested` 下发。
- 每个产物可追溯到 run/step/plugin/plugin_version/config_hash；同时满足“声明可提供 / 运行时实际提供 / 必须提供 / 可选提供”的区分。

## 6. Run 模型、幂等与并发

### 6.1 run 快照

`pipeline_runs.plan_snapshot jsonb` 在创建 run 时固化：

```json
{
  "profile": { "id": 1, "public_id": "...", "name": "default", "version": 1, "purpose": "document_ingestion", "content_kind": "text" },
  "stages": [
    {
      "step_no": 1,
      "kind": "parser",
      "plugin": "parser-router@1.0.0",
      "config": { "chain": ["mineru", "plaintext", "docx", "pptx", "html"] },
      "config_hash": "sha256...",
      "contract": {
        "inputs": [{ "key": "document_version", "type": "corekg.document.version", "schemaVersion": "1.0", "required": true, "cardinality": "one" }],
        "outputs": [{ "key": "ir", "type": "corekg.document.ir", "schemaVersion": "1.0", "required": true, "cardinality": "one" }]
      }
    }
  ]
}
```

- `pipeline_steps` 仍逐阶段保存 `config`、`config_hash`、输入输出与错误；未来 profile 修改/删除不影响历史 run 还原与展示。

### 6.2 启动幂等

- `pipeline_runs` 增加 `origin`（`initial | reparse`）、`idempotency_key varchar(128)`、`fence_token bigint`。
- 唯一约束 `(document_version_id, idempotency_key)` 替代原 `(document_version_id, profile_version)`。
- `initial`：幂等键固定为 `initial`（首次入库）。上传/新版本/source 同步重复触发返回同一 run；失败后恢复用显式 reparse。
- `reparse`：调用方传入请求标识（HTTP 可选 `idempotency_key`；未传则服务端生成唯一值）；同一键重试返回同一 run，新键创建新 run。
- 启动在事务内 `SELECT ... FROM document_versions WHERE id = $1 FOR UPDATE` 串行化同版本启动：检查同键 run 是否存在 → 不存在则自增 `pipeline_generation`（fencing token）→ 取消该版本仍处于 `running` 的旧 run（状态 `canceled`，`error = superseded_by:<public_id>`）→ 插入新 run 与 steps。

### 6.3 并发与发布一致性

- `document_versions` 增加 `pipeline_generation bigint`（fencing 计数）与 `published_run_id bigint NULL`（当前生效 run 指针）。
- **Run 隔离**：
  - `passages` / `chunks` 增加 `run_id bigint NULL`（非 pipeline 直接重建为 NULL）；
  - pipeline 的 index 阶段写入 `status='staged'` 的 passages（chunks 按其构建状态落库，但不被检索读取）；
  - 检索、列表、提取等所有 passage 读取路径只读 `passages.status='active'`（现有查询已过滤，需全量审计确认）；
  - 旧 run 即使继续执行，也只写自己的 staged 数据，不影响当前对外结果。
- **原子发布**：publish 阶段在单事务内锁定 `document_versions` 行并校验：
  1. 对应 run 仍为 `running`；
  2. `run.fence_token = document_versions.pipeline_generation`（即它仍是被启动的最新 run）；
  3. 通过后原子激活本 run passages、失效同版本其他 run 的 passages/chunks/vectors、切换当前版本与指针、写事件；
  4. 不通过则 publish 步骤失败 `run_superseded`，不修改任何对外状态。旧 run 不能覆盖更新 run 的发布结果。
- 语义为 **latest eligible run wins**（最新 run 且通过契约/校验才发布），不是简单的“谁最后完成谁覆盖”。
- 被取消 run 遗留的 staged 行保持不可见；清理策略（取消/失败 run 的 staged 产物）后续由维护任务按保留策略处理，本版仅保证可见性与一致性。

### 6.4 失败恢复与重试

- 新增 `pipeline_step_attempts` 表：`step_id`、`attempt_no`、`status`（`running | succeeded | failed | timed_out`）、`error`、`started_at`、`finished_at`、`lease_expires_at`，唯一 `(step_id, attempt_no)`。
- Step 请求具有稳定 ID（`step_id` + `attempt_no`）；重复投递同一 attempt 通过 outbox/inbox 消费去重与 Handler 幂等键（解析/索引 job 的 `idempotency_key` 含 `runId:stepNo:attemptNo`）保证只生效一次。
- 重试复用原 run：失败步骤产生新 attempt，`pipeline_steps` 重置为 `pending/running`，保留 `step.attempt_count` 与全部 attempts 历史；不创建新 run。
- Worker 崩溃：step 带租约（`lease_expires_at`），后台维护/下一次投递回收过期 attempt 并标记 `timed_out`，按策略重试或失败；stale attempt 的迟到完成事件因 attempt 不匹配被忽略。
- 输出产物先落 `pipeline_artifacts` 再将 step 标记完成；异步回调（parse complete、index job）与对应业务写入、step 完成事件在同一事务提交。
- 本版提供最小可用能力：attempt 记录、幂等键、租约过期回收、同一 run 内重试入口；不做调度器级别的复杂编排。

## 7. 阶段执行与事件语义

### 7.1 执行流程

1. `start`：校验 profile/契约（catalog + purpose）→ 生成 run 快照 → 锁版本递增 generation/取消旧 run → 创建 run/steps → 写 `pipeline.run.started` 与第一步 `pipeline.step.requested`（inputs 含 `document_version` 上下文）。
2. Dispatcher 消费 `pipeline.step.requested`：从 Runtime Plugin Registry 查 Handler；缺失 → step failed `handler_unavailable`（run failed），不静默跳过。记录 attempt 后执行 Handler。
3. Handler 完成：
   - 同步 Handler 返回 artifacts，Dispatcher 追加 `pipeline.step.completed`；
   - 异步 Handler（parser-router 入队 Python 解析任务；passage.index 入队索引 job）在回调/job 完成时同事务写业务结果与 `pipeline.step.completed`（附 artifacts、`attempt_no`）。
4. Orchestrator 消费 `pipeline.step.completed`：校验 attempt 仍有效 → 校验 artifacts 契约 → 落 `pipeline_artifacts` 与 step 输出 → 计算并校验下一步输入 → 下一步 `running` + `pipeline.step.requested`；无下一步 → run succeeded + `pipeline.run.completed`。
5. 失败：step failed + run failed + `pipeline.step.failed` / `pipeline.run.failed`；retryable 且尝试未耗尽时可按策略在同 run 内重试。

### 7.2 事件边界

| 事件 | 语义 | 消费方约定 |
| --- | --- | --- |
| `document.parsed` | 解析器完成解析，写入了 IR | 仅表示 parse 完成；不得表示入库/可检索完成。删除旧 `passage-index` 消费者后无内部固定消费者 |
| `pipeline.step.requested` | 请求执行某步骤（含 inputs/config/attempt） | Dispatcher |
| `pipeline.step.completed` / `failed` | 步骤完成/失败（含 artifacts/error/attempt） | Orchestrator |
| `pipeline.run.started` / `completed` / `failed` | run 生命周期 | 审计/可观测 |
| `document.published` | 发布阶段原子提交，文档版本生效可检索 | 需要“文档已发布”语义的模块消费此事件（不消费 `document.parsed`） |
| `passage.created` / `passage.invalidated` / `index.switched` | 沿用现有效果事件 | 检索投影等 |

- `document.parsed` 的旧 outbox 特判（reparse 跳过旧版本清理）随旧消费链路删除后复核，若无消费者则移除或仅保留记录用途。
- 所有事件保留 schema 版本、幂等键、trace_id，经 Outbox 投递。

## 8. 插件可执行性与门控层次

明确区分三层，不再混用 `NamespacePluginGate`：

1. **Plugin Catalog**：插件清单与契约（key/version/kind/stage/inputs/outputs/configSchema）。
   - Profile 保存 / 建版本：校验 Catalog、契约、配置、purpose。
   - Profile 激活：校验 Catalog/契约（API 进程无法感知 Worker 的 Handler 注册表；部署能力检查在 run 启动/Dispatcher 阶段执行）。
2. **Runtime Registry**：当前 Worker 实际注册的 Handler。
   - Run 启动后（Dispatcher/Orchestrator）校验 Handler 是否存在；缺失明确失败 `handler_unavailable`。后续若部署需要，可在健康检查暴露 runtime capability 供激活前校验，本版不做额外服务。
3. **Namespace Policy**：空间授权。
   - `/v3/processing-profiles`、`/v3/pipeline-runs` 继续使用空间读/写权限认证授权；
   - 删除处理链相关插件启停门控：`processing.workflow`、阶段插件 gate、`parser.*` gate、`chunker.*` gate；
   - 其他模块既有门控（如 `source.file`、`document.excel`、检索等）保持不变。

删除空壳/误入阶段目录的 manifest：

- `processing.workflow`（能力插件，删除及其路由/服务/前端入口检查）；
- `transform.multimodal`、`transform.asr`（无 Handler）；
- `chunker.v1/v2/heading-v1/window-v1` 的插件目录项（切块策略保留在 `chunkerStrategies` 代码中，由 `passage.index` 配置 `chunkerVersion` 选择；其中 `v1`/`v2` 已删除）；
- `parser.*` 保留在 Catalog 中用于解析路由与配置校验，但不设 `stage: true`（具体解析器由 `parser-router` 阶段内部路由）。

## 9. 单一入库链路与重解析

- 删除 `PIPELINE_ENABLED`（代码、`tests/integration/compose.yaml`、文档）与 `pipelineEnabled()`。
- 后端装配 `backend/corekg/src/modules.ts`、`backend/workers/ts/src/handlers.ts` 始终启用 pipeline：总是注入 `pipelineStarter`，不再注入 `parseQueue` 作为入库入口；总能注册 dispatcher/orchestrator 消费者。
- `document` 模块：
  - 上传/新版本/source 同步创建版本后统一 `pipelineStarter.start({ origin: "initial", ... })`；
  - 删除 `ParseEnqueuer` 入库依赖与旧 `reparse` 路径；
  - `DocumentService.reparse`：重置当前版本状态（parse/index status 等，由版本端口在事务内完成）→ 以 `origin="reparse"` 启动新 run（幂等键取请求 id 或自动生成）→ 返回新的 run public id / version public id，审计记录 `run_id`；
  - 保留 `rollback` / `switchCurrent` 等已有版本切换能力，其内部重建继续使用现有 direct 构建路径（不改变本次入库链路）。
- `passage` 模块：`registerPassageConsumers` 删除 `document.parsed → passage-index` 分支与 `pipelineEnabled` 参数，仅保留删除/投影类消费者。
- `processing` 模块：
  - `ParseService.enqueue` 只服务 `parser-router` 阶段，必须带 pipeline 元数据（`runId/stepId/stepNo/attemptNo/chain`），删除无 pipeline 分支；
  - 删除 `ParseService.reparse`、`createParseEnqueuer().reparse` 与内部路由 `/internal/v3/parse/versions/:versionId/reparse`；
  - Python 解析回调仍 claim/source/complete/fail/assets，但 complete/fail 携带 step attempt 并推进 pipeline 步骤。
- `pipeline` 模块：删除 `processing.workflow` 能力插件与 `ProfileService`/路由/orchestrator/dispatcher/runtime 的 `gate` 依赖。

## 10. 前端 Workflows 调试页面

- 导航中 Workflows 入口常驻（不再判断 `processing.workflow` 插件启用）。
- Profile 编辑：
  - 增加 purpose 选择与展示；阶段可选集合来自插件接口中 `stage === true` 的插件及其 Artifact 契约；不按 `enabled` 过滤；
  - 支持任意顺序/数量（1..20）添加、删除、上下移动阶段；删除 `parserFirst`、`publisherLast`、`indexAtMostOne`、`excelOnly` 等前端硬编码校验，保存错误由后端返回并展示（含契约/冲突/purpose 提示）。
- Run 调试器：
  - 现有 run 列表/状态筛选/轮询保留；
  - step 详情展示：`plugin@version`、`config`、`config_hash`、`input/output` artifacts（类型、schemaVersion、值）、耗时、`error`、attempts 列表与事件时间线；
  - 后续 P1 可扩展产物下载、run 间 diff；本版至少落地 attempts、耗时、artifact 详情展示。
- 删除前端插件目录中的 `processing.workflow`、`transform.multimodal`、`transform.asr`、`chunker.*` 条目与文案引用，测试同步更新。

## 11. 数据模型与迁移

新增 forward-only 迁移（不改历史脚本）：

1. `v3.5_0003__pipeline_contract_and_runs.sql`
   - `processing_profiles` 增加 `purpose varchar(32) NOT NULL DEFAULT 'document_ingestion'` 与 check；
   - `pipeline_runs`：删除 `uk_pipeline_runs_version`；增加 `origin`、`idempotency_key`、`fence_token`、`plan_snapshot jsonb`；增加唯一 `(document_version_id, idempotency_key)` 与普通索引 `(document_version_id, started_at desc)`；
   - `document_versions` 增加 `pipeline_generation bigint NOT NULL DEFAULT 0`、`published_run_id bigint NULL`；
   - 新增 `pipeline_artifacts`（run/step/key/type/schema_version/cardinality/value，唯一 `(run_id, key)`，索引按 step/run）；
   - 新增 `pipeline_step_attempts`（step_id、attempt_no、status、error、lease_expires_at、时间，唯一 `(step_id, attempt_no)`）；
   - `pipeline_steps` 按需增加 `attempt_count int NOT NULL DEFAULT 0` 与 `lease_expires_at timestamptz NULL`。
2. `v3.5_0004__staged_pipeline_passages.sql`
   - `passages` / `chunks` 增加 `run_id bigint NULL REFERENCES pipeline_runs(id) ON DELETE RESTRICT`；
   - `passages` status check 增加 `staged`；唯一索引 `uk_passages_section` 重建为 `(document_version_id, run_id, chunker_version, section_no) NULLS NOT DISTINCT`；
   - 增加 `(run_id)` 索引与 `(document_version_id, run_id)` 索引；
   - `passage` 相关查询审计：凡读取 passages 的查询必须过滤 `p.status = 'active'`（或显式按 run 查询调试）。

## 12. API / 契约调整

- `packages/contracts/src/api/workflows.ts`：
  - `workflowProfileCreateSchema`/`VersionSchema` 增加 `purpose`（默认 `document_ingestion`），profile response 返回 `purpose`；
  - Stage 类型仍用 `workflowStageKindSchema`（不含 `source`）；
  - Run 详情：step 增加 `duration_ms`、`attempt_count`、`attempts[]`；新增 `artifacts`（input/output 的结构化格式）；
  - 可选 `reparse` 请求增加 `idempotency_key`；提供 run 重试接口（如 `POST /v3/pipeline-runs/:id/retry`，用于失败步骤重试）。
- 插件响应契约（`/v3/namespaces/:id/plugins`）暴露 `stage` 与 `inputs/outputs` 的 ArtifactContract 结构，供前端与调试页使用；生成的类型/客户端按仓库流程重新生成。
- 删除已删 manifest 相关契约/引用。

## 13. 实施阶段与优先级

按评审建议分阶段落地，P0 完成后才开放自由编排前端：

| 阶段 | 内容 | 优先级 |
| --- | --- | --- |
| A：架构收敛 | 删除 `PIPELINE_ENABLED` 与旧链路、pipeline 唯一入口、reparse 新建 run、删除处理链 gate 与空壳 manifest、Workflows 入口常驻 | P0 |
| B：数据流契约 | ArtifactContract 类型化、manifest 升级、profile 校验 + purpose、run 快照、运行期 artifact 校验/传递/溯源、publish/excel.publish 拆分、document.published 事件 | P0 |
| C：运行可靠性 | idempotency_key + generation/fencing、staged passages、原子发布、attempts/重试/租约回收、并发与崩溃集成测试 | P0 |
| D：自由编排 UI | 阶段自由编辑、purpose 选择、后端校验展示、artifact 调试展示 | P1 |
| E：调试增强 | 产物下载、事件时间线、run 间 diff、耗时/重试可视化增强 | P1 |
| F：扩展能力 | transform/multimodal/其他处理插件及 Handler | P2 |

- A/B/C 的迁移与接口设计按本版一次规划，可按阶段提交；不先做自由编排 UI 再补契约。
- 无现网数据，阶段切换不保留旧链路兼容；部署时清空在途旧任务即可。

## 14. 测试计划

单元/模块测试：

- Artifact 契约校验：任意顺序/数量（含 transform）、缺 required 输入、type/schemaVersion 不匹配、输出 key 冲突、未声明输出、声明 required 输出缺失、非法配置、未知插件/版本、`stage !== true`、purpose 终态不满足、空 stages。
- `PluginManifest` 与 contracts 同步、插件接口返回 `stage` 与契约。
- Orchestrator：快照固化；上一步 artifacts 传给下一步输入；契约违规失败；initial 幂等；不同 idempotency key 创建新 run；同键 retry 返回同 run；失败步骤在同 run 重试并保留 attempts；stale attempt 完成被忽略。
- 并发与发布（真实数据库集成测试）：
  - 两个 initial 并发只产生一个 run；
  - 两个 reparse（不同键）并发产生两个 run，旧 run publish 被 `run_superseded` 拒绝；
  - 旧 run 的 index 完成只写 staged 数据，检索不可见；
  - 新 run 发布后旧 run 迟到发布不能覆盖；publish 失败不污染当前生效版本；
  - 两个 step 输出同名 artifact 冲突处理。
- Handler：parser-router / index / publish / excel.publish 输出符合契约；无 Handler 时明确失败。
- Worker 装配：始终注册 pipeline consumers，不再注册 `document.parsed → passage-index`；catalog 不含已删 manifest。
- 迁移测试：新迁移可执行，重复 run 允许，唯一约束按幂等键生效。
- 前端测试：Workflows 常驻、自由阶段编辑、purpose 与校验错误展示、run/step artifacts/attempts 展示、插件目录清理。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`。

## 15. 风险与取舍

- 行为变化：处理链不再受 Namespace 插件启停门控；插件能力页处理类清单一并收敛；确定取舍。
- 自由编排责任：由 Artifact 契约 + purpose 兜底，系统不保证业务语义之外的效果；`custom` 明确不保证入库完整性。
- Worker Handler 可执行性：API 进程无法直接知道 Worker Registry，Agent 激活阶段只能校验 Catalog/契约；Handler 缺失在 run 启动/分发时明确失败（`handler_unavailable`），不静默跳过。
- 重解析并发：同版本新 run 启动会取消旧 run（`superseded`），旧 run 不可发布；被取消 run 的 staged 产物不可见，后续需要时增加清理维护任务。
- 契约升级成本：`inputs/outputs` 从 `string[]` 改为 `ArtifactContract[]` 会影响全部 manifest 与测试；本版一起完成并更新文档。
- 现有直接构建路径（rollback/版本切换）与 pipeline staged 行共存：通过 `run_id NULL` 保留旧行为并全量复核 `status='active'` 过滤。

## 16. 文档同步清单

- 本设计文档；
- `docs/design/V3_0_命名空间与插件架构.md`（manifest 清单、门控层次、删除空壳项）；
- `docs/design/V3_0_模块索引.md`（pipeline 职责与契约）；
- `docs/design/V3_2.3_处理.md`（pipeline 步骤推进、staged/发布、事件语义）；
- `docs/superpowers/specs/2026-12-08-pluginized-ingest-governance-design.md`（删除双路径/灰度口径，更新为现行单一链路）；
- `docs/plans/2026-12-16-knowledge-base-secondary-development-plan.md`（D10/D14 等口径与 PIPELINE_ENABLED=false 冲突项）；
- `docs/plans/2026-12-16-rag-knowledge-base-module-overview.md`（链路描述）；
- `tests/integration/compose.yaml` 删除 `PIPELINE_ENABLED`。
