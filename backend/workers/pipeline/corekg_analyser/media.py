"""IR builders for image/video/audio documents and figure enrichment."""

import mimetypes
import os
import re
import tempfile
from pathlib import Path

try:
    from loguru import logger
except ImportError:  # keep importable in test environments
    import logging

    logger = logging.getLogger(__name__)

from .asr import AsrUnavailable, transcribe_audio
from .ir import IR_VERSION
from .multimodal import (
    MultimodalError,
    describe_document_image,
    describe_figure,
    multimodal_available,
    multimodal_model,
)

DEFAULT_VIDEO_FRAME_INTERVAL = 1.0
DEFAULT_VIDEO_PHASH_THRESHOLD = 5
DEFAULT_VIDEO_MAX_KEYFRAMES = 12


def build_image_ir(
    version_id,
    data,
    file_name="",
    mime_type=None,
    title=None,
    upload_asset=None,
):
    """Standalone image -> heading + figure block with OCR/description text."""
    if not multimodal_available():
        raise MultimodalError("multimodal_unavailable")
    text, model = describe_document_image(data, mime_type=mime_type)
    document_title = (title or file_name or "image").strip() or "image"
    storage_uri = file_name or "source/image"
    if upload_asset is not None:
        uploaded = _upload_asset(
            upload_asset,
            f"image/{Path(file_name or 'image').name}",
            data,
            mime_type or "image/png",
        )
        if uploaded:
            storage_uri = uploaded
    blocks = [
        {
            "type": "heading",
            "text": document_title,
            "level": 1,
            "location": _location(1),
        },
        {
            "type": "figure",
            "text": text,
            "location": _location(1),
            "figure": {"storage_uri": storage_uri, "caption": text},
        },
    ]
    return _build_ir(
        version_id,
        blocks,
        title=document_title,
        parser="multimodal",
        parser_version=model,
        page_count=1,
    )


def build_audio_ir(version_id, data, file_name="", mime_type=None, title=None):
    """Audio -> ASR transcript paragraphs. Fails clearly when ASR is unconfigured."""
    try:
        transcript = transcribe_audio(data, file_name=file_name or "audio", mime_type=mime_type or "application/octet-stream")
    except AsrUnavailable:
        raise
    except Exception as error:
        raise RuntimeError(str(error)) from error
    if not transcript.strip():
        raise ValueError("asr_empty_transcript")
    document_title = (title or file_name or "audio").strip() or "audio"
    lines = [line.strip() for line in transcript.splitlines() if line.strip()]
    if not lines:
        lines = [transcript.strip()]
    blocks = [
        {
            "type": "heading",
            "text": document_title,
            "level": 1,
            "location": _location(1),
        }
    ]
    for index, line in enumerate(lines, start=1):
        blocks.append(
            {
                "type": "paragraph",
                "text": line,
                "location": _location(index),
            }
        )
    model = (os.environ.get("ASR_MODEL") or "asr").strip()
    return _build_ir(
        version_id,
        blocks,
        title=document_title,
        parser="asr",
        parser_version=model,
        page_count=len(lines),
    )


def build_video_ir(
    version_id,
    data,
    file_name="",
    mime_type=None,
    title=None,
    upload_asset=None,
):
    """Video -> phash keyframes + multimodal descriptions per keyframe."""
    if not multimodal_available():
        raise MultimodalError("multimodal_unavailable")
    frames = extract_keyframes(data, file_name or "video")
    if not frames:
        raise ValueError("video_no_keyframes")
    document_title = (title or file_name or "video").strip() or "video"
    blocks = [
        {
            "type": "heading",
            "text": document_title,
            "level": 1,
            "location": _location(1),
        }
    ]
    partial = False
    described = 0
    used_model = multimodal_model()
    for ordinal, frame in enumerate(frames, start=1):
        time_label = format_timestamp(frame["timestamp_seconds"])
        try:
            description, used_model = describe_image_frame(frame["bytes"], time_label)
            described += 1
        except MultimodalError as error:
            partial = True
            logger.warning(
                "video keyframe description failed at %s: %s", time_label, error
            )
            description = f"[无法描述的关键帧 {time_label}]"
        blocks.append(
            {
                "type": "heading",
                "text": f"[{time_label}]",
                "level": 2,
                "location": _location(ordinal),
            }
        )
        storage_uri = f"video/frame_{frame['frame_number']:06d}.jpg"
        if upload_asset is not None:
            uploaded = _upload_asset(
                upload_asset,
                storage_uri,
                frame["bytes"],
                "image/jpeg",
            )
            if uploaded:
                storage_uri = uploaded
        blocks.append(
            {
                "type": "figure",
                "text": description,
                "location": _location(ordinal),
                "figure": {
                    "storage_uri": storage_uri,
                    "caption": description,
                },
            }
        )
    if described == 0:
        raise MultimodalError("video_frame_description_failed")
    return _build_ir(
        version_id,
        blocks,
        title=document_title,
        parser="video",
        parser_version=used_model,
        page_count=len(frames),
        partial=partial,
    )


