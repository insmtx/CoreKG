import pytest

requests = pytest.importorskip("requests")

from corekg_analyser.v3_client import V3TaskClient


class FakeResponse:
    def __init__(self, payload=None, content=b"", status=200):
        self.payload = payload
        self.content = content
        self.status_code = status

    def json(self):
        return self.payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")


def make_client():
    return V3TaskClient("http://corekg:8080/", "secret", "worker-1", timeout=5)


def test_claim_returns_none_for_empty_items(monkeypatch):
    calls = []

    def fake_post(url, **kwargs):
        calls.append((url, kwargs))
        return FakeResponse({"items": []})

    monkeypatch.setattr(requests, "post", fake_post)

    assert make_client().claim(limit=3) is None
    assert calls[0][0] == "http://corekg:8080/internal/v3/pipeline/tasks/claim"
    assert calls[0][1]["headers"] == {"x-internal-token": "secret"}
    assert calls[0][1]["json"] == {"worker_id": "worker-1", "limit": 3}
    assert calls[0][1]["timeout"] == 5


def test_claim_parses_the_first_item(monkeypatch):
    task = {"taskId": "task-1", "versionId": 9}

    monkeypatch.setattr(requests, "post", lambda url, **kwargs: FakeResponse({"items": [task]}))

    assert make_client().claim() == task


def test_download_source_uses_download_url_and_token(monkeypatch):
    calls = []

    def fake_get(url, **kwargs):
        calls.append((url, kwargs))
        return FakeResponse(content=b"%PDF-1.7")

    monkeypatch.setattr(requests, "get", fake_get)

    data = make_client().download_source(
        {"downloadUrl": "http://corekg:8080/internal/v3/pipeline/tasks/t1/source?worker_id=w"}
    )

    assert data == b"%PDF-1.7"
    assert calls[0][0].endswith("/source?worker_id=w")
    assert calls[0][1]["headers"] == {"x-internal-token": "secret"}


def test_complete_posts_worker_id_and_ir(monkeypatch):
    calls = []
    ir = {"ir_version": "1.0", "blocks": [{"id": "b1"}]}

    def fake_post(url, **kwargs):
        calls.append((url, kwargs))
        return FakeResponse({"ok": True})

    monkeypatch.setattr(requests, "post", fake_post)

    assert make_client().complete({"taskId": "task 1"}, ir) is True
    assert calls[0][0].endswith("/internal/v3/pipeline/tasks/task%201/complete")
    assert calls[0][1]["headers"] == {"x-internal-token": "secret"}
    assert calls[0][1]["json"] == {"worker_id": "worker-1", "ir": ir}


def test_fail_posts_the_error(monkeypatch):
    calls = []

    def fake_post(url, **kwargs):
        calls.append((url, kwargs))
        return FakeResponse({"ok": True})

    monkeypatch.setattr(requests, "post", fake_post)

    assert make_client().fail({"taskId": "task-1"}, "boom") is True
    assert calls[0][0].endswith("/internal/v3/pipeline/tasks/task-1/fail")
    assert calls[0][1]["json"] == {"worker_id": "worker-1", "error": "boom"}


def test_non_2xx_raises_http_error(monkeypatch):
    monkeypatch.setattr(
        requests, "post", lambda url, **kwargs: FakeResponse({"error": "no"}, status=401)
    )

    with pytest.raises(requests.HTTPError):
        make_client().claim()


def test_upload_asset_posts_raw_body_with_headers(monkeypatch):
    calls = []

    def fake_post(url, **kwargs):
        calls.append((url, kwargs))
        return FakeResponse({"uri": "file:///storage/asset.jpg"})

    monkeypatch.setattr(requests, "post", fake_post)
    uri = make_client().upload_asset(12, "figures/b2-fig 1.jpg", b"jpeg-bytes", "image/jpeg")
    assert uri == "file:///storage/asset.jpg"
    assert calls[0][0].endswith("/internal/v3/pipeline/versions/12/assets")
    assert calls[0][1]["headers"]["x-internal-token"] == "secret"
    assert calls[0][1]["headers"]["x-asset-name"] == "figures%2Fb2-fig%201.jpg"
    assert calls[0][1]["headers"]["x-asset-mime"] == "image/jpeg"
    assert calls[0][1]["headers"]["content-type"] == "application/octet-stream"
    assert calls[0][1]["data"] == b"jpeg-bytes"
