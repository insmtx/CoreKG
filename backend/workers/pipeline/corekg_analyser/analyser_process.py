"""MinerU HTTP client and output discovery, copied from V2.

V2 also shipped S3 helpers, markdown prefixing and task polling next to this
code; the V3 worker only needs the MinerU call and ``find_output_files``, so the
rest was dropped instead of copied. Nothing here touches object storage.
"""

import io
import mimetypes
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
    # 1. 创建输出目录
    os.makedirs(output_target_path, exist_ok=True)

    # 2. 构建请求参数
    if not local_file_path or not os.path.exists(local_file_path):
        raise FileNotFoundError(f"本地文件未找到: {local_file_path}")

    url = _mineru_url()

    # 从本地路径中提取真实的文件名和后缀
    filename = os.path.basename(local_file_path)
    # 自动猜测文件的 MIME Type，如果猜不到则默认为 'application/octet-stream'（二进制流）
    mime_type = mimetypes.guess_type(local_file_path)[0] or "application/octet-stream"

    import requests

    # 准备 multipart/form-data 的字段
    files = {
        # 使用动态获取的文件名和 MIME Type
        "files": (filename, open(local_file_path, "rb"), mime_type),
        "return_md": (None, "true"),
        "response_format_zip": (None, "true"),
        "return_original_file": (None, "true"),
        "return_images": (None, "true"),
        "return_content_list": (None, "true"),
        "return_middle_json": (None, "true"),
    }

    # 3. 发送请求
    headers = {
        "Accept": "*/*",
        "Connection": "keep-alive",
    }

    try:
        logger.info(f"开始上传文件: {local_file_path} 到 {url}")
        response = requests.post(url, headers=headers, files=files, stream=True)
        response.raise_for_status()

        # 4. 处理返回的 ZIP 流
        # 将响应内容读取为字节流
        zip_bytes = io.BytesIO(response.content)

        # 5. 解压 ZIP 文件
        with zipfile.ZipFile(zip_bytes, "r") as zip_ref:
            # 解压所有文件到 output_target_path
            zip_ref.extractall(output_target_path)
            logger.info(f"文件解压成功，路径: {output_target_path}")

        return True

    except Exception as e:
        logger.error(f"任务执行失败: {str(e)}")
        return False
    finally:
        # 关闭文件句柄
        files["files"][1].close()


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