def describe_image_frame(frame_bytes, time_label):
    from .multimodal import describe_image

    prompt = (
        f"这是视频关键帧（时间 {time_label}）。请用中文客观描述画面内容、可见文字和"
        "关键对象，用于检索定位。只输出描述文本。"
    )
    return describe_image(frame_bytes, mime_type="image/jpeg", prompt=prompt)


def extract_keyframes(data, file_name="video.mp4"):
    """Extracts keyframes with perceptual hash deltas; requires opencv + imagehash."""
    try:
        import cv2
        import imagehash
        from PIL import Image
        import numpy as np
    except Exception as error:
        raise RuntimeError("video_dependencies_unavailable") from error

    interval_seconds = _float_env(
        "VIDEO_FRAME_INTERVAL_SECONDS", DEFAULT_VIDEO_FRAME_INTERVAL
    )
    threshold = _int_env("VIDEO_PHASH_THRESHOLD", DEFAULT_VIDEO_PHASH_THRESHOLD)
    max_keyframes = _int_env("VIDEO_MAX_KEYFRAMES", DEFAULT_VIDEO_MAX_KEYFRAMES)

    suffix = Path(file_name).suffix or ".mp4"
    workdir = tempfile.mkdtemp(prefix="corekg-video-")
    video_path = os.path.join(workdir, f"source{suffix}")
    try:
        with open(video_path, "wb") as file:
            file.write(data)
        capture = cv2.VideoCapture(video_path)
        if not capture.isOpened():
            raise ValueError("video_open_failed")
        try:
            fps = float(capture.get(cv2.CAP_PROP_FPS) or 0)
            if fps <= 0:
                raise ValueError("video_fps_unavailable")
            sample_every = max(1, int(round(fps * interval_seconds)))
            prev_hash = None
            frame_number = 0
            frames = []
            while len(frames) < max_keyframes:
                ok, frame = capture.read()
                if not ok:
                    break
                if frame_number % sample_every != 0:
                    frame_number += 1
                    continue
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                pil_image = Image.fromarray(rgb)
                current_hash = imagehash.phash(pil_image)
                diff = 0 if prev_hash is None else current_hash - prev_hash
                if prev_hash is None or diff > threshold:
                    buffer = _jpeg_bytes(pil_image, cv2)
                    frames.append(
                        {
                            "frame_number": frame_number,
                            "timestamp_seconds": frame_number / fps,
                            "bytes": buffer,
                        }
                    )
                    prev_hash = current_hash
                frame_number += 1
            return frames
        finally:
            capture.release()
    finally:
        try:
            os.remove(video_path)
        except OSError:
            pass


