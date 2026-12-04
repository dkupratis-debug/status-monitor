"""POST /internal/run-checks and the proxy client address."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from starlette.requests import Request

from status_monitor.checker import ProbeResult
from status_monitor.internal import tokens_match
from status_monitor.main import app
from status_monitor.models import Monitor
from status_monitor.rate_limit import client_address

TOKEN = "test-run-checks-token"


def test_token_comparison_uses_equal_length_digests() -> None:
    assert tokens_match(TOKEN, TOKEN) is True
    assert tokens_match(TOKEN, TOKEN + "x") is False
    assert tokens_match("x", TOKEN) is False
    assert tokens_match("", TOKEN) is False


def _request(host: str, forwarded: str | None) -> Request:
    headers = []
    if forwarded is not None:
        headers.append((b"x-forwarded-for", forwarded.encode()))
    return Request(
        {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/",
            "raw_path": b"/",
            "query_string": b"",
            "headers": headers,
            "client": (host, 1234),
            "server": ("test", 80),
        }
    )


def test_trust_proxy_uses_the_rightmost_forwarded_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = _request("10.0.0.1", "203.0.113.5, 10.0.0.8")
    monkeypatch.delenv("TRUST_PROXY", raising=False)
    assert client_address(request) == "10.0.0.1"
    monkeypatch.setenv("TRUST_PROXY", "true")
    assert client_address(request) == "10.0.0.8"
    monkeypatch.setenv("TRUST_PROXY", "true")
    assert client_address(_request("10.0.0.1", None)) == "10.0.0.1"


@pytest.fixture
def client(_isolate_monitor_tests: None) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


def _post(client: TestClient, token: str | None) -> object:
    headers = {} if token is None else {"X-Run-Checks-Token": token}
    return client.post("/internal/run-checks", headers=headers)


@pytest.mark.uses_database
def test_run_checks_requires_a_configured_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("RUN_CHECKS_TOKEN", raising=False)

    def explode(*_args: object, **_kwargs: object) -> list[object]:
        raise AssertionError("checks ran without a token")

    monkeypatch.setattr("status_monitor.internal.run_checks", explode)
    missing = _post(client, None)
    wrong = _post(client, TOKEN)
    assert missing.status_code == 503
    assert wrong.status_code == 503
    assert missing.json()["detail"] == "RUN_CHECKS_TOKEN is not configured"


@pytest.mark.uses_database
def test_run_checks_rejects_a_missing_or_wrong_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RUN_CHECKS_TOKEN", TOKEN)

    def explode(*_args: object, **_kwargs: object) -> list[object]:
        raise AssertionError("checks ran with a bad token")

    monkeypatch.setattr("status_monitor.internal.run_checks", explode)
    missing = _post(client, None)
    wrong = _post(client, "not-the-token")
    assert missing.status_code == 401
    assert wrong.status_code == 401
    assert missing.json() == wrong.json()
    assert missing.json()["detail"] == "Unauthorized"


@pytest.mark.uses_database
def test_run_checks_returns_counts_only(
    client: TestClient, engine: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    monkeypatch.setenv("RUN_CHECKS_TOKEN", TOKEN)

    def fake_probe(url: str, **_kwargs: object) -> ProbeResult:
        ok = url.endswith("/ok")
        return ProbeResult(
            ok=ok,
            status_code=200 if ok else 500,
            latency_ms=4,
            error=None if ok else "secret failure detail",
        )

    monkeypatch.setattr("status_monitor.checker.probe_url", fake_probe)
    with Session(engine) as session:
        session.add(Monitor(name="Up", url="https://example.com/ok", enabled=True))
        session.add(Monitor(name="Down", url="https://example.com/down", enabled=True))
        session.add(Monitor(name="Off", url="https://example.com/off", enabled=False))
        session.commit()
    response = _post(client, TOKEN)
    assert response.status_code == 200, response.text
    assert response.json() == {"checked": 2, "ok": 1, "failed": 1}
