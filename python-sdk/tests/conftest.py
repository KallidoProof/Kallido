import pytest

from tests.http_mock import Api


@pytest.fixture
def api(monkeypatch):
    service = Api(monkeypatch)
    yield service
    assert not service.pending, "Expected more HTTP calls"
