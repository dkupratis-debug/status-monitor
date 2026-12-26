"""Invalid monitor input must not lose valid updates or unrelated observations."""

from collections.abc import Iterator

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from status_monitor.checker import probe_url, run_checks
from status_monitor.main import app
from status_monitor.models import Check, Incident, Monitor, User
from status_monitor.security import create_access_token, hash_password
from status_monitor.ssrf import URLRejected, validate_url

BAD_URLS = [
    "https://example.com/control\x1bvalue",
    "https://example.com/control\x7fvalue",
    "https://example.com/a\nb",
    "\thttps://example.com/health",
    "https://example.com/health\r",
]


def _public_address(host: str, port: int) -> list[str]:
    return ["8.8.8.8"]


def _no_request(request: httpx.Request) -> httpx.Response:
    raise AssertionError("invalid URL reached the HTTP transport")


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("DEMO_MODE", "false")
    monkeypatch.delenv("MONITOR_HOST_ALLOWLIST", raising=False)
    monkeypatch.setattr("status_monitor.ssrf.resolve_host", _public_address)
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.fixture
def admin_headers(engine: Engine) -> dict[str, str]:
    email = "input-review@example.com"
    with Session(engine) as session:
        session.add(User(email=email, hashed_password=hash_password("test-password")))
        session.commit()
    return {"Authorization": f"Bearer {create_access_token(email)}"}


@pytest.fixture
def monitor_id(engine: Engine) -> int:
    with Session(engine) as session:
        monitor = Monitor(name="Original", url="https://example.com/health")
        session.add(monitor)
        session.commit()
        return monitor.id


@pytest.mark.uses_database
@pytest.mark.parametrize("field", ["name", "url", "enabled", "interval_seconds"])
def test_null_update_rejects_entire_request(
    client: TestClient,
    admin_headers: dict[str, str],
    monitor_id: int,
    engine: Engine,
    field: str,
) -> None:
    payload: dict[str, object] = {"name": "Should not be saved", field: None}
    response = client.patch(
        f"/monitors/{monitor_id}", headers=admin_headers, json=payload
    )
    assert response.status_code == 422
    with Session(engine) as session:
        monitor = session.get(Monitor, monitor_id)
        assert monitor is not None
        assert monitor.name == "Original"
        assert monitor.url == "https://example.com/health"
        assert monitor.enabled is True
        assert monitor.interval_seconds == 300


@pytest.mark.uses_database
def test_omitted_fields_false_and_nullable_notes_keep_their_contract(
    client: TestClient,
    admin_headers: dict[str, str],
    monitor_id: int,
    engine: Engine,
) -> None:
    unchanged = client.patch(f"/monitors/{monitor_id}", headers=admin_headers, json={})
    assert unchanged.status_code == 200
    assert unchanged.json()["name"] == "Original"
    changed = client.patch(
        f"/monitors/{monitor_id}",
        headers=admin_headers,
        json={"enabled": False, "interval_seconds": 60},
    )
    assert changed.status_code == 200
    assert changed.json()["enabled"] is False
    assert changed.json()["interval_seconds"] == 60
    with Session(engine) as session:
        incident = Incident(monitor_id=monitor_id, notes="Clear this note")
        session.add(incident)
        session.commit()
        incident_id = incident.id
    cleared = client.patch(
        f"/incidents/{incident_id}", headers=admin_headers, json={"notes": None}
    )
    assert cleared.status_code == 200
    assert cleared.json()["notes"] is None


@pytest.mark.uses_database
@pytest.mark.parametrize("url", BAD_URLS)
@pytest.mark.parametrize("method", ["create", "update"])
def test_monitor_api_rejects_raw_url_controls_before_storage(
    client: TestClient,
    admin_headers: dict[str, str],
    monitor_id: int,
    engine: Engine,
    url: str,
    method: str,
) -> None:
    if method == "create":
        response = client.post(
            "/monitors", headers=admin_headers, json={"name": "Invalid", "url": url}
        )
    else:
        response = client.patch(
            f"/monitors/{monitor_id}", headers=admin_headers, json={"url": url}
        )
    assert response.status_code == 422
    with Session(engine) as session:
        monitors = list(session.scalars(select(Monitor)))
        assert len(monitors) == 1
        assert monitors[0].url == "https://example.com/health"


@pytest.mark.parametrize("url", BAD_URLS)
def test_probe_rejects_controls_before_resolution_or_transport(url: str) -> None:
    def no_dns(host: str, port: int) -> list[str]:
        raise AssertionError("invalid URL reached DNS")

    with pytest.raises(URLRejected, match="control characters"):
        validate_url(url, resolver=no_dns)
    result = probe_url(
        url, resolver=no_dns, transport=httpx.MockTransport(_no_request), allowlist=None
    )
    assert result.ok is False
    assert result.status_code is None
    assert result.error == "URL contains control characters"


def test_encoded_controls_are_preserved_as_path_data() -> None:
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.raw_path)
        return httpx.Response(200)

    result = probe_url(
        "https://example.com/a%1Bb?value=%7F",
        resolver=_public_address,
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )
    assert result.ok is True
    assert seen == [b"/a%1Bb?value=%7F"]


@pytest.mark.parametrize("location", ["/a\x1bb", "/a\x7fb", "\t/health", "/health\r"])
def test_httpx_rejects_redirect_controls_without_a_second_request(
    location: str,
) -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(302, headers={"location": location})

    result = probe_url(
        "https://example.com/start",
        resolver=_public_address,
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )
    assert len(seen) == 1
    assert result.ok is False
    # HTTPX validates the next URL even with automatic redirects disabled.
    # Its existing protocol rejection is a control, not a newly fixed failure.
    assert result.status_code is None
    assert result.error == "connection failed: RemoteProtocolError"


def test_http_client_url_rejection_is_sanitized(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def reject(*args: object, **kwargs: object) -> None:
        raise httpx.InvalidURL("private URL details must not enter the public error")

    monkeypatch.setattr(httpx.Client, "stream", reject)
    result = probe_url(
        "https://example.com/health",
        resolver=_public_address,
        transport=httpx.MockTransport(_no_request),
        allowlist=None,
    )
    assert result.ok is False
    assert result.status_code is None
    assert result.error == "invalid request URL"


@pytest.mark.uses_database
def test_legacy_invalid_url_does_not_rollback_other_monitor_results(
    engine: Engine,
) -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200)

    with Session(engine) as session:
        first = Monitor(name="Valid first", url="https://example.com/first")
        session.add(first)
        session.flush()
        bad = Monitor(name="Legacy invalid", url="https://example.com/a\x1bb")
        session.add(bad)
        session.flush()
        last = Monitor(name="Valid last", url="https://example.com/last")
        session.add(last)
        session.commit()
        ids = [first.id, bad.id, last.id]
        saved = run_checks(
            session,
            resolver=_public_address,
            transport=httpx.MockTransport(handler),
            allowlist=None,
        )
        assert [row.ok for row in saved] == [True, False, True]
    with Session(engine) as session:
        rows = list(session.scalars(select(Check).order_by(Check.monitor_id)))
        assert [row.monitor_id for row in rows] == ids
        assert [row.ok for row in rows] == [True, False, True]
        assert rows[1].error == "URL contains control characters"
    assert len(seen) == 2
