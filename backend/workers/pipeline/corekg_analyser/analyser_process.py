"""MinerU HTTP client and output discovery.

The old implementation also shipped S3 helpers, markdown prefixing and task polling next to this
code; the V3 worker only needs the MinerU call and ``find_output_files``, so the
rest was dropped instead of copied. Nothing here touches object storage.
"""

import io
import json
import mimetypes
import urllib.parse
import time
import os
import zipfile
from pathlib import Path

try:
    from loguru import logger
except ImportError:  # keep the module importable in test environments
    import logging

    logger = logging.getLogger(__name__)


def _load_config():
    """Read the analyser YAML when present; a missing file is not an error."""
    path = os.environ.get("ANALYSER_CONFIG", "./config/analyser_config.yaml")
    if not os.path.exists(path):
        return {}
    import yaml

    with open(path, "r", encoding="utf-8") as file:
        return yaml.safe_load(file) or {}


config = _load_config()


def _mineru_url():
    """Resolve the endpoint at call time so importing never needs config."""
    url = os.environ.get("MINERU_ENDPOINT") or config.get("analyser_api_url")
    if not url:
        raise RuntimeError(
            "MinerU endpoint is not configured: set MINERU_ENDPOINT or "
            "analyser_api_url in ANALYSER_CONFIG"
        )
    return url


def process_pdf_task_api(local_file_path, output_target_path):
    """Parse a local file with MinerU (3.x sync / 4.x async tasks API).

    The API mode is selected by ``MINERU_API_MODE``:
    - ``auto`` (default): try sync ``/file_parse``, fall back to async ``/tasks``
      when the sync endpoint is unavailable.
    - ``sync``: synchronous ``/file_parse`` only.
    - ``async``: submit ``/tasks``, poll status, download ``/result``.

    Returns True on success; failures are logged and return False (keeps the
    historical bool contract used by the worker).
    """
    if not local_file_path or not os.path.exists(local_file_path):
        raise FileNotFoundError(f"本地文件未找到: {local_file_path}")
    os.makedirs(output_target_path, exist_ok=True)
    mode = (os.environ.get("MINERU_API_MODE") or "auto").strip().lower()
    timeout = _float_env("MINERU_REQUEST_TIMEOUT_SECONDS", 300)
    try:
        if mode == "async":
            return _process_async(local_file_path, output_target_path, timeout)
        try:
            return _process_sync(local_file_path, output_target_path, timeout)
        except _SyncEndpointUnavailable as error:
            if mode != "auto":
                logger.error(f"任务执行失败: {error}")
                return False
            logger.info(f"同步 /file_parse 不可用（{error}），回退到异步 /tasks 接口")
            return _process_async(local_file_path, output_target_path, timeout)
    except Exception as error:
        logger.error(f"任务执行失败: {error}")
        return False


class _SyncEndpointUnavailable(RuntimeError):
    pass


def _mineru_fields():
    """Form fields for both sync /file_parse and async /tasks endpoints."""
    fields = {
        "return_md": "true",
        "response_format_zip": "true",
        "return_original_file": "true",
        "return_images": "true",
        "return_content_list": "true",
        "return_middle_json": "true",
    }
    lang_list = (os.environ.get("MINERU_LANG_LIST") or "ch").strip()
    fields["lang_list"] = [item.strip() for item in lang_list.split(",") if item.strip()] or ["ch"]
    for env_name, field_name in (
        ("MINERU_BACKEND", "backend"),
        ("MINERU_PARSE_METHOD", "parse_method"),
        ("MINERU_SERVER_URL", "server_url"),
        ("MINERU_START_PAGE_ID", "start_page_id"),
        ("MINERU_END_PAGE_ID", "end_page_id"),
    ):
        value = (os.environ.get(env_name) or "").strip()
        if value != "":
            fields[field_name] = value
    for env_name, field_name in (
        ("MINERU_FORMULA_ENABLE", "formula_enable"),
        ("MINERU_TABLE_ENABLE", "table_enable"),
        ("MINERU_IMAGE_ANALYSIS", "image_analysis"),
    ):
        value = (os.environ.get(env_name) or "").strip().lower()
        if value in ("true", "false", "1", "0", "yes", "no"):
            fields[field_name] = "true" if value in ("true", "1", "yes") else "false"
    return fields


