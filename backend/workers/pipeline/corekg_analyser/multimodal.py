"""OpenAI-compatible multimodal (vision) client used by the pipeline worker.

Configuration is read from the process environment at call time:
- MULTIMODAL_BASE_URL / MULTIMODAL_ENDPOINT: gateway base URL (e.g. https://llm.example/v1)
- MULTIMODAL_API_KEY (falls back to MODEL_API_KEY)
- MULTIMODAL_MODEL: vision model, default ``qwen3-vl-plus``
- MULTIMODAL_OCR_MODEL: optional OCR-only model used before describing images
- MULTIMODAL_TIMEOUT_SECONDS: per-call timeout, default 60
- MULTIMODAL_MAX_TOKENS: output limit, default 768
"""

import base64
import io
import mimetypes
import os
import re

try:
    from loguru import logger
except ImportError:  # keep importable in test environments
    import logging

    logger = logging.getLogger(__name__)

DEFAULT_MODEL = "qwen3-vl-plus"
DEFAULT_TIMEOUT_SECONDS = 60
DEFAULT_MAX_TOKENS = 768

IMAGE_PROMPT = (
    "请识别图片中的全部文字（保持原有换行和顺序），并用中文客观描述图片内容、"
    "结构、图表或关键视觉信息。只输出结果文本，不要添加额外说明。"
)
FIGURE_PROMPT = (
    "这是一张文档中的图片或图表。请识别其中的文字并用中文简要描述其表达的内容、"
    "数据或结构，用于知识检索。只输出描述文本。"
)


class MultimodalError(RuntimeError):
    """Raised when the multimodal model call fails or returns empty text."""


def multimodal_base_url():
    return (
        os.environ.get("MULTIMODAL_BASE_URL")
        or os.environ.get("MULTIMODAL_ENDPOINT")
        or ""
    ).strip()


def multimodal_model():
    return (os.environ.get("MULTIMODAL_MODEL") or DEFAULT_MODEL).strip()


def multimodal_ocr_model():
    return (os.environ.get("MULTIMODAL_OCR_MODEL") or "").strip()


def multimodal_api_key():
    return (
        os.environ.get("MULTIMODAL_API_KEY")
        or os.environ.get("MODEL_API_KEY")
        or ""
    ).strip()


def multimodal_available():
    return multimodal_base_url() != ""


def chat_completions_url(base_url):
    base = str(base_url or "").strip().rstrip("/")
    if not base:
        raise MultimodalError("multimodal_base_url_missing")
    if base.endswith("/chat/completions"):
        return base
    if re.search(r"/v\d+$", base):
        return f"{base}/chat/completions"
    return f"{base}/v1/chat/completions"


def mime_type_of(file_name, fallback="application/octet-stream"):
    guessed = mimetypes.guess_type(str(file_name or ""))[0]
    return guessed or fallback


def describe_image(image_bytes, mime_type=None, prompt=IMAGE_PROMPT, model=None):
    """Returns a text description/OCR result for an image encoded as bytes."""
    if not image_bytes:
        raise MultimodalError("image_bytes_empty")
    base_url = multimodal_base_url()
    if base_url == "":
        raise MultimodalError("multimodal_unavailable")
    api_key = multimodal_api_key()
    timeout = _float_env("MULTIMODAL_TIMEOUT_SECONDS", DEFAULT_TIMEOUT_SECONDS)
    max_tokens = _int_env("MULTIMODAL_MAX_TOKENS", DEFAULT_MAX_TOKENS)
    used_model = (model or multimodal_model()).strip() or DEFAULT_MODEL
    encoded = base64.b64encode(image_bytes).decode("ascii")
    resolved_mime = mime_type or "image/png"
    body = {
        "model": used_model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{resolved_mime};base64,{encoded}"},
                    },
                ],
            }
        ],
        "temperature": 0,
        "max_tokens": max_tokens,
    }
    headers = {"content-type": "application/json"}
    if api_key != "":
        headers["authorization"] = f"Bearer {api_key}"
    import requests

    try:
        response = requests.post(
            chat_completions_url(base_url),
            headers=headers,
            json=body,
            timeout=timeout,
        )
    except Exception as error:
        raise MultimodalError(f"multimodal_request_failed:{error}") from error
    if response.status_code >= 400:
        raise MultimodalError(
            f"multimodal_upstream_{response.status_code}:{response.text[:200]}"
        )
    try:
        payload = response.json()
    except Exception as error:
        raise MultimodalError("multimodal_invalid_json") from error
    choices = payload.get("choices") if isinstance(payload, dict) else None
    if not isinstance(choices, list) or not choices:
        raise MultimodalError("multimodal_no_choices")
    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    text = _content_text(content).strip()
    if text == "":
        raise MultimodalError("multimodal_empty_description")
    return text, used_model


def describe_document_image(image_bytes, mime_type=None):
    """Runs optional OCR model + description model for a standalone image."""
    ocr_model = multimodal_ocr_model()
    if ocr_model != "":
        ocr_text, _ = describe_image(
            image_bytes,
            mime_type=mime_type,
            prompt=(
                "请逐字识别图片中的全部文字，保持原有顺序和换行；只输出识别出的文字，"
                "不要描述图片布局。"
            ),
            model=ocr_model,
        )
        description, model = describe_image(
            image_bytes,
            mime_type=mime_type,
            prompt=IMAGE_PROMPT,
        )
        combined = description
        if ocr_text.strip() and ocr_text.strip() not in description:
            combined = f"OCR 文字：{ocr_text.strip()}\n\n内容描述：{description}"
        return combined, model
    return describe_image(image_bytes, mime_type=mime_type, prompt=IMAGE_PROMPT)


def describe_figure(image_bytes, caption="", mime_type=None):
    """Describes a figure block, keeping the original caption when present."""
    description, model = describe_image(
        image_bytes,
        mime_type=mime_type,
        prompt=FIGURE_PROMPT,
    )
    if caption.strip():
        return f"{caption.strip()}\n{description}", model
    return description, model


def _content_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts = []
        for item in value:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts)
    return ""


def _float_env(name, default):
    try:
        value = float(os.environ.get(name, ""))
        return value if value > 0 else default
    except (TypeError, ValueError):
        return default


def _int_env(name, default):
    try:
        value = int(os.environ.get(name, ""))
        return value if value > 0 else default
    except (TypeError, ValueError):
        return default
