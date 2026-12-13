"""Public status math and read-only endpoints.

Requests go through ``status_monitor_test``. The uptime helpers that do
not query PostgreSQL are marked without ``uses_database``.
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from status_monitor.main import app
from status_monitor.models import Check, Monitor
from status_monitor.status import list_status, public_host, uptime_percent

NOW = datetime(2026, 12, 4, 16, 0, tzinfo=UTC)


def test_uptime_percent_is_none_without_checks() -> None:
    assert uptime_percent(0, 0) is None


def test_uptime_percent_rounds_to_one_decimal() -> None:
    assert uptime_percent(2, 3) == 66.7
    assert uptime_percent(0, 1) == 0.0
    assert uptime_percent(3, 4) == 75.0
    assert uptime_percent(1, 1) == 100.0


def test_public_host_drops_userinfo_port_path_and_query() -> None:
    assert (
        public_host("https://user:secret@db.example:8443/health?token=abc")
        == "db.example"
    )
    assert public_host("http://[2001:db8::1]/") == "2001:db8::1"
    assert public_host("not a url") is None


@pytest.fixture
def client(_isolate_monitor_tests: None) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


def _check(
    monitor_id: int,
    *,
    checked_at: datetime,
    ok: bool,
    latency_ms: int | None = 20,
) -> Check:
    return Check(
        monitor_id=monitor_id,
        checked_at=checked_at,
        ok=ok,
        status_code=200 if ok else 503,
        latency_ms=latency_ms,
        error=None if ok else "HTTP 503",
    )


@pytest.mark.uses_database
def test_status_uptime_windows_and_no_data(client: TestClient, engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        api = Monitor(name="API", url="https://user:secret@api.example/health?x=1")
        quiet = Monitor(name="Quiet", url="https://quiet.example/")
        old = Monitor(name="Old", url="https://old.example/status")
        paused = Monitor(
            name="Paused",
            url="https://paused.example/",
            enabled=False,
        )
        session.add_all([api, quiet, old, paused])
        session.commit()
        moment = datetime.now(UTC)
        session.add_all(
            [
                _check(
                    api.id,
                    checked_at=moment - timedelta(hours=1),
                    ok=True,
                    latency_ms=40,
                ),
                _check(
                    api.id,
                    checked_at=moment - timedelta(hours=2),
                    ok=False,
                    latency_ms=10,
                ),
                _check(api.id, checked_at=moment - timedelta(hours=23), ok=True),
                _check(
                    api.id,
                    checked_at=moment - timedelta(hours=23, minutes=30),
                    ok=True,
                    latency_ms=15,
                ),
                _check(
                    api.id,
                    checked_at=moment - timedelta(hours=24, seconds=30),
                    ok=True,
                    latency_ms=8,
                ),
                _check(
                    old.id,
                    checked_at=moment - timedelta(days=8),
                    ok=False,
                    latency_ms=90,
                ),
                _check(
                    paused.id,
                    checked_at=moment - timedelta(minutes=5),
                    ok=True,
                ),
            ]
        )
        session.commit()

    response = client.get("/status")

    assert response.status_code == 200
    body = response.json()
    by_name = {row["name"]: row for row in body["monitors"]}
    assert list(by_name) == ["API", "Old", "Quiet"]
    assert "Paused" not in by_name
    assert by_name["API"]["host"] == "api.example"
    assert "secret" not in response.text
    assert by_name["API"]["state"] == "up"
    assert datetime.fromisoformat(by_name["API"]["last_checked_at"]) == (
        moment - timedelta(hours=1)
    )
    assert by_name["API"]["latency_ms"] == 40
    # Four checks are inside 24 hours (three ok). The 24h30s check is not.
    assert by_name["API"]["uptime_24h"] == 75.0
    assert by_name["API"]["uptime_7d"] == 80.0
    assert by_name["API"]["checks_24h"] == 4
    assert by_name["API"]["checks_7d"] == 5
    assert by_name["API"]["covered_slots_24h"] == 4
    assert by_name["API"]["covered_slots_7d"] == 5
    assert by_name["Quiet"]["state"] == "unknown"
    assert by_name["Quiet"]["last_checked_at"] is None
    assert by_name["Quiet"]["latency_ms"] is None
    assert by_name["Quiet"]["uptime_24h"] is None
    assert by_name["Quiet"]["uptime_7d"] is None
    assert by_name["Quiet"]["checks_24h"] == 0
    assert by_name["Quiet"]["checks_7d"] == 0
    assert by_name["Quiet"]["covered_slots_24h"] == 0
    assert by_name["Quiet"]["covered_slots_7d"] == 0
    assert by_name["Old"]["state"] == "down"
    assert datetime.fromisoformat(by_name["Old"]["last_checked_at"]) == (
        moment - timedelta(days=8)
    )
    assert by_name["Old"]["latency_ms"] == 90
    assert by_name["Old"]["uptime_24h"] is None
    assert by_name["Old"]["uptime_7d"] is None
    assert by_name["Old"]["checks_24h"] == 0
    assert by_name["Old"]["checks_7d"] == 0


@pytest.mark.uses_database
def test_status_uses_inclusive_windows_ending_at_snapshot(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        api = Monitor(name="API", url="https://api.example/")
        quiet = Monitor(name="Quiet", url="https://quiet.example/")
        session.add_all([api, quiet])
        session.flush()
        tick = timedelta(microseconds=1)
        week_start = NOW - timedelta(days=7)
        day_start = NOW - timedelta(hours=24)
        session.add_all(
            [
                _check(api.id, checked_at=week_start - tick, ok=False),
                _check(api.id, checked_at=week_start, ok=True),
                _check(api.id, checked_at=day_start - tick, ok=True),
                _check(api.id, checked_at=day_start, ok=False),
                _check(api.id, checked_at=NOW, ok=True, latency_ms=17),
                _check(api.id, checked_at=NOW + tick, ok=False),
                _check(quiet.id, checked_at=NOW + tick, ok=True),
            ]
        )
        current, pending = list_status(session, now=NOW)

    assert current.state == "up"
    assert current.last_checked_at == NOW
    assert current.latency_ms == 17
    assert (current.checks_24h, current.uptime_24h) == (2, 50.0)
    assert (current.checks_7d, current.uptime_7d) == (4, 75.0)
    assert (current.covered_slots_24h, current.covered_slots_7d) == (2, 3)
    assert (pending.covered_slots_24h, pending.covered_slots_7d) == (0, 0)
    assert pending.state == "unknown"
    assert pending.last_checked_at is None
    assert pending.latency_ms is None
    assert (pending.checks_24h, pending.uptime_24h) == (0, None)
    assert (pending.checks_7d, pending.uptime_7d) == (0, None)


@pytest.mark.uses_database
def test_coverage_counts_distinct_periods_within_each_window(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = Monitor(name="Burst", url="https://burst.example/")
        session.add(monitor)
        session.flush()
        for minutes in (0, 1, 4, 5, 1439, 1440, 1441, 10079, 10080):
            session.add(
                _check(
                    monitor.id,
                    checked_at=NOW - timedelta(minutes=minutes),
                    ok=minutes != 5,
                )
            )
        [row] = list_status(session, now=NOW)

    assert (row.checks_24h, row.covered_slots_24h) == (6, 3)
    assert (row.checks_7d, row.covered_slots_7d) == (9, 5)


@pytest.mark.uses_database
def test_status_counts_exceed_recent_history_page(
    client: TestClient, engine: object
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = Monitor(name="API", url="https://api.example/")
        session.add(monitor)
        session.flush()
        moment = datetime.now(UTC)
        for minutes in range(1, 26):
            session.add(
                _check(
                    monitor.id,
                    checked_at=moment - timedelta(minutes=minutes),
                    ok=minutes < 25,
                )
            )
        session.add(_check(monitor.id, checked_at=moment - timedelta(days=2), ok=True))
        session.commit()

    response = client.get("/status")
    assert response.status_code == 200
    row = response.json()["monitors"][0]
    assert row["checks_24h"] == 25
    assert row["checks_7d"] == 26
    assert row["uptime_24h"] == 96.0
    assert row["uptime_7d"] == 96.2


@pytest.mark.uses_database
def test_latest_check_breaks_ties_by_id(client: TestClient, engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = Monitor(name="API", url="https://api.example/")
        session.add(monitor)
        session.commit()
        same_time = datetime.now(UTC) - timedelta(minutes=1)
        session.add(_check(monitor.id, checked_at=same_time, ok=False, latency_ms=5))
        session.commit()
        session.add(_check(monitor.id, checked_at=same_time, ok=True, latency_ms=9))
        session.commit()

    response = client.get("/status")

    assert response.status_code == 200
    row = response.json()["monitors"][0]
    assert row["state"] == "up"
    assert row["latency_ms"] == 9


@pytest.mark.uses_database
def test_check_history_is_newest_first_and_paginated(
    client: TestClient, engine: object
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        monitor = Monitor(name="API", url="https://api.example/")
        paused = Monitor(name="Paused", url="https://paused.example/", enabled=False)
        session.add_all([monitor, paused])
        session.commit()
        for hours, ok in ((3, True), (2, False), (1, True)):
            session.add(
                _check(
                    monitor.id,
                    checked_at=NOW - timedelta(hours=hours),
                    ok=ok,
                )
            )
        session.commit()
        monitor_id = monitor.id
        paused_id = paused.id

    missing = client.get("/monitors/999999/checks")
    hidden = client.get(f"/monitors/{paused_id}/checks")
    page = client.get(f"/monitors/{monitor_id}/checks?limit=2&offset=0")
    rest = client.get(f"/monitors/{monitor_id}/checks?limit=2&offset=2")
    too_many = client.get(f"/monitors/{monitor_id}/checks?limit=101")

    assert missing.status_code == 404
    assert hidden.status_code == 404
    assert missing.json()["detail"] == "Monitor not found"
    assert too_many.status_code == 422
    assert page.status_code == 200
    body = page.json()
    assert body["monitor_id"] == monitor_id
    assert body["limit"] == 2
    assert body["offset"] == 0
    assert body["total"] == 3
    assert [row["ok"] for row in body["checks"]] == [True, False]
    assert "url" not in body["checks"][0]
    assert "error" not in body["checks"][1]
    assert rest.json()["checks"][0]["ok"] is True
    assert len(rest.json()["checks"]) == 1
