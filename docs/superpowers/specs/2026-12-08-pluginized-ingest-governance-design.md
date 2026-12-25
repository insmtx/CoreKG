# 知识化前置处理插件化 + 数据治理模块 设计

- 日期：2026-12-08
- 状态：已评审通过。Plan 1（pipeline core）见 `docs/superpowers/plans/2026-12-08-pluginized-ingest-governance-pipeline.md`；Plan 2（governance）待 Plan 1 契约稳定后另行编写。
- 2026-12-25 取代注：本设计的**双路径/灰度口径**（`PIPELINE_ENABLED` 开关、新旧链路并存、处理链插件门控）已被处理链单一化取代——pipeline 是唯一入库链路，开关与旧 `document.parsed → passage-index` 消费已删除，处理链相关 `NamespacePluginGate` 与空壳 manifest 已删除，excel 发布拆出 `excel.publish`。现行设计见 `docs/superpowers/specs/2026-12-25-pipeline-single-path-design.md`；下文相关段落保留为历史决策记录，标注处不再代表现行行为。
- 范围：M2 CoreKG 的 source → document → processing → passage 知识化前置链路，新增轻量编排与治理能力
- 依据：`docs/decisions/2026-12-04-v3-baseline.md`、`docs/V3_仓库目录划分.md`、`docs/design/V3_2.1_数据源.md`、`V3_2.2_文档.md`、`V3_2.3_处理.md`、`V3_2.4_语段与索引.md`、`V3_3.4_抽取.md`

## 1. 意图与为什么

现在"文件/数据 → 知识"是一条写死的代码路径：`processing` 用 `routeParser` 按 mime 选 mineru/plaintext/excel，解析完发 `document.parsed`，`passage` 固定消费后分块、embedding。要加一种解析器、一种清洗规则、一种切块策略，或给某个空间单独配一套处理方式，都得改主流程并在三个模块里各改一处；也完全没有"治理"阶段（PII、去重、分类、质量门禁）。

目标是把这条前置链路变成**配置文件驱动的插件链**：按空间（未来按租户）声明要走哪些插件、各带什么参数；每个插件是可注册、可版本化、可观测的执行单元；"数据治理"独立成一个模块，既有文档级规则，也有跨文档的语料级规则。

驱动场景：
- 新产品/新客户接入新格式、新清洗规则时，改配置而不是改代码。
- 不同空间对同一份内容有不同处理与治理策略（如 A 空间开脱敏、B 空间不开）。
- 为将来"客户/第三方自带插件"留出插槽：现在插件随产品发布，但契约保证以后能换成沙箱执行。

## 2. 目标 / 非目标

### 目标

1. 处理链由 `ProcessingProfile`（按 space 配置、可版本化）声明，插件在编译期注册、按配置启用。
2. 阶段之间事件驱动执行，但有持久化 `pipeline_runs` / `pipeline_steps` 账本保证顺序、幂等、重放与可观测。
3. `governance` 成为独立 bounded context：文档级治理插件（PII、规范化、分类、质量）接入处理链；语料级治理（去重、质量扫描）异步消费发布完成事件。
4. 既有的 `document.parsed` / `passage.created` / `document.deleted` 等事件语义与下游消费者（如 3.4 抽取）保持可用。
5. 换插件、换参数、换 profile 版本都能追溯到"哪份内容、哪个插件版本、什么配置、什么产物"。

### 非目标（v1 不做）

- 不在运行时执行客户/第三方上传的代码。只留 `PluginHost` 插槽。
- 不做可视化流程编排器；v1 只做 API + 每个空间一个默认 profile。
- 不重构 `source` 连接器；数据库/业务记录/API 仍按 2.1 落成 document，再进同一条处理链。
- 不做留存策略、跨域血缘、双向写回。
- 不做发布前阻塞式语料去重（见 §4.7，v1 用发布后撤回）。
- 不造第二套队列/事件/存储；复用现有 `jobs`、`outbox_events`、`event_consumer_inbox`、对象存储、PG。

### 反目标（即使能跑也算失败）

- 引入隐式事件顺序：没有账本、靠事件到达顺序推进阶段。
- 插件执行结果无法从配置 + 输入复现（缺 `plugin@version`、`profile_version`、规则快照）。
- 治理"先取后滤"：任何返回知识或统计的接口绕过权限过滤。
- 为插件化把 `domain` 依赖到 `infrastructure` / 其它模块内部。

## 3. 约束

- Singer §4/§5/§9/§10/§11：模块只从包名公开入口导入；`domain → application`、`infrastructure → domain/application ports`；跨模块只走注入 Port、HTTP 或事件，不跨库 join。
- 新表必须带 `org_id`、`space_id`（或可推导父外键），并建 `(space_id, status)` 索引。
- 业务写入一次用例一个事务；不跨 PG/ES 做分布式事务；派生副本可重建。
- 权限过滤下推：治理结论、处理链产物同样按 space 过滤。
- 迁移只增不改，见 `docs/contributing/migration-spec.md`。
- 事件必须带 Schema、版本、幂等键、追踪 ID、重试策略。

