# WP1/WP4 多模态与 WP9 审计/对账指标实机验证（2026-12-22）

环境：corekg 18080、TS worker（Prometheus 9465）、Python pipeline worker、远端 PostgreSQL/ES `ke_test_v3`、LLM 网关 `https://llm.yygu.cn/v1`（多模态 `qwen3-vl-plus`）、MinerU `https://mineru.test.i.yygu.cn:58081`。

## 图片

上传 `test-multimodal.png` 到测试命名空间 `TKhpH5zH0Zez`：`parsed/indexed`，`chunk_count=1`、`page_count=1`，chunk 内容为 OCR 文字“CoreKG 多模态测试 2026”与红色矩形描述；`/api/search` 命中该文档，evidence 指向 `b2`、page 1。

## 视频

生成 3 幕测试视频 `test-video.mp4`：提取 3 个关键帧并分别描述，生成 3 个 figure chunks（heading_path 含 `[00:00]`/`[00:01]`/`[00:02]`，页码 1/2/3）；搜索“视频里第三幕绿色三角形”首位命中第 3 帧，rerank=0.9897，evidence 指向 `b7`、page 3。

## 音频（ASR 服务待确认）

`test-audio.wav` 在未配置 `ASR_ENDPOINT` 时被领取 3 次重试后终态 `parse_status=failed`，错误 `asr_unavailable`；未伪造转写内容。配置 ASR 服务后可通过重解析恢复（首个失败版本 `current_version_id` 为空时 reparse 会落到最新版本）。

## MinerU 4.x 接口

- 4.x 参数 `lang_list`/`backend`/`parse_method`/`formula_enable`/`table_enable`/`image_analysis`/页码范围可通过环境变量传入。
- 直接以 `MINERU_API_MODE=async` 调用真实服务：提交 `/tasks` 返回 `task_id`，轮询至 completed，下载 `/result` ZIP 并解压得到 `content_list`（1 个 text 块）。
- 同步模式（auto 默认）上传 `tests/integration/fixtures/sample.pdf` 成功产出 1 chunk/1 page。

## 审计（WP9）

- 新建/改名/归档测试命名空间：`namespace.created`、`namespace.updated`、`namespace.archived` 均落审计，`dept_id=1`、`org_id=1`、`actor_id=1`，含 trace_id 与 before/after。
- 上传/重解析/检索/删除：`document.upload`、`document.reparse`、`retrieval.query`、`document.delete` 落审计；检索审计记录 `query_sha256`、长度、模式、top_k、结果数，不落原文。
- `GET /v3/audit-logs?dept_id=1` 与 `GET /v3/audit-logs/export?format=jsonl|csv` 返回 200；JSONL/CSV 脱敏 `email` 等敏感字段，`x-export-count` 正确。

## ES 对账指标化

- `POST /internal/v3/search/reconcile` 返回 `{"versionsSynced":9,"chunksIndexed":202,"staleDeleted":0,"durationMs":3237,"completedAt":"..."}`。
- `GET /internal/v3/search/reconcile/status` 与 `/healthz` 暴露 `last_reconcile`。
- Prometheus 9464 出现 `search_reconcile_runs_total{outcome="success"} 1`、`search_reconcile_duration` 直方图等指标；TS worker 9465 遥测已启动。

## 老 Office 格式（LibreOffice 转换层，2026-12-22 追加）

- Parser Router 新增 `doc`/`ppt`/`xls`（`parser.doc`/`parser.ppt`/`parser.xls`），分别走 `parse_document`（转 docx/pptx 后复用 TS 解析器）与 `parse_excel`（转 xlsx 后复用表格导入）；内置插件目录更新为 42 个。
- 新增 `LegacyOfficeConverter` 端口与 `createLibreOfficeConverter`：headless `soffice --convert-to`、独立 `UserInstallation` profile 与临时目录、120s 超时、默认 128MiB 输入上限、`LIBREOFFICE_BIN`/`SOFFICE_BIN`/常见路径自动发现；缺失时明确报 `office_converter_unavailable`。
- 单测：`@corekg/processing` 37 passed（含转换器成功/超时/ENOENT/stderr/超限用例）；`@corekg/workers-ts` 3 passed；前端插件目录与 UI 测试通过。
- 已通过 UAC 提权安装 LibreOffice 25.8.7.3（`C:\Program Files\LibreOffice\program\soffice.exe`，自动发现无需额外配置）。
- 真实验收：用 LibreOffice 生成 `legacy-report.doc`/`legacy-deck.ppt`/`legacy-sheet.xls` 并上传到临时命名空间：
  - `.doc` → `parser_version=docx@1.0.0`、`parsed/indexed`、1 passage/chunk，正文保留；
  - `.ppt` → `parser_version=pptx@1.0.0`、`parsed/indexed`、1 passage/chunk，正文保留；
  - `.xls` → `parser_version=excel@1`、`parsed`，`excel_sheets` 成功导入 `Data` 表（2 行 × 2 列，符合 Excel 不进文本索引的既有行为）。
  - 测试文档已删除、临时命名空间已归档。

## 历史失败老 Office 批量重解析（2026-12-22 追加）

- 命名空间 `TKhpH5zH0Zez` 中 59 个解析失败的老 Office 文档（56 `.doc` + 3 `.xls`）通过 `POST /api/file/:id/reparse` 批量重新入队 57 个（跳过 2 个 `~$` Office 所有者临时文件）。
- 57 个文档全部转换并解析完成（3 个 `.xls` 也成功导入）；随后进入 `index` 队列，文档解析阶段无失败。
- 期间发现并由 `excel-parser.ts` 修复：`专业英语字典.xls`（4.8MB）转换后存在大量格式空行/空列（`rowCount=1430`、`columnCount=257` 但实际仅约 300 个非空单元格），旧的稠密 `rowCount*columnCount` 扫描会拖死 TS worker；改为仅遍历非空格子并预设单元格上限后解析约 0.34s，`钻井词典2004第一版.xls`（8.6MB）也成功转换，转换输入上限调整为默认 128MiB（`LIBREOFFICE_MAX_BYTES`）。

## 检索降级修复（2026-12-22 追加）

- 现象：大语料（145 文档 / 4062 chunks / 2092 passages，含 17 万字符超长 passage）查询「汇报模板」时出现 `timeout_partial` 与 `rerank_unavailable`，前端显示 0.00 相关度。
- 根因：① 重排请求把完整 passage 原文发给 reranker，超长 passage 超过模型 8194 tokens 上下文，上游返回 400；② 远端 PostgreSQL 延迟下 2s `statement_timeout` 偶发超时。
- 修复：重排候选按文档裁剪至 2000 字符（原文返回不变）；`PostgresPassageSearch` 的 `statement_timeout` 默认 5000ms 并支持 `SEARCH_STATEMENT_TIMEOUT_MS`（500–30000ms）。
- 验证：修复后 semantic/exact 模式连续查询 `degraded=[]`，重排分数正常（例如 0.872/0.395/0.296），单次约 2.6–3.4s；retrieval 测试 102 passed。
