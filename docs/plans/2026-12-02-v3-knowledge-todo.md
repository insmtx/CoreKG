# V3 知识库待办清单（不含知识图谱）

> **⚠️ 已废弃**
>
> **已废弃：本文已被 `docs/plans/2026-12-04-v3-implementation.md`（TypeScript + Singer，知识库 v1，17 条）取代；批次与待办只作历史参考。**
>
> **已废弃：本文按 Go 栈编写，V3 已转 TypeScript + Singer，仅保留工作项拆分与验收思路；路径、代码、命令按 `docs/V3_技术栈.md` 重写后再用。**
>
> 下文出现的 `go.mod`、`go build/test`、`cmds/`、GORM 与 `vendor/` 补丁都只代表 2026-12-02 当时的方案，**不要照抄**。现行技术栈与代码落点见 `docs/V3_技术栈.md`，目录与依赖见 `docs/V3_仓库目录划分.md` 与根 `AGENTS.md`；批次划分与验收判据仍可复用。

> 日期：2026-12-02
> 依据：`docs/plans/2026-12-02-v3-refactor.md`（17 条主计划）、`docs/design/V3_0_模块索引.md`
> 范围：只列**知识库主链路**（上传 → 解析 → 语段 → 索引 → 检索 → 证据 → 问答）。知识图谱（`insgraph`）另立项，见文末。
> 技术栈基线：TypeScript + Singer Framework（`pnpm lint / typecheck / test / build`），文档已废弃，见文首横幅。

## 一、谁归谁

| 归属 | 内容 | 对应工作项 |
| --- | --- | --- |
| **知识库（本清单）** | `core` 地基 + `corekg` 文档/检索链路 | 第 1～10 条 |
| 知识图谱（另立项） | `insgraph` 实体/关系/事实/本体/投影 | 第 11～14 条（11 已定稿，12～14 未定稿） |
| 消费层（共用，先只做知识库部分） | 2.6 上下文与问答、4.1 知识 API、4.3 旧接口适配、4.4 客户端网关 | 第 15、16 条 |
| 运营层（共用） | 5.2 评估、5.3 可观测、5.4 部署 | 第 17 条 |

三条划分规则：

- **`core` 不拆**：账号、空间、权限、任务、事件、模型网关、证据、审计是知识库和图谱共用的地基，必须在知识库链路里先落地，图谱直接复用。
- **`insgraph` 零改动**：图谱只消费 `passage.created` 事件和第 9 条写好的 `evidences`。本清单里的 7、9 做完就算给了图谱入口，不因图谱推迟而回改。
- **图谱不进知识库的验收门**：知识库 v1 不依赖任何实体/关系/图查询，第 4.1 里的 `Graph`/`Fact` 路由留 404 占位。

## 二、待执行（已确认，按批次排）

批次是有依赖的：同一批次内可并行，跨批次不行。

### 批次 A：骨架与契约

- [ ] **A1｜第 1 条 仓库骨架**（仓库目录划分）
  产出：`V2/` 归档冻结、`backend/` 服务骨架（`corekg`/`insgraph`/`cli`）+ `packages/` workspace、根 `package.json`/`pnpm-workspace.yaml` 与 `.gitignore` 调整。
  门：`pnpm build` 通过；`git status` 里没有 V2 的真实配置文件；`V2/` 无 `vendor/`。

- [ ] **A2｜第 2 条 领域契约冻结**（1.1、1.2、1.4）
  产出：`idgen`（`public_id` 生成/校验/插入重试）、`organization`/`knowledge_space`/`space_membership` 契约、`Evidence` 模型、`company→organization`、`forest→knowledge_space` 映射。
  门：`pnpm test`（idgen 契约用例）通过；所有新表 `public_id` + `uk_*_public_id`；`space` 与 `forest` 的 1:1 唯一索引生效。

### 批次 B：地基（3 条可并行）

- [ ] **B1｜第 3 条 权限模型与下推**（1.3）
  产出：`authz.Visibility`（`space` / `restricted` / `Truncated`）、`VisibleIDs`、SQL 下推条件。
  门：`space_id=0` 表示组织级；`acl_read>1000` 置 `Truncated`；负向测试：无权限主体查不到受限内容。