## 4. 方案（已选 B+C）

### 4.1 备选与取舍

| 方案 | 做法 | 评价 |
| --- | --- | --- |
| A. 就地配置化 | 在 parse/passage 等入口各加"读配置选实现" | 快，但"插件"只是三处 if/else，无统一 manifest/版本/发现，将来支持第三方要重写；治理无处安放 |
| B. 统一契约 + 独立治理 | 新建 `pipeline` + `governance`，统一 Plugin manifest/registry/profile，现有 job/outbox 当底座 | 能真正叫插件化，`PluginHost` 是通往沙箱插件的旋转门 |
| C. 纯事件编排 | 每插件订阅事件、发下一事件 | 最松耦合，但顺序/幂等/partial 全散进事件，难保证确定性 |

**结论：采用 B 的契约与模块划分 + C 的事件驱动执行，外加持久化 run/step 账本。** 纯 C 的最大问题是"正确性靠事件到达顺序"，账本把顺序、幂等、重放和可观测从事件流里提出来，变成可查询的真相源；事件只做传输。这是本设计最关键的决策。

### 4.2 执行模型（B+C 的落地口径）

```text
profile(versioned) ──compile──> pipeline_run + pipeline_steps(pending, 有序)
        │
        ▼
 orchestrator(消费 run.started / step.completed / step.failed)
        │  emit pipeline.step.requested(step_no, plugin@version, config, inputs)
        ▼
 dispatcher(PluginHost, 从共享 PluginRegistry 取 handler；今天 in-process)
        │  各阶段用已有机制干活：parser→parse job；index→index job；
        │  transform→进程内执行；publisher→PassageService.publishVersion
        ▼
 完成方在一事务内写产物 + emit pipeline.step.completed(step_id, step_no, outputs)
        │
        ▼
 orchestrator 按 steps 顺序推进下一条，或发终态 pipeline.run.completed / .failed
```

- **账本是真相源**：`pipeline_runs.status` + `pipeline_steps.status` 决定推进，事件只触发推进。重复投递由 `event_consumer_inbox` + `(run_id, step_no)` 唯一约束吸收。
- **阶段可异步**：`parser` 的 `step.requested` 处理器只负责提交 `parse` job（Python worker 现行 claim 协议不变），真正的 `step.completed` 由解析回调事务里发出；`index` 同理由 `index` job 完成时发出；`transform` 在进程内直接完成。
- **幂等**：run 键 `run:{version_id}:{profile_version}`，数据库唯一索引 `(document_version_id, profile_version)` 兜底，重复启动返回已有 run；step 键 `step:{run_id}:{step_no}`；各阶段 job 的 `idempotencyKey` 用 `{kind}:{run_id}:{step_no}`（同一版本换 profile 重跑会生成新 run，不能复用旧版本的 job key）；产物写入沿用既有唯一约束 upsert。编排推进只接受当前 run/step 的合法跃迁（`running/pending` 条件更新），重复或乱序事件直接忽略。
- **失败**：阶段自己负责终态失败事件 `pipeline.step.failed`（见 §4.9），不依赖 `jobs` 的 `dead_letter`（框架不发该事件）。单步重试由 `jobs` 的 `retry/backoff` 负责；进程内 job handler 仅在最后一次尝试（`job.attempts >= job.maxAttempts`）失败时发 `step.failed`；Python 解析回调失败是终态，由 `ParseService.fail` 直接发 `step.failed`；dispatcher 遇到运行期未知插件直接写 `step.failed`，不靠 outbox 重试。`step.failed` 发出即终态，orchestrator 将 run 置 `failed`（`retryable` 仅作排障信息）。
- **部分**：解析 `metadata.partial=true` 仍算 succeeding，与 2.3 现状一致。
- **重放**：新 `profile_version` 或插件升级 → 同 version 新开 run，旧 run 与产物保留，按 profile_version 区分。失败 run 的重试复用该 run（`POST /v3/pipeline-runs/{id}/retry` 重跑失败步），不新开行，避免唯一索引冲突。

### 4.3 阶段目录与产物

| kind | 插件（v1） | 执行 | 输入 → 输出 |
| --- | --- | --- | --- |
| `parser` | `parser-router`（config: `chain:[mineru, plaintext]`） | 提交 `parse` / `parse_excel` job | 源文件 → `ir_uri` |
| `transform` | `governance.pii` / `governance.normalize` / `governance.classify` / `governance.quality` | 进程内（经 `PluginHost`） | IR → findings + 可选 `governed_ir_uri` |
| `index` | `passage.index`（config: `chunkerVersion`、`modelProfileId`） | 提交 `index` job（复用 `PassageService.buildVersion` 的切块+embedding+证据部分，不切当前版本） | IR → `passages`/`chunks`/`chunk_vectors`/证据 |
| `publisher` | `passage.publish`（由 `passage` 注册） | 进程内 | `PassageService.publishVersion`：text 为 `SwitchCurrent` + 作废旧版本 + 发 `passage.created`；excel 仅切当前版本 |

