"""Incident open and resolve behavior, and the public incident API."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from status_monitor.checker import run_checks
from status_monitor.incidents import record_check_outcome
from status_monitor.main import app
from status_monitor.models import Check, Incident, Monitor

NOW = datetime(2026, 12, 4, 16, 0, tzinfo=UTC)


@pytest.fixture
def client(_isolate_monitor_tests: None) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


def _monitor(session: Session, name: str = "API") -> Monitor:
    monitor = Monitor(
        name=name,
        url=f"https://{name.lower()}.example/health?token=secret",
    )
    session.add(monitor)
    session.commit()
    return monitor


def _add(
    session: Session,
    monitor: Monitor,
    *,
    ok: bool,
    when: datetime,
    threshold: int = 2,
    error: str | None = None,
) -> Check:
    check = Check(
        monitor_id=monitor.id,
        checked_at=when,
        ok=ok,
        status_code=200 if ok else 503,
        latency_ms=12,
        error=None if ok else (error or "HTTP 503"),
    )
    session.add(check)
    session.flush()
    record_check_outcome(session, check, threshold=threshold, as_of=when)
    session.commit()
    return check


def _open_rows(session: Session, monitor_id: int) -> list[Incident]:
    return list(
        session.query(Incident)
        .filter(Incident.monitor_id == monitor_id, Incident.resolved_at.is_(None))
        .all()
    )


@pytest.mark.uses_database
def test_threshold_edges_open_once_and_resolve(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        _add(session, monitor, ok=False, when=NOW - timedelta(minutes=3), threshold=2)
        assert _open_rows(session, monitor.id) == []

        _add(session, monitor, ok=False, when=NOW - timedelta(minutes=2), threshold=2)
        opened = _open_rows(session, monitor.id)
        assert len(opened) == 1
        assert opened[0].started_at == NOW - timedelta(minutes=3)
        assert opened[0].last_error == "HTTP 503"

        _add(
            session,
            monitor,
            ok=False,
            when=NOW - timedelta(minutes=1),
            threshold=2,
            error="secret.internal still down",
        )
        still = _open_rows(session, monitor.id)
        assert len(still) == 1
        assert still[0].id == opened[0].id
        assert still[0].started_at == NOW - timedelta(minutes=3)
        assert still[0].last_error == "secret.internal still down"

        _add(session, monitor, ok=True, when=NOW, threshold=2)
        assert _open_rows(session, monitor.id) == []
        resolved = session.get(Incident, opened[0].id)
        assert resolved is not None
        assert resolved.resolved_at == NOW


@pytest.mark.uses_database
def test_threshold_of_one_opens_immediately_and_a_new_streak_opens_again(
    engine: object,
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        _add(session, monitor, ok=False, when=NOW - timedelta(minutes=4), threshold=1)
        first = _open_rows(session, monitor.id)[0].id
        _add(session, monitor, ok=True, when=NOW - timedelta(minutes=3), threshold=1)
        _add(session, monitor, ok=False, when=NOW - timedelta(minutes=1), threshold=2)
        assert _open_rows(session, monitor.id) == []
        _add(session, monitor, ok=False, when=NOW, threshold=2)
        opened = _open_rows(session, monitor.id)
        assert len(opened) == 1
        assert opened[0].id != first
        assert opened[0].started_at == NOW - timedelta(minutes=1)


@pytest.mark.uses_database
def test_three_failure_threshold_waits(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        _add(session, monitor, ok=False, when=NOW - timedelta(minutes=2), threshold=3)
        _add(session, monitor, ok=False, when=NOW - timedelta(minutes=1), threshold=3)
        assert _open_rows(session, monitor.id) == []
        _add(session, monitor, ok=False, when=NOW, threshold=3)
        assert len(_open_rows(session, monitor.id)) == 1


@pytest.mark.uses_database
def test_success_with_no_incident_is_a_no_op(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        _add(session, monitor, ok=True, when=NOW, threshold=2)
        assert session.query(Incident).count() == 0


@pytest.mark.uses_database
@pytest.mark.parametrize("future_ok", [True, False])
def test_future_checks_do_not_change_a_current_streak(
    engine: object, future_ok: bool
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        future = Check(
            monitor_id=monitor.id, checked_at=NOW + timedelta(hours=1), ok=future_ok
        )
        session.add(future)
        first = NOW - timedelta(minutes=5)
        _add(session, monitor, ok=False, when=first)
        assert _open_rows(session, monitor.id) == []
        _add(session, monitor, ok=False, when=NOW)
        record_check_outcome(session, future, as_of=NOW)
        [incident] = _open_rows(session, monitor.id)
        assert incident.started_at == first


@pytest.mark.uses_database
def test_replaying_older_results_cannot_change_a_newer_incident(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        success = _add(session, monitor, ok=True, when=NOW)
        _add(session, monitor, ok=False, when=NOW, threshold=1, error="HTTP 502")
        # A delayed response gets a larger id but an older observation time.
        old = Check(
            monitor_id=monitor.id, checked_at=NOW - timedelta(minutes=5), ok=False
        )
        session.add(old)
        session.flush()
        record_check_outcome(session, old, threshold=1, as_of=NOW)
        [incident] = _open_rows(session, monitor.id)
        assert incident.last_error == "HTTP 502"
        # Same timestamp as the current failure, but a smaller check id.
        record_check_outcome(session, success, as_of=NOW)
        assert _open_rows(session, monitor.id) == [incident]


@pytest.mark.uses_database
def test_database_rejects_a_second_open_incident(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        session.add(
            Incident(monitor_id=monitor.id, started_at=NOW - timedelta(minutes=5))
        )
        session.commit()
        session.add(Incident(monitor_id=monitor.id, started_at=NOW))
        with pytest.raises(IntegrityError):
            session.commit()


@pytest.mark.uses_database
def test_run_checks_opens_and_resolves(client: TestClient, engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)

    def fail(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500)

    def succeed(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200)

    with Session(engine) as session:
        monitor = _monitor(session, "API")
        monitor_id = monitor.id
        for _ in range(2):
            run_checks(
                session,
                resolver=lambda _host, _port: ["8.8.8.8"],
                transport=httpx.MockTransport(fail),
                allowlist=None,
            )

    open_response = client.get("/incidents?state=open")
    status_response = client.get("/status")
    assert open_response.status_code == 200
    open_body = open_response.json()
    assert open_body["total"] == 1
    incident = open_body["incidents"][0]
    assert incident["monitor_id"] == monitor_id
    assert incident["monitor_name"] == "API"
    assert incident["host"] == "api.example"
    assert incident["state"] == "open"
    assert incident["resolved_at"] is None
    assert "last_error" not in incident
    assert "secret" not in open_response.text
    status_row = status_response.json()["monitors"][0]
    assert status_row["open_incident"]["id"] == incident["id"]
    assert "last_error" not in status_row["open_incident"]

    with Session(engine) as session:
        run_checks(
            session,
            resolver=lambda _host, _port: ["8.8.8.8"],
            transport=httpx.MockTransport(succeed),
            allowlist=None,
        )

    resolved = client.get("/incidents?state=resolved")
    still_open = client.get("/incidents?state=open")
    status_after = client.get("/status")
    assert still_open.json()["total"] == 0
    assert resolved.json()["total"] == 1
    assert resolved.json()["incidents"][0]["state"] == "resolved"
    assert resolved.json()["incidents"][0]["resolved_at"] is not None
    assert status_after.json()["monitors"][0]["open_incident"] is None


@pytest.mark.uses_database
def test_incident_list_filters_and_pages(client: TestClient, engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        for index in range(3):
            _add(
                session,
                monitor,
                ok=False,
                when=NOW + timedelta(minutes=index * 2),
                threshold=1,
            )
            _add(
                session,
                monitor,
                ok=True,
                when=NOW + timedelta(minutes=index * 2 + 1),
                threshold=1,
            )

    page = client.get("/incidents?limit=2&offset=0")
    rest = client.get("/incidents?state=resolved&limit=10&offset=2")
    bad = client.get("/incidents?state=paused")

    assert page.status_code == 200
    body = page.json()
    assert body["total"] == 3
    assert body["limit"] == 2
    assert [row["state"] for row in body["incidents"]] == ["resolved", "resolved"]
    assert body["incidents"][0]["started_at"] > body["incidents"][1]["started_at"]
    assert rest.status_code == 200
    assert len(rest.json()["incidents"]) == 1
    assert bad.status_code == 422


@pytest.mark.uses_database
def test_threshold_above_five_hundred_still_opens(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = _monitor(session)
        start = NOW
        checks = [
            Check(
                monitor_id=monitor.id,
                checked_at=start + timedelta(seconds=index),
                ok=False,
                status_code=503,
                latency_ms=1,
                error="HTTP 503",
            )
            for index in range(501)
        ]
        session.add_all(checks)
        session.flush()
        record_check_outcome(
            session, checks[-1], threshold=501, as_of=checks[-1].checked_at
        )
        session.commit()
        opened = _open_rows(session, monitor.id)
        assert len(opened) == 1
        assert opened[0].started_at == start


def test_failure_threshold_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    from status_monitor.config import get_incident_failure_threshold

    monkeypatch.delenv("INCIDENT_FAILURE_THRESHOLD", raising=False)
    assert get_incident_failure_threshold() == 2
    monkeypatch.setenv("INCIDENT_FAILURE_THRESHOLD", "4")
    assert get_incident_failure_threshold() == 4
    monkeypatch.setenv("INCIDENT_FAILURE_THRESHOLD", "0")
    with pytest.raises(RuntimeError, match="at least 1"):
        get_incident_failure_threshold()
    monkeypatch.setenv("INCIDENT_FAILURE_THRESHOLD", "nope")
    with pytest.raises(RuntimeError, match="integer"):
        get_incident_failure_threshold()