- [ ] **B2｜第 4 条 任务与事件基础设施**（1.5、1.6）
  产出：`jobs` 表（`FOR UPDATE SKIP LOCKED`）、`event` 发布/订阅（at-least-once、handler 幂等）。
  门：不接 NATS 也能跑；同一事件投递两次，handler 结果一致（upsert 幂等）。

- [ ] **B3｜第 5 条 模型网关收敛**（1.7）
  产出：`backend/core/kellm`（从 `V2/apps/kellm` 整体复制）、`model_profiles`（含 `scene='embedding'`）、Embedding/Rerank。
  门：维度校验在网关做；日志异步批量写、队列满丢弃；`secret_ref` 不落明文。

### 批次 C：身份与空间落库

- [ ] **C1｜第 6 条 空间/身份落库 + 存量迁移**（1.1、1.2、5.1）
  产出：`organizations`（`companies`）、每 org 一个 `default` workspace、成员从 `ke_resource_scope` + `forest.manager_ids` 映射、`keinit migrate --dry-run/--verify`。
  门：存量表**不加 `NOT NULL`**（V2 仍写同库）；迁移可重跑且幂等；`--verify` 能报出未映射的组织/成员数。

### 批次 D：文档链路（D1 → D2 → D3 严格串行）

- [ ] **D1｜第 7 条 文档版本与删除语义**（2.2）
  产出：`documents` / `document_versions` / `document_nodes` / `audit_logs`；`parse_status` 与 `index_status` 分离；`SwitchCurrent`；`Purge`（24h + force + reason）。
  门：读路径全部过滤 `status='active'`；新版本索引完成才切 current；`Purge` 同事务写审计、按外键顺序删。

- [ ] **D2｜第 8 条 解析与 Document IR**（2.3）
  产出：保留 Python `pipeline`（PDF/MinerU + 纯文本），TS 侧校验 IR；Office/图片返回 `ErrParserUnavailable`；部分成功 `parsed + partial=true`。
  门：IR 结构校验失败不落库；`partial` 的版本能看出缺哪些块。

- [ ] **D3｜第 9 条 Passage 与索引 Profile**（2.4）
  产出：`passages` / `chunks` / 可选 `chunk_vectors`、IR 分节、确定性切块、`index.Backend` 的 PG 实现、`Build`（含 `document_passage` 证据）、pgvector 探测与降级、`keinit reembed`。
  门：有 pgvector 走 HNSW；没有则启动成功、`/healthz` 报 `vector:false`、关键词可搜、chunk 标 `lexical`；同一 Passage 换模型身份不变。

### 批次 E：检索

- [ ] **E1｜第 10 条 检索分级与证据返回**（2.5）
  产出：`retrieval.Engine`（向量 + 关键词并发 → RRF k=60 → 按 Passage 聚合 → 可选 rerank）、`POST /internal/retrieval/query`（内部探针）、降级矩阵、证据装配。
  门：关掉 rerank / 关掉 pgvector 都能返回；`adaptive|agentic` 回退 Fast 并标 `mode_fast_fallback`；每条结果带 `document_version_id` + ≥1 条证据。

### 批次 F：消费层（知识库）

- [ ] **F1｜第 15 条 Context + 知识 API（知识库子集）**（2.6、4.1）
  产出：`corekg/context`（任务模板、去重、排序、token 预算）+ `/v1/retrieval/query`、`/v1/context/resolve`、`/v1/evidences/{public_id}`、`/v1/spaces`；`public_id` 边界、错误码、`trace_id`、golden 契约、OpenAPI；森林问答改用统一引擎。
  门：响应零自增主键；别的 org 的 `public_id` 返回 404；不带 key 401；`/v1/graph/query`、`/v1/facts` 501；森林模式回答带引用且能点回原文。

> 第 15 条**不含** MCP/SDK（4.2）：4.2 的工具一半是图查询，只做知识库版必然返工。旧 MCP 工具由第 16 条适配，新 MCP/SDK 与图谱工具一起做（记为 15b）。

## 三、知识库 v1 的"能用"定义

一条链路端到端跑通才算知识库做完：

```
上传 PDF → 解析出 IR → 切出 Passage/chunk → 写入向量（或降级为关键词）
→ 提问 → 向量+关键词召回 → RRF → rerank → 返回段落 + 出处（文档/版本/页码/块）
→ 聊天把结论连同引用一起说给用户
```