**解析器按 mime 路由**：`parser` 阶段不是"钉死一个解析器"，而是 `parser-router` 插件按 profile 给的可用链和 mime/后缀选具体解析器；选中的具体解析器名与版本写进 `pipeline_steps.output_ref` 与 `document_versions.parser_version`。这样同一 text profile 里 PDF 走 mineru、`.txt` 走 plaintext，不需要按 mime 各配一份 profile。excel 由 `contentKind='excel'` 决定，profile 只用 `parser-router` 选 excel + `passage.publish`，不接 transform/index/embedder；v1 excel 同样进入 `pipeline_runs` 账本。

**index 是原子的**：现有 `buildVersion` 把切块、embedding、证据写在同一 job；设计不把它拆坏。切块策略与 embedding 模型通过 `index` 插件的 config 选择，而不是拆成两个 step。`passage` 注册 `passage.publish` 插件，publisher 调用 `PassageService.publishVersion` 完成当前版本切换、旧版本失效与 `passage.created`；`document` 不再实现第二套 publish 逻辑，只保留现有 `switchCurrentVersion` 作为 `passage` 的注入 Port（同时发 `index.switched` 与审计）。

### 4.4 插件契约

共享契约放 `packages/framework/src/plugins/`（不是业务模块，避免模块互相 import）；provider 在组合根注册。

```ts
type PluginKind = 'source' | 'parser' | 'transform' | 'index' | 'publisher'

interface PluginManifest {
  name: string                // e.g. 'governance.pii'
  version: string             // semver，进 profile 与 step 记录
  kind: PluginKind
  configSchema: ZodType      // v1 直接用 Zod schema，保存 profile 时解析校验
  inputs: string[]            // ['source'|'ir'|'governed_ir'|'passages']
  outputs: string[]
  supports: Array<'text' | 'excel'>  // 与 content_kind 对齐
}

interface PluginHandler {
  // 收到 step.requested；返回 void 表示已异步启动（如提交 job），
  // 由真正的完成方后续发 step.completed。
  handle(step: StepRequest): Promise<void>
}

interface PluginRegistry {
  register(manifest: PluginManifest, handler: PluginHandler): void
  get(nameAtVersion: string): { manifest: PluginManifest; handler: PluginHandler } | undefined
  list(): readonly PluginManifest[]
}
```

- 保存 profile 时用 `configSchema` 校验配置，未知 `plugin@version`、kind 不匹配、`supports` 与 `contentKind` 冲突立即 400，不等到运行期。
- `PluginHost` 是执行侧抽象：今天 `InProcessPluginHost` 直接调用 handler；以后新增 `WasmPluginHost`/远程实现，注册表与编排不改。**这是方案 2 的旋转门**。
- 阶段输入/输出一律是可序列化 artifact 引用（对象存储 URI 或表键），不是内存对象，保证沙箱插件将来可参与。
- 保存期校验只需要 `manifest`，不需要 handler：API 进程可只装配 manifests（见 §4.6 进程拓扑）。

### 4.5 ProcessingProfile

按空间一份默认，可多份命名 profile 供后续按目录/mime 覆盖（v1 只启用默认）。

```json
{
  "name": "default",
  "version": 1,
  "contentKind": "text",
  "stages": [
    { "kind": "parser",   "plugin": "parser-router@1.0.0", "config": { "chain": ["mineru", "plaintext"] } },
    { "kind": "transform","plugin": "governance.rules@1.0.0", "config": { "rules": ["gvr_ab12cd34@3", "gvr_ef56gh78@1"] } },
    { "kind": "index",    "plugin": "passage.index@1.0.0", "config": { "chunkerVersion": "heading-v1", "modelProfileId": 12 } },
    { "kind": "publisher","plugin": "passage.publish@1.0.0", "config": {} }
  ],
  "corpusGovernance": {
    "dedup": { "mode": "near", "threshold": 0.9, "action": "flag" },
    "quality": { "minScore": 0.3, "action": "flag" }
  }
}
```

