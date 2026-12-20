# 独立集成测试（tests/integration）

- 状态：现行。集成测试项目、套件划分、外部依赖与阈值的唯一出处。
- 设计：`docs/superpowers/specs/2026-12-05-v3-integration-tests-design.md`
- 计划：`docs/superpowers/plans/2026-12-05-v3-integration-tests.md`

## 1. 定位

`tests/integration/` 是一个**独立 Node 项目**，不是 pnpm workspace 成员：

- 自带 `compose.yaml`，在运行期创建并销毁整套 V3 栈（postgres、corekg、insgraph、worker、pipeline、web，以及 CI 冒烟用的 fake-model）。
- 只通过 `web` 发布的 HTTP / SSE / MCP 入口与 Playwright 浏览器接触系统。
- **禁止** import `packages/*`、`backend/*`、`frontend/*` 的源码或测试工具；禁止直连 PG、S3、ES。
- 真实模型与 MinerU 由 `.env` 注入，仓库不保存任何凭据。
- CI（`.github/workflows/ci.yml` 的 `integration-smoke`）只自动跑冒烟套件，使用 compose 内的离线 fake-model（`deployment/demo/fake-model.mjs`），不需要外部密钥；其余套件由开发者用真实模型按需执行。

与仓库的唯一耦合是镜像构建：复用 `deployment/build/*.Dockerfile` 与 `backend/workers/pipeline/Dockerfile`。

## 2. 目录

```text
tests/integration/
├── compose.yaml            # 六服务栈，仅 web 发布端口
├── .env.example            # 模型 / MinerU / 阈值 / judge / UI 配置样例
├── config.mjs              # 读 env、校验、挑空闲端口
├── run.mjs                 # 一条命令：建环境 → 初始化 → 跑套件 → 销毁
├── seed.mjs                # 登录、建 provider、四类模型档案、探活
├── fixtures/               # 语料、xlsx / csv / pdf / txt、期望值
└── tests/
    ├── smoke.test.mjs      # 冒烟：登录、上传解析、检索、问答引用
    ├── edge.test.mjs       # 功能边角：格式、版本、删除、鉴权、限流、校验
    ├── storage.test.mjs    # 存储：文件/Range/派生、file bundle、保留策略
    ├── memory.test.mjs     # 记忆：写入/召回/修正/导出/删除、空间资产
    ├── query.test.mjs      # 联邦查询：源、执行、保存快照与血缘
    ├── plugin-runtime.test.mjs # 插件运行时：启停、服务、令牌、文件/集合/记录/查询源
    ├── smart-import.test.mjs   # 智能导入：标签/问答/术语/图谱、CSV、插件禁用
    ├── effect.test.mjs     # 效果：Recall@5 / MRR、事实、引用、抽取、Excel
    ├── interaction.test.mjs# 完整交互：管理、来源、多轮、SSE、MCP、图谱、权限
    ├── ui.test.mjs         # 浏览器 UI（Playwright）
    └── support/            # client / context / metrics / browser 封装
```

## 3. 运行

```bash
cd tests/integration
cp .env.example .env            # 填真实模型与 MinerU
pnpm install --ignore-workspace # 不在根 workspace 内
node run.mjs                    # 全流程
```

仓库根提供转发：

```bash
pnpm test:integration
make integration-test
```

常用参数：

| 参数 | 作用 |
| --- | --- |
| `--check` | 只校验配置，不建容器 |
| `--only=smoke,edge` | 只跑指定套件 |
| `--all` | 冒烟失败后仍继续（默认为节省模型成本而停止） |
| `--keep` | 保留栈并打印 URL 与管理员凭据，便于排查 |

`EFFECT_ENABLED=false`、`UI_ENABLED=false` 分别关闭效果与 UI 套件。

CI 冒烟（无需 `.env`/真实模型，失败时上传 `.artifacts/`）：

```bash
MODEL_BASE_URL=http://integration-fake-model:8080/v1 MODEL_API_KEY=ci \
MODEL_QA_MODEL=ci-chat MODEL_EMBEDDING_MODEL=ci-embedding \
MODEL_RERANK_MODEL=ci-rerank MODEL_EXTRACTION_MODEL=ci-extraction \
JUDGE_ENABLED=false EFFECT_ENABLED=false UI_ENABLED=false \
node tests/integration/run.mjs --only=smoke
```

## 4. 配置

全部来自 `tests/integration/.env` 或同名环境变量，详见 `.env.example`。

