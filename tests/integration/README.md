# tests/integration

独立的跨模块集成测试项目。它自己创建被测系统，用真实模型跑完整业务流，结束后销毁。

## 前置

- Node >= 22
- Docker 或 Podman（含 compose）
- 能构建仓库镜像（基础镜像可访问）
- 真实模型：QA / Embedding / Rerank / Extraction；Embedding 必须是 **1024 维**
- 可选 MinerU；没有则 PDF 用例 skip

## 初始化

```bash
cd tests/integration
cp .env.example .env        # 填入真实模型与可选 MinerU
pnpm install --ignore-workspace
npx playwright install chromium   # UI_ENABLED=false 时可跳过
```

## 运行

```bash
node run.mjs                  # 全部套件
node run.mjs --only=smoke     # 只跑冒烟
node run.mjs --all            # 冒烟失败也继续
node run.mjs --keep           # 结束后保留环境，打印地址与凭据
node run.mjs --check          # 只校验配置
```

或仓库根：`pnpm test:integration`。规范与阈值说明见 `docs/contributing/integration-tests.md`。

## 套件

| 文件 | 内容 |
| --- | --- |
| `tests/smoke.test.mjs` | 系统起来、登录、上传、解析、检索、问答 |
| `tests/edge.test.mjs` | 格式、边界、权限、异常、限流 |
| `tests/storage.test.mjs` | 文件上传/下载/Range/派生、file bundle 与 Catalog、保留策略 |
| `tests/memory.test.mjs` | 记忆写入/召回/修正/导出/删除、共享空间资产、作用域错误 |
| `tests/query.test.mjs` | 内置与外部查询源、执行校验、失败/空结果、保存快照与血缘 |
| `tests/plugin-runtime.test.mjs` | 插件启停、服务登记、运行令牌、运行时文件/集合/记录/查询源 |
| `tests/smart-import.test.mjs` | 标签/问答/术语/图谱智能导入与 CSV 导入、插件禁用 |
| `tests/effect.test.mjs` | recall/MRR、事实与引用、judge 参考分、抽取质量 |
| `tests/interaction.test.mjs` | API/MCP 多步旅程、图谱抽取发布 |
| `tests/ui.test.mjs` | 浏览器：未登录跳转、模型页数据、真实探活、集成配置、初始化状态 |

## 边界

- 只访问 `web` 入口；不 import 仓库源码，不直连 PG/S3。
- 每次运行新项目名、新库、新卷；失败日志与截图写 `.artifacts/<runId>/`。
- CI 自动运行冒烟套件（`--only=smoke`），使用 compose 内的离线 fake-model，不需要外部密钥；其余套件仍由开发者用真实模型在本地按需执行。
- 效果套件有模型成本；`EFFECT_ENABLED=false`、`UI_ENABLED=false` 可关闭。

## 清理

```bash
podman compose -p corekg-v3-it-<runId> -f compose.yaml down -v --remove-orphans
```