- **版本化**：任何字段变化 → `version+1`，新 run 用新版本；旧 run 保留。profile 行不可变（只增版本），`is_default` 指向当前生效版本。
- **解析**：`ProfileResolver` 按 space 取 `is_default` 的 profile；找不到时由 pipeline 的 `PipelineStarter.start` 用代码内建 default（按 `contentKind` 取 text/excel 阶段，经 registry 校验）懒建一行 `name='default', version=1, is_default=true`；同一 space 并发首启由唯一索引兜底。
- **规则引用**：文档级治理的具体配置不放 profile，而是引用 `governance_rules` 的可版本行；pipeline 在 `start` 时通过可注入的 `StageConfigResolver` 钩子解析阶段配置（Plan 1 内置 identity/resolver，Plan 2 注入 governance 规则快照解析），解析结果连同 `config_hash` 写入 `pipeline_steps.config`，所以 `profile_version + plugin@version + step.config` 足以复现结果（见 §4.7）。
- **入口**：`pipeline` 模块提供 `PipelineStarter.start` 实现：事务内解析 profile → 创建 run+steps（按 `(document_version_id, profile_version)` 幂等）→ 写 `document_versions.profile_version` → 发 `pipeline.run.started` 与首个 `pipeline.step.requested`。`document` 只注入 `PipelineStarter` Port，在业务事务提交后调用。
- **兼容**：内容为 excel 时，`document_versions.content_kind='excel'`，profile 用 excel 档；excel 档不接 transform/index，与 2.3/2.4 现行一致。

### 4.6 与现有模块的关系

| 模块 | 变化 |
| --- | --- |
| `pipeline`（新） | 拥有一切 profile / run / step / 编排 / dispatcher / PluginHost |
| `governance`（新） | 拥有治理规则、发现、审核；注册文档级 transform handler；注册语料级 consumer |
| `processing` | 注册 `parser-router` 插件（内部仍用 `routeParser` 选 mineru/plaintext/excel）；把 `ParseService` 包成 handler，提交 `parse`/`parse_excel` job；worker 回调事务里发 `pipeline.step.completed`，并保留 `document.parsed` |
| `passage` | 注册 `passage.index` 与 `passage.publish` 插件；`index` job 完成写 passages/chunks/vectors/证据、置 `index_status='indexed'`、发 `step.completed`，**不再**在 `index` 内切当前版本；`publish` 处理器调用 `PassageService.publishVersion`（切换当前版本、失效旧版本、发 `passage.created`）；移除对 `document.parsed` 自动入队的旧消费（开关开启时）（2026-12-25 已取代：永久删除；index 写 staged 产物、publish 原子发布并置 `index_status`） |
| `document` | 不实现 publish 逻辑；ingest 后在事务外通过注入的 `PipelineStarter` Port（与现有 `ParseEnqueuer` 同型）启动 run，不再直接 `parse.Enqueue`；保留 `switchCurrentVersion` 给 `passage` 调用 |
| `source` | 不变；其产出 document/version 后进入同一链。`SourceConnector` 先映射为 `source` 插件类型，但 v1 不强制走 pipeline 的 source 阶段 |
| 组合根 | 见下 |

**进程拓扑（关键）**：

- `backend/corekg`（HTTP API）：只装配 **manifests**（供 profile/rule 保存期校验），**不**注册 pipeline/governance 消费者、不跑编排、不跑 job。现有 `createRuntimeModule()` 保持无 handlers/consumers。
- `backend/workers/ts`：装配完整 registry（manifests + handlers），跑 orchestrator、dispatcher、语料级治理 consumer、以及 `parse_excel`/`index`/`extract`/`source_sync` job。
- 编排只在 workers 单点推进，避免 API 与 worker 双进程竞争同一 run；`outbox` 的 claim 锁与 `event_consumer_inbox` 仍是第二重保险。

> 依赖方向：`pipeline` 只依赖 framework/contracts；`governance`/`processing`/`passage` 依赖 framework 的插件契约与 `packages/contracts/events`，不互相 import。provider handler 通过注册表被 dispatcher 调用，注册动作发生在组合根。

### 4.7 治理模块

**文档级（接入 pipeline 的 `transform`）**

| 插件 | 作用 | v1 动作 |
| --- | --- | --- |
| `governance.pii` | 检测证件号/手机号/邮箱/银行卡等敏感片段（正则 + 词典，可扩模型） | `redact` 生成 `governed_ir_uri`；或 `flag`/`block` |
| `governance.normalize` | 全半角、空白、页眉页脚残留、统一编号 | 产出规范化 IR |
| `governance.classify` | 按 taxonomy 打分类/标签 | 写 document tags（复用 0017） |
| `governance.quality` | 空内容比、乱码、过短等打分 | `block` 或 `flag` |

**配置唯一来源**：规则只在 `governance_rules` 表编辑（append-only 版本）。profile 的 `transform` 配置只引用 `rule_public_id@version`；编译器解析规则并把快照写进 `pipeline_steps.config`，`findings.rule_id` 指向规则行。**不存在 profile 内联与规则表两份配置**。`transform` 插件 `governance.rules` 在运行时只按 step 内的快照执行，不再回查规则表，保证复现。

**语料级（独立 consumer）**

| 规则 | 触发 | 作用 | v1 动作 |
| --- | --- | --- | --- |
| `dedup` | `pipeline.run.completed`（publisher 之后） | 精确（content_hash）+ 近似（shingle/simhash） | `flag` 或 `block` |
| `quality` | 同上 | 跨文档质量基线 | `flag` |