def _post_multipart(url, local_file_path, fields, timeout, stream=False):
    import requests

    filename = os.path.basename(local_file_path)
    mime_type = mimetypes.guess_type(local_file_path)[0] or "application/octet-stream"
    headers = {"Accept": "*/*", "Connection": "keep-alive"}
    with open(local_file_path, "rb") as handle:
        files = {"files": (filename, handle, mime_type)}
        return requests.post(
            url,
            headers=headers,
            files=files,
            data=fields,
            timeout=timeout,
            stream=stream,
        )


def _process_sync(local_file_path, output_target_path, timeout):
    url = _mineru_url()
    logger.info(f"开始上传文件: {local_file_path} 到 {url}")
    response = _post_multipart(url, local_file_path, _mineru_fields(), timeout)
    if response.status_code in (404, 405, 426):
        raise _SyncEndpointUnavailable(f"http_{response.status_code}")
    if response.status_code >= 400:
        raise RuntimeError(f"mineru upstream returned {response.status_code}: {response.text[:200]}")
    _write_result(response, output_target_path)
    return True


def _tasks_url():
    configured = (os.environ.get("MINERU_TASKS_ENDPOINT") or "").strip()
    if configured != "":
        return configured
    endpoint = _mineru_url()
    parsed = urllib.parse.urlsplit(endpoint)
    path = parsed.path.rstrip("/")
    if path.endswith("/file_parse"):
        path = path[: -len("/file_parse")] + "/tasks"
    elif path.endswith("/tasks"):
        pass
    else:
        path = path + "/tasks"
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def _process_async(local_file_path, output_target_path, timeout):
    tasks_url = _tasks_url()
    logger.info(f"提交 MinerU 异步任务: {local_file_path} -> {tasks_url}")
    response = _post_multipart(tasks_url, local_file_path, _mineru_fields(), timeout)
    if response.status_code >= 400:
        raise RuntimeError(
            f"mineru tasks upstream returned {response.status_code}: {response.text[:200]}"
        )
    try:
        submitted = response.json()
    except Exception as error:
        raise RuntimeError("mineru tasks response is not json") from error
    if not isinstance(submitted, dict):
        raise RuntimeError("mineru tasks response is not an object")
    task_id = submitted.get("task_id") or submitted.get("id")
    if not isinstance(task_id, str) or task_id == "":
        data = submitted.get("data")
        if isinstance(data, dict):
            task_id = data.get("task_id") or data.get("id")
    if not isinstance(task_id, str) or task_id == "":
        raise RuntimeError("mineru tasks response missing task_id")

    task_base = f"{tasks_url.rstrip('/')}/{urllib.parse.quote(task_id, safe='')}"
    # Prefer URLs derived from the configured endpoint: MinerU may report a
    # public http:// base even when the caller reaches the API over https.
    status_url = task_base
    result_url = f"{task_base}/result"
    poll_interval = _float_env("MINERU_POLL_INTERVAL_SECONDS", 2.0)
    poll_timeout = _float_env("MINERU_POLL_TIMEOUT_SECONDS", 300.0)
    deadline = time.monotonic() + poll_timeout
    import requests

    status = "pending"
    while True:
        status_response = requests.get(status_url, timeout=timeout)
        if status_response.status_code >= 400:
            raise RuntimeError(
                f"mineru task status returned {status_response.status_code}: {status_response.text[:200]}"
            )
        try:
            state = status_response.json()
        except Exception as error:
            raise RuntimeError("mineru task status is not json") from error
        status = str(
            (state.get("status") if isinstance(state, dict) else None)
            or (state.get("state") if isinstance(state, dict) else None)
            or ""
        ).lower()
        if status in ("completed", "succeeded", "success", "done"):
            break
        if status in ("failed", "error", "cancelled", "canceled"):
            detail = ""
            if isinstance(state, dict):
                detail = str(state.get("error") or state.get("message") or "")
            raise RuntimeError(f"mineru task failed: {detail or status}")
        if time.monotonic() >= deadline:
            raise RuntimeError(f"mineru task timed out in status {status or 'unknown'}")
        time.sleep(poll_interval)

    result_response = requests.get(result_url, timeout=timeout, stream=True)
    if result_response.status_code >= 400:
        raise RuntimeError(
            f"mineru task result returned {result_response.status_code}: {result_response.text[:200]}"
        )
    _write_result(result_response, output_target_path)
    return True


