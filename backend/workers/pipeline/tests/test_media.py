import io
import json
import zipfile

import pytest
from PIL import Image

from corekg_analyser import media
from corekg_analyser.asr import AsrUnavailable
from corekg_analyser.multimodal import MultimodalError


def _png_bytes():
    image = Image.new("RGB", (32, 32), "white")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_build_image_ir_uses_ocr_and_description(monkeypatch):
    monkeypatch.setenv("MULTIMODAL_BASE_URL", "http://vision.test/v1")
    seen = {}

    def fake_describe(image_bytes, mime_type=None, prompt="", model=None):
        seen["mime"] = mime_type
        seen["model"] = model
        return "图中文字：测试合同；红色方框", "qwen3-vl-plus"

    monkeypatch.setattr(media, "describe_document_image", fake_describe)
    ir = media.build_image_ir(7, _png_bytes(), file_name="invoice.png", mime_type="image/png")
    assert ir["document_version_id"] == 7
    assert ir["metadata"]["parser"] == "multimodal"
    assert ir["metadata"]["parser_version"] == "qwen3-vl-plus"
    assert ir["metadata"]["page_count"] == 1
    blocks = ir["blocks"]
    assert [block["id"] for block in blocks] == ["b1", "b2"]
    assert blocks[0]["type"] == "heading"
    assert blocks[0]["text"] == "invoice.png"
    assert blocks[1]["type"] == "figure"
    assert blocks[1]["figure"]["caption"] == "图中文字：测试合同；红色方框"
    assert blocks[1]["text"] == "图中文字：测试合同；红色方框"
    assert seen["mime"] == "image/png"


def test_build_image_ir_requires_multimodal(monkeypatch):
    monkeypatch.delenv("MULTIMODAL_BASE_URL", raising=False)
    monkeypatch.delenv("MULTIMODAL_ENDPOINT", raising=False)
    with pytest.raises(MultimodalError, match="multimodal_unavailable"):
        media.build_image_ir(1, _png_bytes(), file_name="a.png", mime_type="image/png")


def test_build_audio_ir_splits_transcript(monkeypatch):
    monkeypatch.setattr(
        media,
        "transcribe_audio",
        lambda data, file_name="audio", mime_type="": "第一段内容\n第二段内容",
    )
    monkeypatch.setenv("ASR_MODEL", "asr-test")
    ir = media.build_audio_ir(9, b"audio", file_name="meeting.wav", mime_type="audio/wav")
    assert ir["metadata"]["parser"] == "asr"
    assert ir["metadata"]["parser_version"] == "asr-test"
    assert [block["type"] for block in ir["blocks"]] == ["heading", "paragraph", "paragraph"]
    assert [block["text"] for block in ir["blocks"][1:]] == ["第一段内容", "第二段内容"]


def test_build_audio_ir_surfaces_asr_unavailable(monkeypatch):
    def fail(*_args, **_kwargs):
        raise AsrUnavailable("asr_unavailable")

    monkeypatch.setattr(media, "transcribe_audio", fail)
    with pytest.raises(AsrUnavailable, match="asr_unavailable"):
        media.build_audio_ir(9, b"audio", file_name="meeting.wav", mime_type="audio/wav")


def test_build_video_ir_describes_keyframes(monkeypatch):
    monkeypatch.setenv("MULTIMODAL_BASE_URL", "http://vision.test/v1")
    monkeypatch.setattr(
        media,
        "extract_keyframes",
        lambda data, file_name="video": [
            {"frame_number": 0, "timestamp_seconds": 0.0, "bytes": b"a"},
            {"frame_number": 25, "timestamp_seconds": 1.5, "bytes": b"b"},
        ],
    )
    monkeypatch.setattr(
        media,
        "describe_image_frame",
        lambda frame_bytes, time_label: (f"关键帧 {time_label}", "qwen3-vl-plus"),
    )
    ir = media.build_video_ir(11, b"video", file_name="demo.mp4", mime_type="video/mp4")
    assert ir["metadata"]["parser"] == "video"
    assert ir["metadata"]["page_count"] == 2
    assert ir["metadata"]["partial"] is False
    figures = [block for block in ir["blocks"] if block["type"] == "figure"]
    assert len(figures) == 2
    assert figures[0]["figure"]["caption"] == "关键帧 00:00"
    assert figures[0]["figure"]["storage_uri"] == "video/frame_000000.jpg"
    assert figures[1]["location"]["page"] == 2


def test_build_video_ir_marks_partial_when_some_frames_fail(monkeypatch):
    monkeypatch.setenv("MULTIMODAL_BASE_URL", "http://vision.test/v1")
    monkeypatch.setattr(
        media,
        "extract_keyframes",
        lambda data, file_name="video": [
            {"frame_number": 0, "timestamp_seconds": 0.0, "bytes": b"a"},
            {"frame_number": 25, "timestamp_seconds": 1.0, "bytes": b"b"},
        ],
    )
    calls = {"count": 0}

    def flaky(frame_bytes, time_label):
        calls["count"] += 1
        if calls["count"] == 2:
            raise MultimodalError("upstream down")
        return "ok", "qwen3-vl-plus"

    monkeypatch.setattr(media, "describe_image_frame", flaky)
    ir = media.build_video_ir(11, b"video", file_name="demo.mp4", mime_type="video/mp4")
    assert ir["metadata"]["partial"] is True
    fails = [block for block in ir["blocks"] if block["type"] == "figure"][1]
    assert "无法描述" in fails["figure"]["caption"]