- **`block` 是发布后撤回**：语料级治理在 publisher 之后运行，无法"阻止 SwitchCurrent"。`block` 语义定义为：把该 `document_version.status='invalid'`、清索引/向量（复用 `InvalidateVersion`）、若存在上一有效版本则切回、发 `document.unpublished`。`flag` 只写 finding，人工确认后再撤回。
- 发布前的阻塞式去重（在 index 后、publish 前拦截）列为后续增强，v1 不做；本设计的 `block` 不承诺"从未暴露"。
- PII/quality 属于文档级，在 publish 前执行，可真正拦截；只有语料级 dedup/quality 是事后。

### 4.8 数据模型

新迁移（`database/migrations/`，按 `v3.2_` 序列；Plan 1 落 0001–0002，Plan 2 落 0003）：

`v3.2_0001__create_processing_profiles.sql`
```sql
CREATE TABLE processing_profiles (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  name varchar(64) NOT NULL,
  version int NOT NULL,
  content_kind varchar(16) NOT NULL DEFAULT 'text',
  stages jsonb NOT NULL,
  corpus_governance jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_default boolean NOT NULL DEFAULT false,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_processing_profiles_kind CHECK (content_kind IN ('text','excel')),
  CONSTRAINT ck_processing_profiles_status CHECK (status IN ('active','archived'))
);
CREATE UNIQUE INDEX uk_processing_profiles_public_id ON processing_profiles(public_id);
CREATE UNIQUE INDEX uk_processing_profiles_version ON processing_profiles(space_id, name, version);
CREATE UNIQUE INDEX uk_processing_profiles_default ON processing_profiles(space_id, content_kind)
  WHERE is_default AND status = 'active';
CREATE INDEX idx_processing_profiles_space_status ON processing_profiles(space_id, status);
```

`v3.2_0002__create_pipeline.sql`
```sql
CREATE TABLE pipeline_runs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL,
  space_id bigint NOT NULL,
  document_id bigint NOT NULL,
  document_version_id bigint NOT NULL,
  profile_id bigint NOT NULL REFERENCES processing_profiles(id) ON DELETE RESTRICT,
  profile_version int NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'running',
  current_step int NOT NULL DEFAULT 0,
  error text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT ck_pipeline_runs_status
    CHECK (status IN ('running','succeeded','blocked','failed','canceled'))
);
CREATE UNIQUE INDEX uk_pipeline_runs_public_id ON pipeline_runs(public_id);
CREATE UNIQUE INDEX uk_pipeline_runs_version ON pipeline_runs(document_version_id, profile_version);
CREATE INDEX idx_pipeline_runs_space_status ON pipeline_runs(space_id, status);

CREATE TABLE pipeline_steps (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL,
  space_id bigint NOT NULL,
  run_id bigint NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  step_no int NOT NULL,
  kind varchar(16) NOT NULL,
  plugin varchar(64) NOT NULL,
  plugin_version varchar(32) NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_hash varchar(64) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'pending',
  input_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  job_id bigint,
  error text NOT NULL DEFAULT '',
  started_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT ck_pipeline_steps_kind
    CHECK (kind IN ('source','parser','transform','index','publisher')),
  CONSTRAINT ck_pipeline_steps_status
    CHECK (status IN ('pending','running','succeeded','skipped','failed','blocked'))
);
CREATE UNIQUE INDEX uk_pipeline_steps_public_id ON pipeline_steps(public_id);
CREATE UNIQUE INDEX uk_pipeline_steps_order ON pipeline_steps(run_id, step_no);
CREATE INDEX idx_pipeline_steps_space_status ON pipeline_steps(space_id, status);
```

`v3.2_0003__create_governance.sql`
```sql
CREATE TABLE governance_rules (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  name varchar(64) NOT NULL,
  version int NOT NULL DEFAULT 1,
  kind varchar(16) NOT NULL,          -- pii | normalize | classify | quality | dedup
  scope varchar(16) NOT NULL,         -- document | corpus
  plugin varchar(64) NOT NULL,        -- governance.pii 等
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  action varchar(16) NOT NULL,        -- redact | flag | block | tag
  severity varchar(16) NOT NULL DEFAULT 'medium',
  enabled boolean NOT NULL DEFAULT true,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_governance_rules_kind CHECK (kind IN ('pii','normalize','classify','quality','dedup')),
  CONSTRAINT ck_governance_rules_scope CHECK (scope IN ('document','corpus')),
  CONSTRAINT ck_governance_rules_action CHECK (action IN ('redact','flag','block','tag')),
  CONSTRAINT ck_governance_rules_status CHECK (status IN ('active','disabled','deleted'))
);
CREATE UNIQUE INDEX uk_governance_rules_public_id ON governance_rules(public_id);
CREATE UNIQUE INDEX uk_governance_rules_version ON governance_rules(space_id, name, version);
CREATE INDEX idx_governance_rules_space_status ON governance_rules(space_id, status);

CREATE TABLE governance_findings (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL,
  space_id bigint NOT NULL,
  rule_id bigint REFERENCES governance_rules(id) ON DELETE SET NULL,
  document_id bigint NOT NULL,
  document_version_id bigint NOT NULL,
  passage_id bigint,
  target varchar(16) NOT NULL,        -- block | passage | document
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,   -- span/block_ref/score/dup_of
  status varchar(16) NOT NULL DEFAULT 'open',  -- open | accepted | ignored
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_governance_findings_target CHECK (target IN ('block','passage','document')),
  CONSTRAINT ck_governance_findings_status CHECK (status IN ('open','accepted','ignored'))
);
CREATE UNIQUE INDEX uk_governance_findings_public_id ON governance_findings(public_id);
CREATE INDEX idx_governance_findings_space_status ON governance_findings(space_id, status);
CREATE INDEX idx_governance_findings_doc ON governance_findings(document_id);
```

