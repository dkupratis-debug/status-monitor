"""Public status math and read-only endpoints.

Requests go through ``status_monitor_test``. The uptime helpers that do
not query PostgreSQL are marked without ``uses_database``.
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from status_monitor.main import app
from status_monitor.models import Check, Incident, Monitor
from status_monitor.status import list_status, public_host, uptime_percent
from status_monitor.timeline import Observation, TimelineBlock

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
def test_status_uptime_windows_and_no_data(client: TestClient, engine: Engine) -> None:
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
    for name in ["Old", "Quiet"]:
        for period, count in [("24h", 8), ("7d", 7)]:
            assert (
                by_name[name]["timeline_" + period]
                == [
                    {
                        "checks": 0,
                        "passed": 0,
                        "covered_slots": 0,
                        "p95_ms": None,
                        "latest": None,
                        "latest_failure": None,
                    }
                ]
                * count
            )


@pytest.mark.uses_database
def test_status_uses_inclusive_windows_ending_at_snapshot(engine: Engine) -> None:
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
    assert [b.checks for b in current.timeline_24h] == [1, 0, 0, 0, 0, 0, 0, 1]
    assert [b.checks for b in current.timeline_7d] == [1, 0, 0, 0, 0, 2, 1]
    assert current.timeline_7d[-2].covered_slots == 1
    assert current.timeline_24h[0].latest_failure == Observation(
        day_start, False, 503, 20
    )
    assert current.timeline_7d[-1].latest_failure is None


@pytest.mark.uses_database
def test_coverage_counts_distinct_periods_within_each_window(engine: Engine) -> None:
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
    client: TestClient, engine: Engine
) -> None:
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
    block = row["timeline_24h"][-1]
    assert block["checks"] == 25 and block["passed"] == 24
    assert block["latest_failure"]["status_code"] == 503
    assert block["latest"]["status_code"] == 200
    assert row["timeline_7d"][-1] == block
    for observation in (block["latest"], block["latest_failure"]):
        assert set(observation) == {"checked_at", "ok", "status_code", "latency_ms"}
    assert "HTTP 503" not in response.text


@pytest.mark.uses_database
def test_latest_check_breaks_ties_by_id(client: TestClient, engine: Engine) -> None:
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
    last = row["timeline_24h"][-1]
    assert last["latest"]["latency_ms"] == 9
    assert last["latest_failure"]["latency_ms"] == 5
    assert last["covered_slots"] == 1


@pytest.mark.uses_database
def test_timeline_boundaries_and_latency_ranks(engine: Engine) -> None:
    with Session(engine) as session:
        monitor = Monitor(name="API", url="https://api.example/")
        session.add(monitor)
        session.flush()
        boundary = NOW - timedelta(hours=3)
        tick = timedelta(microseconds=1)
        # Twenty measured latencies, including failures. Rank 19 is the
        # nearest-rank P95. A missing value must not shift that rank to 20.
        for ms in range(1, 21):
            session.add(
                _check(
                    monitor.id,
                    checked_at=boundary + ms * tick,
                    ok=ms < 19,
                    latency_ms=ms,
                )
            )
        session.add(_check(monitor.id, checked_at=NOW, ok=True, latency_ms=None))
        timeout = _check(monitor.id, checked_at=boundary, ok=False, latency_ms=None)
        timeout.status_code = None
        session.add(timeout)
        session.add(
            _check(monitor.id, checked_at=boundary - tick, ok=True, latency_ms=None)
        )
        [row] = list_status(session, now=NOW)

    assert row.timeline_24h[:-2] == [TimelineBlock()] * 6
    previous, latest = row.timeline_24h[-2:]
    assert previous.checks == 2 and previous.passed == 1
    assert previous.p95_ms is None and previous.covered_slots == 1
    assert (
        previous.latest_failure
        == previous.latest
        == Observation(boundary, False, None, None)
    )
    assert latest.checks == 21 and latest.passed == 19
    assert latest.p95_ms == 19 and latest.covered_slots == 2
    assert latest.latest == Observation(NOW, True, 200, None)
    assert latest.latest_failure == Observation(boundary + 20 * tick, False, 503, 20)
    assert row.timeline_7d[-1].p95_ms == 19
    assert row.timeline_7d[-1].covered_slots == 3


@pytest.mark.uses_database
def test_status_uses_one_statement_for_all_monitors(engine: Engine) -> None:
    with Session(engine) as session:
        for index in range(3):
            monitor = Monitor(name=f"API {index}", url="https://api.example/")
            session.add(monitor)
            session.flush()
            for hour in range(0, 168, 3):
                session.add(
                    _check(
                        monitor.id,
                        checked_at=NOW - timedelta(hours=hour),
                        ok=index != 0,
                        latency_ms=index,
                    )
                )
            if index == 0:
                session.add(Incident(monitor_id=monitor.id, started_at=NOW))
        session.commit()

    statements: list[str] = []

    def record(_conn: object, _cursor: object, sql: str, *_args: object) -> None:
        statements.append(sql)

    event.listen(engine, "before_cursor_execute", record)
    try:
        with Session(engine) as session:
            rows = list_status(session, now=NOW)
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert len(statements) == 1
    assert len(rows) == 3
    assert rows[0].open_incident is not None and rows[1].open_incident is None
    for index, row in enumerate(rows):
        assert row.checks_7d == row.covered_slots_7d == 56
        assert row.checks_24h == row.covered_slots_24h == 9
        assert row.uptime_7d == (0 if index == 0 else 100)
        for block in row.timeline_24h + row.timeline_7d:
            assert block.checks == block.covered_slots > 0
            assert block.p95_ms == index
            assert block.latest is not None
            assert block.latest.latency_ms == index
            assert block.latest.ok == (index != 0)
            assert (block.latest_failure is not None) == (index == 0)


@pytest.mark.uses_database
def test_check_history_is_newest_first_and_paginated(
    client: TestClient, engine: Engine
) -> None:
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
