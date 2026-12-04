# MinerU 验收步骤（M2）

本目录的 pytest 默认不依赖 MinerU。扫描件 / 表格 / bbox 的验收需要真实 MinerU，按下面的步骤在部署环境执行；没有 `MINERU_ENDPOINT` 时该项记为 skip，不伪造通过。

## 1. 启动 MinerU

```bash
# 任选一种：本地服务或已有集群地址
export MINERU_ENDPOINT=http://127.0.0.1:8888
curl -sS "$MINERU_ENDPOINT/health" || true
```

Worker 读取顺序：环境变量 `MINERU_ENDPOINT` > `config/analyser_config.yaml` 的 `analyser_api_url`。两者都没有时 MinerU 路径不可用，纯文本仍可解析。

## 2. 起 corekg 与 worker

```bash
export INTERNAL_API_BASE_URL=http://127.0.0.1:8080
export INTERNAL_API_TOKEN=dev-internal-token   # 与 corekg 一致
python3 backend/workers/pipeline/doc_worker_main.py
```

corekg 侧 `JOB_QUEUES` 必须包含 `parse`；Excel 走 TS worker 的 `parse_excel`，不在此列。

## 3. 验收用例

1. 上传一份含表格的 PDF，确认：
   - `document.parsed` 事件出现，`version.parse_status='parsed'`；
   - `GET /v3/documents/:id/versions/:versionNo/...` 的 IR 中 `blocks` 非空；
   - 表格 block 的 `table.cells` 保留行列，`location.page` 与 `bbox` 有值。
2. 上传一份扫描件 PDF，确认 OCR 文本非空、页码/bbox 可用于证据高亮。
3. 上传 txt/md，确认走 `plaintext`，不调用 MinerU。
4. 上传不支持的 mime，确认整份失败且不产生空文档。

## 4. 记录

在 `docs/plans/2026-12-04-v3-v2-parity.md` 的 M2 验收处记录实际输出：

```text
MINERU_ENDPOINT=<地址> 日期=<YYYY-MM-DD>
- 表格 PDF: parsed, blocks=..., tables=...
- 扫描件: parsed, pages=..., bbox=ok
或
- MinerU: skipped（未提供 MINERU_ENDPOINT）
```

## 5. 自动化测试

```bash
cd backend/workers/pipeline
python3 -m pytest tests -q
```

`tests/test_ir.py` 覆盖 IR 形状；MinerU 调用本身需要上面的真实端点，未配置时按 skip 处理。