- `document_versions` 增加 `profile_version int NOT NULL DEFAULT 0`（记录本次 run 用的 profile 版本）；`pipeline_runs` 是编排真相源，`document_versions.parse_status/index_status` 降级为对外的投影列，保持 API 兼容。
- `governance_rules` 是 append-only 版本：改规则 = 新 version 行；旧 version 被已发出的 step 快照引用，不被改写。
- 所有新表带 `org_id`/`space_id`（`pipeline_steps` 随 run 继承，仍显式存以支持下推），满足硬约束。

### 4.9 事件与契约

新增事件（`packages/contracts/events`，带 version / idempotency / trace）：

| 事件 | 载荷要点 | envelope |
| --- | --- | --- |
| `pipeline.run.started` | run_id、document_version_id、profile_id、profile_version | `aggregate_type='pipeline_run'`、`aggregate_id=run_id`、`aggregate_version=profile_version` |
| `pipeline.step.requested` | run_id、step_id、step_no、kind、plugin、plugin_version、config、inputs | `aggregate_type='pipeline_step'`、`aggregate_id=step_id`、`aggregate_version=1` |
| `pipeline.step.completed` | run_id、step_id、step_no、status、outputs、plugin、plugin_version | 同上 |
| `pipeline.step.failed` | run_id、step_id、step_no、error、retryable | 同上 |
| `pipeline.run.completed` | run_id、version_id、steps 摘要 | `pipeline_run`、`aggregate_version=total_steps+1` |
| `pipeline.run.failed` / `.blocked` | run_id、error、blocking findings | 同上 |
| `governance.finding.raised` | finding_id、rule、document/version、action | `aggregate_type='governance_finding'`、`aggregate_id=finding_id`、`aggregate_version=1` |
| `document.unpublished` | document_id、version_id、reason | `document`、version_no |

**envelope 为什么这样定**：`OutboxPublisher.hasNewerPublished` 会在"同 `event_type + aggregate_type + aggregate_id` 且已有更大 `aggregate_version` 发布"时丢弃旧事件。若所有 step 事件共享 `aggregate_id=run_id` 并递增 `aggregate_version`，乱序/重试会被静默丢弃。因此 step 事件一律用 `aggregate_id=step_id`（每步独立），run 事件用 `run_id` 并只在终态发一次。step 内部的重复请求/完成由账本状态与 `(run_id, step_no)` 兜底。

**失败不被死信通知**：`JobRuntime` 耗尽重试只把 `jobs.status` 置 `dead_letter`，不发事件；因此终态失败由阶段自己发 `pipeline.step.failed`（handler 在 `job.attempts >= job.maxAttempts` 时发；解析失败在 `ParseService.fail` 里发）。run 不再卡在 `running`。

保留事件：`document.parsed`（parse 步骤完成时仍发，兼容非 pipeline 观察者）、`passage.created`（**publisher 完成后**发，3.4 抽取依赖）、`document.deleted`（invalidate 不变）。`document.uploaded` / `document.version_created` 保留，但 run 启动走注入 Port，不靠这两个事件。

### 4.10 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET/POST | `/v3/processing-profiles` | 列表 / 新建（校验 registry 与 configSchema） |
| GET/PUT | `/v3/processing-profiles/{id}` | 详情 / 改（PUT 生成新 version） |
| POST | `/v3/processing-profiles/{id}/activate` | 设为该 space 默认 |
| GET | `/v3/pipeline-runs/{id}` | run + steps，排障用 |
| POST | `/v3/pipeline-runs/{id}/retry` | 重跑失败步或整条 |
| GET/POST | `/v3/governance/rules` | 规则列表 / 新建（新 version） |
| GET/PATCH/DELETE | `/v3/governance/rules/{id}` | 改/停用/软删 |
| GET | `/v3/governance/findings` | 发现列表（按文档/状态/cursor） |
| POST | `/v3/governance/findings/{id}/accept` \| `/ignore` | 人工处理 |

接口层收 `public_id` → 解析内部 `id` → 调域服务，符合 ID 约定。

### 4.11 权限与安全

