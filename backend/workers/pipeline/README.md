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
- `requirements.txt` / `requirements_analyser.txt` 只保留 requests / PyYAML / loguru / pypdf。

## 测试

```bash
python3 -m pytest tests -q
```

测试不依赖 MinerU、网络或 pypdf：`pypdf` 只在 bbox 转换时按需导入。
