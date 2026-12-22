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
- 新增 `LegacyOfficeConverter` 端口与 `createLibreOfficeConverter`：headless `soffice --convert-to`、独立 `UserInstallation` profile 与临时目录、120s 超时、8MiB 输入上限、`LIBREOFFICE_BIN`/`SOFFICE_BIN`/常见路径自动发现；缺失时明确报 `office_converter_unavailable`。
- 单测：`@corekg/processing` 37 passed（含转换器成功/超时/ENOENT/stderr/超限用例）；`@corekg/workers-ts` 3 passed；前端插件目录与 UI 测试通过。
- 本机当前未安装 LibreOffice：尝试静默安装官方 MSI 因当前 shell 非管理员失败（Windows Installer 2503/1603）；部署时需安装 LibreOffice 或设置 `LIBREOFFICE_BIN` 指向 `soffice.exe`。真实 `.doc/.ppt/.xls` 转换验收待二进制就绪后补跑。