- 权限复用现有 `space` 资源类型（`ResourceType` 不扩）：查看 profile/rule/finding 需 `read`，管理需 `write`。理由：空间管理员本就管空间内一切配置；新增资源类型要改 `packages/shared` 联合与角色种子，v1 不值得。
- PII 检测结果与发现详情含敏感片段：`detail` 只存脱敏摘要或 hash，不落原文；日志不打印 finding `detail` 与 IR 文本。
- 语料级去重只在本 space 内比较，不跨 space 泄漏内容指纹。
- 插件配置里凡密钥只允许 `*_ref`；`configSchema` 不含明文凭据。

### 4.12 观测

- `/healthz` 增 `pipeline.plugins`（注册数）、`pipeline.running`（积压 run 数）。
- 指标：每 plugin@version 的 step 耗时 / 失败率 / 重试次数；blocked run 数；findings 按 kind。
- `/v3/pipeline-runs/{id}` 是排障入口：看到卡在哪个 step、输入/输出引用、错误、`config_hash`。

## 5. 兼容与迁移

- 新迁移只增表与一列；无存量回填。`document_versions.profile_version` 默认 0 表示"旧路径产物"。
- 灰度：`PIPELINE_ENABLED` 开关。关闭时走现有 parse→passage 老路径；开启时新上传（及 source 同步新建版本）走 pipeline。两条路径并存一个版本，避免一次性切换造成回归。（2026-12-25 已取代：开关与旧链路删除，pipeline 唯一入库链路，不做双路径/灰度。）
- excel：v1 同样进入 `pipeline_runs` 账本，不走 transform/index，只 parser(excel)+`passage.publish`，与 2.3 现状一致。（2026-12-25 更新：excel 发布拆出独立 `excel.publish` 阶段。）
- 事件兼容：`document.parsed`、`passage.created`、`document.deleted` 名称与关键字段不变；`passage` 的旧 `document.parsed` 自动入队消费者在开关开启时不注册。（2026-12-25 已取代：该消费者永久删除；`document.parsed` 仅表示解析完成，发布语义由新事件 `document.published` 承载。）
- 回滚：关开关 + 不删新表；已产生的 `governed_ir_uri`、findings 保留，旧路径忽略即可。（2026-12-25 已取代：无开关可关，回滚为回退旧镜像。）

## 6. 测试

- 单元：
  - profile → 有序 steps 编译；未知 plugin / 非法 config / kind 不匹配 / supports 冲突在保存期失败。
  - registry 注册与解析；重复注册/版本冲突报错。
  - orchestrator 状态机：requested→running→completed→next→terminal；失败重试与最后一次发 `step.failed`；重复事件幂等；乱序事件不丢推进。
  - governance 规则快照写进 step.config；`redact` 后 IR 不含敏感原文；finding 不落原文。
- 集成（真实 PG，缺环境 skip）：
  - 上传 → run 依序 parser→transform→index→publisher → 可检索；`passage.created` 被 3.4 消费。
  - 配 `governance.pii action=block` → run `blocked`、版本不切换、检索不到。
  - 语料级近似去重命中 → flag / 撤回（`document.unpublished`）符合配置。
  - 换 profile 版本重跑 → 新 run、旧产物保留、检索只认当前版本。
- 负向：坏 IR 整份拒绝；不支持 mime 在 enqueue 期失败；越权访问 profile/finding 403。

## 7. 实施顺序（供计划阶段展开）

1. `framework/src/plugins`：manifest/registry/host 契约 + 单测。
2. 迁移 0001–0003 + `document_versions.profile_version`；`pipeline` 域与仓储、编译、编排消费者（先只跑 parser→publisher 最小闭环）。
3. `processing` 注册 `parser-router`（text+excel）、回调发 step.completed / step.failed；`document` 加 `PipelineStarter` Port；`PIPELINE_ENABLED` 灰度开关。（2026-12-25 已取代：开关删除，pipeline 始终装配。）
4. `passage` 注册 `passage.index`，把 `buildVersion` 拆出"切当前版本"给 publisher，接 step.completed，移除旧自动入队。
5. `governance` 文档级插件 + 规则版本 + findings + 审核接口。
6. 语料级治理（dedup/quality）异步 consumer + 撤回逻辑。
7. profile/run/governance 的 HTTP 接口与 `packages/contracts` 契约先行。
8. 观测、集成测试、文档回填（更新 `V3_2.3_处理.md`、新增模块索引行与目录划分、进程拓扑）。

## 8. 留给实现者决定的

- 语料级去重的相似度算法与索引（simhash + 桶 / pg_trgm）：先用 PG 可实现的方案，量大再换。
- profile 是否支持按目录/mime 覆盖（v1 只默认档）：表结构已留 `name`，启用时机后定。
- `governed_ir_uri` 与原始 `ir_uri` 的关系：redact 是否生成新 IR 副本、证据如何回指原 block，需在实现时对齐 1.4 证据定位（本设计假设保留原 IR、治理产物是派生态，证据仍指原 block）。

