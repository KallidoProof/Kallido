"""Scripted HTTP replies for a single test, in request order."""

import hashlib
import json
from collections import deque

import requests
from kallido import KallidoClient

ORIGIN = "https://service.invalid/"
ROOT = ORIGIN + "v1/"
KEY = "kd_example_key"
AT = "2026-10-11T12:23:34Z"
TRIAL = dict(limit=10, used=0, left=10)


def digest(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


def event(value):
    return digest(json.dumps(value, sort_keys=True, default=str))


FILE = dict(hash=digest("dispatch"), name="route.json", author="dispatcher")
ROW = dict(
    **FILE,
    record_id="route",
    anchored_at=AT,
    status="final",
    chain=dict(tx="0x" + "3" * 64, explorer_url=ROOT + "tx/sample", status="final"),
)


class Api:
    def __init__(self, patch):
        self.pending = deque()
        self.requests = []
        patch.setenv("KALLIDO_BASE_URL", ORIGIN)
        patch.delenv("KALLIDO_API_KEY", raising=False)
        patch.setattr(requests.Session, "send", self.send)
        patch.setattr(requests.Session, "merge_environment_settings", lambda *a, **kw: {})
        self.client = KallidoClient(api_key=KEY)

    def reply(self, route="records", data=ROW, *, status=201, method="POST"):
        self.pending.append((method, ROOT + route, status, data))
        return self

    def read(self, route, data, status=200):
        return self.reply(route, data, method="GET", status=status)

    def batch(self, size, created=None):
        rows = [dict(ROW, record_id=f"row-{i}") for i in range(size)]
        count = size if created is None else created
        return self.reply(
            "records/batch",
            dict(
                results=rows, total=size, created=count, existing=size - count, batch_id="delivery"
            ),
        )

    def send(self, request, **kwargs):
        self.requests.append(request)
        assert self.pending, f"Unexpected {request.method} {request.url}"
        method, url, status, data = self.pending.popleft()
        assert (request.method, request.url) == (method, url)
        assert "X-API-Key" not in request.headers
        public = method == "GET" or url == ROOT + "agents"
        assert request.headers.get("Authorization", "") == ("" if public else "Bearer " + KEY)
        response = requests.Response()
        response.request = request
        response.status_code = status
        response._content = data if isinstance(data, bytes) else json.dumps(data).encode()
        response.encoding = "utf-8"
        return response

    def body(self, index=-1):
        return json.loads(self.requests[index].body)