def test_enrich_figures_backfills_caption_and_marks_partial_on_failure(tmp_path, monkeypatch):
    images = tmp_path / "images"
    images.mkdir()
    (images / "fig1.png").write_bytes(_png_bytes())
    ir = {
        "metadata": {"partial": False},
        "blocks": [
            {"type": "figure", "id": "b1", "order": 1, "figure": {"storage_uri": "images/fig1.png", "caption": "Figure 1"}},
        ],
    }
    monkeypatch.setenv("MULTIMODAL_BASE_URL", "http://vision.test/v1")

    def ok(image_bytes, caption="", mime_type=None):
        return f"{caption} 描述：流程示意", "qwen3-vl-plus"

    monkeypatch.setattr(media, "describe_figure", ok)
    media.enrich_figures(ir, images)
    assert ir["blocks"][0]["figure"]["caption"] == "Figure 1 描述：流程示意"
    assert ir["metadata"]["partial"] is False

    def fail(image_bytes, caption="", mime_type=None):
        raise MultimodalError("boom")

    monkeypatch.setattr(media, "describe_figure", fail)
    media.enrich_figures(ir, images)
    assert ir["metadata"]["partial"] is True
    assert ir["blocks"][0]["figure"]["caption"] == "Figure 1 描述：流程示意"


def test_write_result_accepts_zip_and_json_content_list(tmp_path):
    from corekg_analyser.analyser_process import _write_result

    class Response:
        def __init__(self, content, content_type):
            self.content = content
            self.headers = {"content-type": content_type}

        def json(self):
            return json.loads(self.content)

    content_list = [{"type": "text", "text": "hello", "page_idx": 0}]
    _write_result(
        Response(json.dumps({"result": {"content_list": content_list}}).encode(), "application/json"),
        str(tmp_path / "json"),
    )
    assert json.loads((tmp_path / "json" / "content_list.json").read_text(encoding="utf-8")) == content_list

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("demo/a_content_list.json", json.dumps(content_list))
    _write_result(Response(buffer.getvalue(), "application/zip"), str(tmp_path / "zip"))
    assert (tmp_path / "zip" / "demo" / "a_content_list.json").is_file()


def test_mineru_tasks_url_and_fields(monkeypatch):
    from corekg_analyser.analyser_process import _mineru_fields, _tasks_url

    monkeypatch.setenv("MINERU_ENDPOINT", "https://mineru.test:58081/file_parse")
    assert _tasks_url() == "https://mineru.test:58081/tasks"
    monkeypatch.setenv("MINERU_TASKS_ENDPOINT", "https://mineru.test:58081/custom/tasks")
    assert _tasks_url() == "https://mineru.test:58081/custom/tasks"
    monkeypatch.delenv("MINERU_TASKS_ENDPOINT")
    monkeypatch.setenv("MINERU_LANG_LIST", "ch,en")
    monkeypatch.setenv("MINERU_BACKEND", "pipeline")
    monkeypatch.setenv("MINERU_IMAGE_ANALYSIS", "false")
    fields = _mineru_fields()
    assert fields["lang_list"] == ["ch", "en"]
    assert fields["backend"] == "pipeline"
    assert fields["image_analysis"] == "false"
    assert fields["return_content_list"] == "true"
    assert fields["response_format_zip"] == "true"


def test_persist_figure_assets_uploads_and_rewrites_storage_uri(tmp_path):
    images = tmp_path / "images"
    images.mkdir()
    (images / "fig1.png").write_bytes(_png_bytes())
    ir = {
        "metadata": {"partial": False},
        "blocks": [
            {
                "id": "b2",
                "type": "figure",
                "figure": {"storage_uri": "images/fig1.png", "caption": "流程"},
            }
        ],
    }
    seen = {}

    def upload(name, content, mime):
        seen["name"] = name
        seen["mime"] = mime
        seen["size"] = len(content)
        return "file:///storage/org/1/space/2/documents/doc/v1/assets/fig1.png"

    media.persist_figure_assets(ir, images, upload)
    assert ir["blocks"][0]["figure"]["storage_uri"] == (
        "file:///storage/org/1/space/2/documents/doc/v1/assets/fig1.png"
    )
    assert seen["name"] == "figures/b2-fig1.png"
    assert seen["mime"] == "image/png"
    assert seen["size"] > 0


def test_build_video_ir_uploads_keyframes_when_uploader_present(monkeypatch):
    monkeypatch.setenv("MULTIMODAL_BASE_URL", "http://vision.test/v1")
    monkeypatch.setattr(
        media,
        "extract_keyframes",
        lambda data, file_name="video": [
            {"frame_number": 0, "timestamp_seconds": 0.0, "bytes": b"a"},
        ],
    )
    monkeypatch.setattr(
        media,
        "describe_image_frame",
        lambda frame_bytes, time_label: ("关键帧", "qwen3-vl-plus"),
    )
    uploaded = []

    def upload(name, content, mime):
        uploaded.append((name, content, mime))
        return "file:///storage/frame_000000.jpg"

    ir = media.build_video_ir(
        11,
        b"video",
        file_name="demo.mp4",
        mime_type="video/mp4",
        upload_asset=upload,
    )
    figure = [block for block in ir["blocks"] if block["type"] == "figure"][0]
    assert figure["figure"]["storage_uri"] == "file:///storage/frame_000000.jpg"
    assert uploaded == [("video/frame_000000.jpg", b"a", "image/jpeg")]