- `MODEL_BASE_URL` / `MODEL_API_KEY`：默认模型端点；四个场景可用 `MODEL_<SCENE>_BASE_URL` / `MODEL_<SCENE>_API_KEY` 覆盖。
- `MODEL_QA_MODEL` / `MODEL_EMBEDDING_MODEL` / `MODEL_RERANK_MODEL` / `MODEL_EXTRACTION_MODEL`：必填。
- `MODEL_EMBEDDING_DIMENSIONS`：必须为 `1024`；Schema 固定 `vector(1024)`，不匹配时启动前失败。
- `MINERU_ENDPOINT`：配置后 PDF 用例才执行，否则 `skip`。
- `JUDGE_*`：评审模型；只作参考分数写入报告，不单独决定通过。
- `EFFECT_*_MIN`：效果阈值。
- `UI_HEADLESS`：浏览器是否无头。

`run.mjs` 将模型端点主机名写入 `T_MODEL_PROVIDER_HOST_ALLOWLIST`；外部模型从容器不可达时，seed 会指出场景、模型名与主机。

## 5. 四类套件

| 套件 | 目标 | 失败处理 |
| --- | --- | --- |
| smoke | 栈可用、基础链路通 | 默认停止后续，避免继续消耗模型成本 |
| edge | 边界与错误路径：格式、空文件、超大文件、重复版本、软删/清理、401/403/404、限流、请求校验 | 独立失败，不阻塞其它套件 |
| storage | 文件上传/下载/Range/派生、file bundle 与 Catalog/lineage、namespace 与组织保留策略 | 独立失败 |
| memory | 用户与共享空间记忆写入、列表、召回、修正、导出、删除、低置信度跳过、作用域错误 | 独立失败 |
| query | 内置/外部查询源、单目标校验、失败与空结果保存拒绝、保存快照资产与血缘、运行记录 | 独立失败 |
| plugin-runtime | 插件启停、服务登记与 URL 校验、运行令牌签发/轮换/吊销、运行时鉴权、文件/集合/记录/查询源 | 独立失败 |
| smart-import | 标签/问答/术语/图谱预览与批量导入、问答 CSV 导入、图谱校验错误、插件禁用 | 独立失败；preview 对真实模型输出差异做宽松断言 |
| effect | 客观指标 + 阈值：Recall@5、MRR、事实命中、引用命中、抽取实体/关系召回、Excel 问数；judge 分只记录 | 指标低于阈值即失败，报告写到 `.artifacts/<runId>/effect-report.json` |
| interaction | 管理旅程、来源同步、多轮问答、SSE、会话历史、API Key、MCP、旧接口信封、图谱建图/抽取/审核/发布/查询/归档、成员越权 | 独立失败 |
| ui | 真实浏览器：未登录跳转、模型页数据、真实探活、集成配置、初始化状态 | 失败不阻塞 API/MCP；无浏览器时 `skip` |

UI 只使用可见文本与 accessibility role，不依赖源码 CSS/DOM。失败截图与控制台错误写到 `.artifacts/<runId>/ui/`。

## 6. 外部依赖与隔离

- 每次运行独立 compose 项目名、数据库名、卷、随机 JWT / 内部 token / 模型加密密钥 / 插件回调密钥。
- 仅 `web` 发布随机端口；其余服务只在 compose 内网。
- 测试数据按套件与子用例使用独立 Namespace；图谱在已有 Namespace 内创建。
- worker 订阅 `memory` 与 `maintenance` 队列，用于记忆抽取/重建与压缩任务。
- 结束执行 `down -v --remove-orphans`；`--keep` 时打印清理命令。
- 测试连真实中间件，缺环境时必须在配置阶段失败或对可选能力 `skip`，不得依赖本机残留数据。

## 7. 失败诊断

| 现象 | 先看 |
| --- | --- |
| 启动超时 | `.artifacts/<runId>/compose-logs.txt`、`compose-ps.txt` |
| 模型探活失败 | seed 输出中的场景、模型名、主机；容器到模型端点的网络 |
| 解析卡住 | 文档版本的 `parse_status` / `index_status`；`pipeline` 日志 |
| 效果不达标 | `effect-report.json` 的 recall / MRR / facts / citations / judge |
| 抽取无候选 | `extraction` 运行状态、`error`、fixtures 本体与文档是否同 Namespace |
| UI 失败 | `.artifacts/<runId>/ui/*.png` 与控制台错误 |

轮询统一有超时并保留现场，不会无限等待。
