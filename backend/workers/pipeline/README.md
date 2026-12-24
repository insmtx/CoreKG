# V3 Python 解析 worker

从 corekg 内部 HTTP 路由领取解析任务，产出 V3 Document IR（`packages/contracts/src/ir/document-ir.ts`）并回传。

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `INTERNAL_API_BASE_URL` | 是 | — | corekg 地址，如 `http://corekg:8080` |
| `INTERNAL_API_TOKEN` | 是 | — | 与 corekg `INTERNAL_API_TOKEN` 一致，走 `x-internal-token` |
| `WORKER_POLL_SECONDS` | 否 | `5` | 空队列轮询间隔 |
| `MINERU_ENDPOINT` | 否 | — | MinerU 解析接口；优先于配置文件 |
| `ANALYSER_CONFIG` | 否 | `./config/analyser_config.yaml` | 配置文件路径，不存在时忽略 |
| `MINERU_PARSER_VERSION` | 否 | `mineru` | 写入 IR 的 `metadata.parser_version` |
| `MINERU_API_MODE` | 否 | `auto` | `auto`/`sync`/`async`；`auto` 在 `/file_parse` 不可用时回退 4.x 异步 `/tasks` |
| `MINERU_BACKEND` / `MINERU_LANG_LIST` | 否 | 空 / `ch` | MinerU 4.x `backend`（pipeline、hybrid-auto-engine 等）与语种列表 |
| `MINERU_PARSE_METHOD` / `MINERU_FORMULA_ENABLE` / `MINERU_TABLE_ENABLE` / `MINERU_IMAGE_ANALYSIS` | 否 | 服务端默认 | MinerU 4.x 解析开关 |
| `MINERU_TASKS_ENDPOINT` / `MINERU_POLL_INTERVAL_SECONDS` / `MINERU_POLL_TIMEOUT_SECONDS` | 否 | 由 `MINERU_ENDPOINT` 推导 / `2` / `300` | 异步任务地址与轮询参数 |
| `MULTIMODAL_BASE_URL` / `MULTIMODAL_ENDPOINT` | 否 | — | OpenAI 兼容视觉网关；图片、视频关键帧、MinerU figure 描述使用 |
| `MULTIMODAL_MODEL` | 否 | `qwen3-vl-plus` | 多模态模型名 |
| `MULTIMODAL_OCR_MODEL` | 否 | — | 可选，单独逐字 OCR 模型 |
| `MULTIMODAL_API_KEY` | 否 | 复用 `MODEL_API_KEY` | 视觉网关密钥 |
| `MULTIMODAL_TIMEOUT_SECONDS` / `MULTIMODAL_MAX_TOKENS` | 否 | `60` / `768` | 视觉调用超时与输出上限 |
| `VIDEO_FRAME_INTERVAL_SECONDS` / `VIDEO_PHASH_THRESHOLD` / `VIDEO_MAX_KEYFRAMES` | 否 | `1` / `5` / `12` | 视频抽帧间隔、phash 差异阈值、最大关键帧数 |
| `ASR_ENDPOINT` / `ASR_MODEL` / `ASR_API_KEY` | 否 | — / `whisper-1` / — | OpenAI 兼容转写接口；未配置时音频报 `asr_unavailable` |

## 启动

```bash
pip install -r requirements_analyser.txt
cp config/analyser_config.yaml.example config/analyser_config.yaml  # 可选
python doc_worker_main.py
```

## 与 V2 的差异

- 只复制了 worker 用得到的代码：`analyser_process.py` 的 MinerU 调用与 `find_output_files`、`json_to_md.py`、`__init__.py`。
  没有复制 `task/`、`tools/`、`others/`、`video/`、`gpuinfo.py`、chunk worker。
- 不访问对象存储，也不依赖 boto3 / `tools.s3_*`：源文件通过 `GET .../source` 下载，IR 通过 `POST .../complete` 内联回传。
- 任务领取/回调走 V3 内部路由（`x-internal-token`），不再轮询 V2 `knowledge.GetPendingTask`。
- `config/analyser_config.yaml.example` 删除了 S3 段。
- `requirements.txt` / `requirements_analyser.txt` 只保留 requests / PyYAML / loguru / pypdf / Pillow / opencv-python-headless / imagehash（后三者用于视频关键帧）。

## 测试

```bash
python3 -m pytest tests -q
```

测试不依赖 MinerU、网络或 pypdf：`pypdf` 只在 bbox 转换时按需导入；多模态/ASR 测试通过 monkeypatch 桩函数覆盖。