对照检查：

- [ ] 一次上传，`document_versions.index_status` 从 `parsed` 走到 `indexed`
- [ ] 检索结果能点回原文（`document_version_id` + `page` + `block_id`）
- [ ] 换 embedding 模型只新增 `model_profiles` 行，历史 Passage 的 `id` 不变
- [ ] 删文档后检索立刻查不到（不依赖索引清理，靠 `status` 过滤）
- [ ] 没有 pgvector 的库也能跑通上面整套（只是只有关键词召回）
- [ ] 森林模式问答的回答能点回原文（引用不是凑数）

## 四、待确认（本清单后面要逐条谈）

| 顺序 | 待谈 | 为什么现在没定 |
| --- | --- | --- |
| 1 | 第 16 条 兼容层：4.3 旧接口适配 + 4.4 客户端网关 | 要先知道 4.1 的最终路径才能写适配映射（现在路径已定：`/v1` 四个接口） |
| 2 | 第 17 条 的**知识库子集**：5.2 检索/解析评估、5.3 观测、5.4 部署 | 5.2 的抽取评估、5.3 的投影指标属于图谱 |
| 3 | **2.1 数据源**：目前 17 条里没有对应工作项 | 主计划漏了这一条（Excel Forest / 飞书 / DB Knowledge 的连接器与同步）。要么新增一条，要么明确"V3 先只支持上传，连接器另立" |
| — | 15b MCP/SDK（4.2） | 已拆出，随图谱立项，不进知识库 v1 |

## 五、跨条目固定检查（每次提交前过一遍）

- [ ] 依赖锁定文件（`pnpm-lock.yaml`）随提交；`node_modules/`、`dist/`、生成文件不入库，生成文件不手改
- [ ] 入口只有 `backend/<service>/src/main.ts` 与 `backend/cli/<name>/src/index.ts`；业务逻辑不进 `backend/`
- [ ] 新脚本编号 `v3.0_{seq}__*.sql`，已发布的只增不改；两棵树共用 `yg_init_exec_recourd`
- [ ] 新表都带 `org_id`、`space_id` 与 `(space_id, status)` 索引；对外表都有 `public_id`
- [ ] `public_id` 只出现在 HTTP/MCP/SDK 边界，域服务签名只收 `bigint`
- [ ] 共享 PG/ES/NATS/MinIO 的命名空间（`ke_v3_`、`v3.`）在对应工作项里落地
- [ ] `pg_trgm` 视为必需（缺了直接失败）；`vector` 视为可选（缺了自动降级并上报）

## 六、待拍板（只列影响知识库的）

- **D3｜数据面何时切 PG**：存量 MySQL（Excel Forest / DB Knowledge）迁移时间窗，影响第 6 条与第 9 条的执行顺序。
- **D5｜chunker 变更是否重建历史 Passage**：`chunker_version` 已进唯一键，默认只对新版本生效；要不要对存量跑一次重建，取决于检索质量评估（5.2）。
- D2（图投影用 Nebula 还是 PG 原生）、D4（首开 MCP Tool 数量）属图谱/消费层，不在本清单。

## 七、知识图谱（暂缓，只登记不展开）

| 工作项 | 内容 | 状态 |
| --- | --- | --- |
| 15b | MCP/SDK（4.2）+ 图谱工具 | 拆自原第 15 条，随图谱立项 |
| 第 11 条 | 实体/关系 + 抽取候选（3.1、3.4） | 已定稿，随图谱立项执行 |
| 第 12 条 | 消歧 + 发布审核（3.5、3.6） | 未定稿 |
| 第 13 条 | 事实/事件/本体（3.2、3.3） | 未定稿 |
| 第 14 条 | 图存储反转与投影（3.7） | 未定稿 |

图谱侧的前置依赖全都落在本清单里：`evidences`（第 7 条）、`passages` + `passage.created` 事件（第 9 条）、`jobs`（第 4 条）、`kellm`（第 5 条）、`authz`（第 3 条）；对外接口的 `public_id` 边界与 501 占位由第 15 条铺好，图谱的 `/v1/graph/query`、`/v1/facts` 只需填实现。这些做完，图谱可以直接开工，不需要回改知识库。