已拍板（不再留给实现期）：`PluginRegistry` 与 `PluginHost` 契约放 `packages/framework/src/plugins`；dispatcher 用单个 `pipeline.step.requested` 消费者 + 注册表查表；excel v1 进入 `pipeline_runs` 账本（只 parser + publish）；`PipelineStarter` 独立于 `ParseEnqueuer`，由 `pipeline` 模块实现并注入 `document`；配置 schema 用 Zod；publisher 由 `passage.publish` 插件调用 `PassageService.publishVersion`；文档级规则快照通过 `StageConfigResolver` 钩子解析。

## 9. 决策记录（本设计做出、可被推翻）

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| B+C 的确定性 | 事件传输 + 持久化 run/step 账本 | 纯 C 靠到达顺序不可靠；账本给顺序/幂等/重放/可观测 |
| 插件执行形态 v1 | in-process `PluginHost`，注册表查表 | 不需要沙箱；留 WASM/远程插槽满足"方案 2" |
| 治理独立性 | 独立 `governance` 包 | 用户要求独立插件化模块；文档级接链、语料级独立消费 |
| 阶段传输 | 复用 `jobs` 干重活，`outbox` 做阶段完成协调 | 不造第二套队列；与现有 parse/index 拓扑一致 |
| 解析路由 | `parser-router` 插件按 mime 在 profile 给的链里选 | 一个 text profile 同时服务 PDF/文本，不按 mime 配多份 |
| 切块/embedding | 合并为原子 `index` 阶段，策略走 config | 现有 `buildVersion` 原子，拆开会重复事件/孤儿数据 |
| 治理配置归属 | `governance_rules` 是唯一编辑面，profile 只引用；step 存快照 | 单一真相源 + 结果可复现 |
| 语料级 block | 发布后撤回（v1），不做发布前阻塞 | 与"异步不阻塞"一致；阻塞式去重后置 |
| run 启动 | document 注入 `PipelineStarter` Port，事务后调用 | 沿用现有 `ParseEnqueuer` 模式，非跨模块同步调用 |
| 终态失败 | 阶段自己发 `pipeline.step.failed` | 框架死信不发事件，不能靠它 |
| 事件 envelope | step 事件 `aggregate_id=step_id`；run 事件 `run_id` | 避开 `hasNewerPublished` 静默丢弃 |
| 进程归属 | API 只装配 manifests；workers 跑编排/consumers | 保存期可校验，推进单点无竞态 |
| 权限资源 | 复用 `space` 的 read/write | 不扩 `ResourceType`，复用空间管理员角色 |
| 灰度 | `PIPELINE_ENABLED` 双路径并存 | 降低一次性切换回归风险（2026-12-25 已推翻：硬切单一链路，无现网负担，见取代注） |

## 10. Builder-check 结论（2026-12-08）

评审提出 9 条，全部已归并到正文；其中不需要作者拍板、由本设计直接决定的：解析按 mime 路由、index 原子化、治理配置单一来源、语料 block 撤回语义、死信感知、事件 envelope、进程拓扑、权限资源类型、run 启动方式。仍需产品确认的只剩：**语料级 `block` 是否可接受"发布后撤回"而非发布前拦截**（若必须零暴露，需改成 index 后、publish 前的阻塞式去重，并加一个同步治理阶段）。

### 冲突裁决（2026-12-15）

为让 Plan 1 可直接实施，以下实现期冲突在设计层定稿：

1. **publisher 归属**：`passage` 注册 `passage.publish@1.0.0`，调用 `PassageService.publishVersion`；`document` 不实现 `PublishService`；插件名由 `document.publish` 改为 `passage.publish`。
2. **excel**：v1 进入 `pipeline_runs` 账本，阶段为 parser + `passage.publish`，`parser-router` manifest `supports: ['text','excel']`，`completeExcel` 同样发 `step.completed`。（2026-12-25 更新：excel 发布拆出 `excel.publish`。）
3. **配置校验**：`configSchema` 用 Zod schema；保存 profile 时对每个 stage 的 config 解析校验，非法 400；Plan 1 为三个内置插件提供 schema。
4. **默认 profile 与入口**：`pipeline` 实现 `PipelineStarter.start`，懒建内建 default profile；`document` 所有 ingest 入口（上传、新版本、source 同步）统一在事务后调用注入的 starter；启用时不再注册旧 `document.parsed → index` 消费者。（2026-12-25 已取代：无开关，旧消费者永久删除。）
5. **失败与重试**：`step.failed` 只在终态发；job handler 在 `attempts >= maxAttempts` 发，callback 失败直接发，dispatcher 未知插件直接记失败；失败 run 的重试复用原 run，不新开行。
6. **规则快照 seam**：Plan 1 的 `start` 预留可注入 `StageConfigResolver`，Plan 2 注入治理规则解析；Plan 1 不建 `governance_rules`/findings 表与 API。
