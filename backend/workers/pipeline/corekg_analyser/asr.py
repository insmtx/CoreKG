"""OpenAI-compatible ASR client for audio documents.

The ASR service is optional and configured entirely through environment:
- ASR_ENDPOINT / ASR_BASE_URL: base URL or full /audio/transcriptions URL
- ASR_API_KEY: optional bearer key (never falls back to another service key)
- ASR_MODEL: model name, default ``whisper-1``
- ASR_TIMEOUT_SECONDS: per-call timeout, default 120
"""

import os
import re

DEFAULT_ASR_MODEL = "whisper-1"
DEFAULT_ASR_TIMEOUT_SECONDS = 120


class AsrUnavailable(RuntimeError):
    """ASR endpoint is not configured."""


class AsrError(RuntimeError):
    """ASR request failed."""


def asr_base_url():
    return (os.environ.get("ASR_ENDPOINT") or os.environ.get("ASR_BASE_URL") or "").strip()


def asr_available():
    return asr_base_url() != ""


def asr_model():
    return (os.environ.get("ASR_MODEL") or DEFAULT_ASR_MODEL).strip()


def transcription_url(base_url):
    base = str(base_url or "").strip().rstrip("/")
    if base == "":
        raise AsrUnavailable("asr_unavailable")
    if base.endswith("/audio/transcriptions"):
        return base
    if re.search(r"/v\d+$", base):
        return f"{base}/audio/transcriptions"
    return f"{base}/v1/audio/transcriptions"


def transcribe_audio(data, file_name="audio", mime_type="application/octet-stream"):
    """Returns the transcript text, or raises AsrUnavailable/AsrError."""
    base_url = asr_base_url()
    if base_url == "":
        raise AsrUnavailable("asr_unavailable")
    if not data:
        raise AsrError("audio_bytes_empty")
    timeout = _float_env("ASR_TIMEOUT_SECONDS", DEFAULT_ASR_TIMEOUT_SECONDS)
    headers = {}
    api_key = (os.environ.get("ASR_API_KEY") or "").strip()
    if api_key != "":
        headers["authorization"] = f"Bearer {api_key}"
    import requests

    try:
        response = requests.post(
            transcription_url(base_url),
            headers=headers,
            files={"file": (file_name or "audio", data, mime_type or "application/octet-stream")},
            data={"model": asr_model(), "response_format": "json"},
            timeout=timeout,
        )
    except Exception as error:
        raise AsrError(f"asr_request_failed:{error}") from error
    if response.status_code >= 400:
        raise AsrError(f"asr_upstream_{response.status_code}:{response.text[:200]}")
    content_type = (response.headers.get("content-type") or "").lower()
    if "json" in content_type:
        try:
            payload = response.json()
        except Exception as error:
            raise AsrError("asr_invalid_json") from error
        text = payload.get("text") if isinstance(payload, dict) else None
        if not isinstance(text, str):
            raise AsrError("asr_missing_text")
        return text.strip()
    text = response.text
    if not text.strip():
        raise AsrError("asr_empty_transcript")
    return text.strip()


def _float_env(name, default):
    try:
        value = float(os.environ.get(name, ""))
        return value if value > 0 else default
    except (TypeError, ValueError):
        return default