def enrich_figures(ir, images_dir):
    """Best-effort description backfill for MinerU figure blocks.

    Model failures keep the original caption and mark IR metadata.partial,
    never failing the whole document.
    """
    if not multimodal_available():
        return ir
    images_root = Path(str(images_dir or ""))
    if not images_root.exists():
        return ir
    failed = False
    for block in ir.get("blocks", []):
        if not isinstance(block, dict) or block.get("type") not in ("figure", "chart"):
            continue
        figure = block.get("figure") if isinstance(block.get("figure"), dict) else None
        if figure is None:
            # chart blocks have no figure field in the IR contract; use text only.
            continue
        caption = str(figure.get("caption") or "").strip()
        uri = str(figure.get("storage_uri") or "").strip()
        image_path = _find_image(images_root, uri)
        if image_path is None:
            continue
        try:
            image_bytes = image_path.read_bytes()
            description, _ = describe_figure(
                image_bytes,
                caption=caption,
                mime_type="image/" + (image_path.suffix.lstrip(".") or "jpeg"),
            )
            figure["caption"] = description
            block["text"] = description
        except Exception as error:
            failed = True
            logger.warning("figure description failed for %s: %s", uri, error)
    if failed:
        metadata = ir.get("metadata")
        if isinstance(metadata, dict):
            metadata["partial"] = True
    return ir


def persist_figure_assets(ir, images_dir, upload_asset):
    """Uploads referenced figure images to object storage and rewrites URIs.

    Best effort: a failed asset upload keeps the original relative URI so the
    document still indexes and remains searchable by its description text.
    """
    if upload_asset is None:
        return ir
    images_root = Path(str(images_dir or ""))
    for block in ir.get("blocks", []):
        if not isinstance(block, dict) or block.get("type") != "figure":
            continue
        figure = block.get("figure")
        if not isinstance(figure, dict):
            continue
        uri = str(figure.get("storage_uri") or "").strip()
        if uri == "" or "://" in uri:
            continue
        image_path = _find_image(images_root, uri) if images_root.exists() else None
        if image_path is None:
            continue
        mime_type = mimetypes.guess_type(str(image_path))[0] or "image/jpeg"
        uploaded = _upload_asset(
            upload_asset,
            f"figures/{block.get('id', 'b')}-{image_path.name}",
            image_path.read_bytes(),
            mime_type,
        )
        if uploaded:
            figure["storage_uri"] = uploaded
    return ir


def _upload_asset(upload_asset, name, content, mime_type):
    try:
        return upload_asset(name, content, mime_type)
    except Exception as error:
        logger.warning("asset upload failed for %s: %s", name, error)
        return None


def _find_image(images_root, storage_uri):
    if storage_uri == "":
        return None
    candidates = [images_root / storage_uri, images_root / Path(storage_uri).name]
    try:
        candidates.append(Path(storage_uri))
    except Exception:
        pass
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    # MinerU may rename images into a sub directory; fall back to basename search.
    basename = Path(storage_uri).name
    if basename == "":
        return None
    for candidate in images_root.rglob(basename):
        if candidate.is_file():
            return candidate
    return None


def _jpeg_bytes(pil_image, cv2):
    import numpy as np

    rgb = np.array(pil_image)
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    ok, encoded = cv2.imencode(".jpg", bgr)
    if not ok:
        # Fall back to PIL when opencv encoding fails.
        import io

        buffer = io.BytesIO()
        pil_image.save(buffer, format="JPEG")
        return buffer.getvalue()
    return encoded.tobytes()


def format_timestamp(seconds):
    total = max(0, int(round(float(seconds or 0))))
    minutes, sec = divmod(total, 60)
    hours, minutes = divmod(minutes, 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{sec:02d}"
    return f"{minutes:02d}:{sec:02d}"


def _location(page):
    return {"page": max(1, int(page)), "bbox": [0, 0, 0, 0]}


def _build_ir(
    version_id,
    blocks,
    title,
    parser,
    parser_version,
    page_count,
    partial=False,
):
    if not blocks:
        raise ValueError("document has no blocks")
    for index, block in enumerate(blocks, start=1):
        block["id"] = f"b{index}"
        block["order"] = index
    return {
        "ir_version": IR_VERSION,
        "document_version_id": int(version_id),
        "metadata": {
            "title": str(title or ""),
            "language": "",
            "page_count": max(0, int(page_count or 0)),
            "parser": str(parser or "multimodal"),
            "parser_version": str(parser_version or "1.0"),
            "partial": bool(partial),
        },
        "blocks": blocks,
    }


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