def _write_result(response, output_target_path):
    os.makedirs(output_target_path, exist_ok=True)
    content_type = (response.headers.get("content-type") or "").lower()
    content = response.content if hasattr(response, "content") else b""
    is_zip = content[:4] == b"PK\x03\x04" or ("zip" in content_type and "json" not in content_type)
    if is_zip:
        with zipfile.ZipFile(io.BytesIO(content), "r") as archive:
            archive.extractall(output_target_path)
        logger.info(f"文件解压成功，路径: {output_target_path}")
        return
    if "json" in content_type or content.lstrip()[:1] in (b"{", b"["):
        try:
            payload = response.json()
        except Exception as error:
            raise RuntimeError("mineru returned invalid json") from error
        content_list = _find_content_list(payload)
        if content_list is None:
            raise RuntimeError("mineru json result has no content_list")
        with open(os.path.join(output_target_path, "content_list.json"), "w", encoding="utf-8") as file:
            json.dump(content_list, file, ensure_ascii=False)
        return
    raise RuntimeError(f"unsupported mineru response content-type: {content_type or 'unknown'}")


def _find_content_list(value):
    if isinstance(value, list):
        if value and all(isinstance(item, dict) for item in value):
            if any("type" in item for item in value):
                return value
        return None
    if isinstance(value, dict):
        for key in ("content_list", "contentList", "content_list_result"):
            if key in value:
                found = _find_content_list(value[key])
                if found is not None:
                    return found
        for key in ("result", "data", "results", "output"):
            if key in value:
                found = _find_content_list(value[key])
                if found is not None:
                    return found
    return None


def _float_env(name, default):
    try:
        value = float(os.environ.get(name, ""))
        return value if value > 0 else default
    except (TypeError, ValueError):
        return default


# 智能查找目标文件路径
def find_output_files(output_target_path):
    root_dir = Path(output_target_path)

    # 初始化结果
    result = {
        "md_path": None,
        "json_path": None,
        "images_path": None,
        "origin_path": None,
    }

    # A. 查找 Markdown 文件 (.md)
    md_files = list(root_dir.rglob("*.md"))
    if md_files:
        result["md_path"] = str(md_files[0])

    # B. 查找 Content List JSON 文件
    json_files = list(root_dir.rglob("*content_list.json"))
    if not json_files:
        json_files = list(root_dir.rglob("*.json"))
    if json_files:
        result["json_path"] = str(json_files[0])

    # C. 查找 Images 文件夹
    image_dirs = [d for d in root_dir.rglob("images") if d.is_dir()]
    if image_dirs:
        images_path = str(image_dirs[0])
    else:
        images_path = f"{output_target_path}/images"
        os.makedirs(images_path, exist_ok=True)
    result["images_path"] = images_path

    # D. 查找 PDF 原始文件
    pdf_files = list(root_dir.rglob("*.pdf"))
    if pdf_files:
        result["origin_path"] = str(pdf_files[0])
    else:
        result["origin_path"] = None
        logger.warning("未找到 PDF 文件")

    logger.info(f"解析完成: {result}")
    return result
