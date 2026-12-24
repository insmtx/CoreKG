"""V3 文档解析 Worker 入口：从 corekg 内部 HTTP 领取任务、解析并回传 IR。

不写业务库、不连对象存储；所有记录都通过 x-internal-token 内部路由完成。
"""

import json
import os
import shutil
import signal
import socket
import tempfile
import time

try:
    from loguru import logger
except ImportError:  # keep the module importable in test environments
    import logging

    logger = logging.getLogger(__name__)

from corekg_analyser.analyser_process import find_output_files, process_pdf_task_api
from corekg_analyser.bbox import convert_bbox_to_dpi
from corekg_analyser.ir import build_ir, build_plaintext_ir
from corekg_analyser.media import (
    build_audio_ir,
    build_image_ir,
    build_video_ir,
    enrich_figures,
    persist_figure_assets,
)
from corekg_analyser.v3_client import V3TaskClient

_stop_requested = False


def interrupt_handler(*args, **kwargs):
    """首次信号优雅退出，二次信号强制终止。"""
    global _stop_requested
    if not _stop_requested:
        logger.info("接收到退出信号，等待当前任务完成后退出（再次信号强制终止）...")
        _stop_requested = True
    else:
        logger.info("二次信号，强制终止")
        os._exit(1)


def build_task_ir(task, data, client=None):
    parser = task.get("parser")
    file_name = task.get("fileName", "")
    version_id = task["versionId"]

    if parser == "plaintext":
        text = data.decode("utf-8", errors="replace")
        return build_plaintext_ir(version_id, text, {"title": file_name})

    upload_asset = _asset_uploader(client, version_id)
    if parser == "mineru":
        return _build_mineru_ir(task, data, upload_asset)

    mime_type = task.get("mimeType") or ""
    if parser == "image":
        return build_image_ir(
            version_id,
            data,
            file_name=file_name,
            mime_type=mime_type,
            upload_asset=upload_asset,
        )
    if parser == "video":
        return build_video_ir(
            version_id,
            data,
            file_name=file_name,
            mime_type=mime_type,
            upload_asset=upload_asset,
        )
    if parser == "audio":
        return build_audio_ir(version_id, data, file_name=file_name, mime_type=mime_type)

    raise ValueError(f"unsupported parser: {parser}")


def _asset_uploader(client, version_id):
    if client is None:
        return None

    def upload(name, content, mime_type="application/octet-stream"):
        return client.upload_asset(version_id, name, content, mime_type)

    return upload


def _build_mineru_ir(task, data, upload_asset=None):
    file_name = task.get("fileName", "")
    workdir = tempfile.mkdtemp(prefix="corekg-pipeline-")
    try:
        suffix = _source_suffix(file_name)
        pdf_path = os.path.join(workdir, f"source{suffix}")
        with open(pdf_path, "wb") as file:
            file.write(data)

        output_path = os.path.join(workdir, "output")
        if not process_pdf_task_api(pdf_path, output_path):
            raise RuntimeError("mineru parse failed")

        result = find_output_files(output_path)
        json_path = result.get("json_path")
        if not json_path:
            raise RuntimeError("mineru content_list not found")

        convert_bbox_to_dpi(json_path, result.get("origin_path") or pdf_path)

        with open(json_path, "r", encoding="utf-8") as file:
            content_list = json.load(file)
        if not isinstance(content_list, list):
            raise ValueError("mineru content_list is not a list")

        metadata = {
            "title": task.get("fileName", ""),
            "page_count": _pdf_page_count(result.get("origin_path") or pdf_path),
            "parser_version": os.environ.get("MINERU_PARSER_VERSION", "mineru"),
        }
        ir = build_ir(task["versionId"], content_list, metadata)
        ir = enrich_figures(ir, result.get("images_path"))
        return persist_figure_assets(ir, result.get("images_path"), upload_asset)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _source_suffix(file_name):
    suffix = os.path.splitext(str(file_name or ""))[1].lower()
    if suffix and all(char.isalnum() and ord(char) < 128 for char in suffix):
        return suffix
    return ".pdf"


def _pdf_page_count(pdf_path):
    try:
        from pypdf import PdfReader

        return len(PdfReader(pdf_path).pages)
    except Exception:
        return 0


def process_task(client, task):
    data = client.download_source(task)
    ir = build_task_ir(task, data, client)
    client.complete(task, ir)


def main():
    base_url = os.environ.get("INTERNAL_API_BASE_URL", "")
    token = os.environ.get("INTERNAL_API_TOKEN", "")
    if not base_url or not token:
        raise SystemExit("INTERNAL_API_BASE_URL and INTERNAL_API_TOKEN are required")

    poll_seconds = float(os.environ.get("WORKER_POLL_SECONDS", "5"))
    worker_id = f"{socket.gethostname()}-{os.getpid()}"
    client = V3TaskClient(base_url, token, worker_id)
    logger.info(f"Worker {worker_id} 启动，轮询 {base_url}")

    while not _stop_requested:
        try:
            task = client.claim(1)
        except Exception as error:
            logger.error(f"领取任务失败: {error}")
            time.sleep(poll_seconds)
            continue

        if task is None:
            time.sleep(poll_seconds)
            continue

        try:
            process_task(client, task)
            logger.info(f"任务 {task.get('taskId')} 解析完成")
        except Exception as error:
            logger.error(f"任务 {task.get('taskId')} 解析失败: {error}")
            try:
                client.fail(task, str(error))
            except Exception as fail_error:
                logger.error(f"任务 {task.get('taskId')} 上报失败失败: {fail_error}")

    logger.info("Worker 正常退出")


def main_():
    signal.signal(signal.SIGINT, interrupt_handler)
    signal.signal(signal.SIGTERM, interrupt_handler)
    main()


if __name__ == "__main__":
    main_()
