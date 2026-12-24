"""Minimal HTTP client for the V3 pipeline internal routes."""

import urllib.parse


def _requests():
    import requests

    return requests


class V3TaskClient:
    def __init__(self, base_url, token, worker_id, timeout=30):
        self.base_url = str(base_url).rstrip("/")
        self.token = token
        self.worker_id = worker_id
        self.timeout = timeout

    def claim(self, limit=1):
        """Return the first claimed task, or None when the queue is empty."""
        response = _requests().post(
            self._url("/internal/v3/pipeline/tasks/claim"),
            headers=self._headers(),
            json={"worker_id": self.worker_id, "limit": limit},
            timeout=self.timeout,
        )
        response.raise_for_status()
        body = response.json()
        items = body.get("items") if isinstance(body, dict) else None
        if not items:
            return None
        return items[0]

    def download_source(self, task):
        response = _requests().get(
            self._url(task["downloadUrl"]),
            headers=self._headers(),
            timeout=self.timeout,
        )
        response.raise_for_status()
        return response.content

    def upload_asset(self, version_id, name, content, mime_type="application/octet-stream"):
        """Stores a parser-produced asset (e.g. a figure image) for a version."""
        headers = self._headers()
        headers["x-asset-name"] = urllib.parse.quote(str(name), safe="")
        headers["x-asset-mime"] = mime_type or "application/octet-stream"
        headers["content-type"] = "application/octet-stream"
        response = _requests().post(
            self._url(f"/internal/v3/pipeline/versions/{int(version_id)}/assets"),
            headers=headers,
            data=content,
            timeout=max(self.timeout, 60),
        )
        response.raise_for_status()
        body = response.json()
        uri = body.get("uri") if isinstance(body, dict) else None
        return uri if isinstance(uri, str) and uri != "" else None

    def complete(self, task, ir):
        response = _requests().post(
            self._task_url(task, "complete"),
            headers=self._headers(),
            json={"worker_id": self.worker_id, "ir": ir},
            timeout=self.timeout,
        )
        response.raise_for_status()
        return True

    def fail(self, task, error):
        response = _requests().post(
            self._task_url(task, "fail"),
            headers=self._headers(),
            json={"worker_id": self.worker_id, "error": str(error)},
            timeout=self.timeout,
        )
        response.raise_for_status()
        return True

    def _headers(self):
        return {"x-internal-token": self.token}

    def _task_url(self, task, action):
        task_id = urllib.parse.quote(str(task["taskId"]), safe="")
        return self._url(f"/internal/v3/pipeline/tasks/{task_id}/{action}")

    def _url(self, path_or_url):
        if path_or_url.startswith(("http://", "https://")):
            return path_or_url
        return f"{self.base_url}{path_or_url}"
