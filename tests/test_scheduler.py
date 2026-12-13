"""Scheduling, overlap protection and recovery after a missed run."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from status_monitor import scheduler
from status_monitor.checker import ProbeResult, run_checks
from status_monitor.config import check_scheduler_enabled
from status_monitor.main import app
from status_monitor.models import Check, Incident, Monitor


def test_timer_defaults_to_configured_hosted_demo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("CHECK_SCHEDULER_ENABLED", raising=False)
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setenv("MONITOR_HOST_ALLOWLIST", "example.com")
    monkeypatch.delenv("RUN_CHECKS_TOKEN", raising=False)
    assert not check_scheduler_enabled()
    monkeypatch.setenv("RUN_CHECKS_TOKEN", "test-only")
    assert check_scheduler_enabled()
    monkeypatch.setenv("MONITOR_HOST_ALLOWLIST", "")
    assert not check_scheduler_enabled()
    monkeypatch.setenv("MONITOR_HOST_ALLOWLIST", "example.com")
    monkeypatch.setenv("APP_ENV", "test")
    assert not check_scheduler_enabled()
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("CHECK_SCHEDULER_ENABLED", "false")
    assert not check_scheduler_enabled()


def test_startup_checks_without_blocking_health(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    called = Event()
    finish = Event()

    def collect() -> float:
        called.set()
        finish.wait(timeout=5)
        return 300

    monkeypatch.setenv("RUN_CHECKS_TOKEN", "test-only")
    monkeypatch.setenv("CHECK_SCHEDULER_ENABLED", "true")
    monkeypatch.setattr(scheduler, "_check_due_monitors", collect)
    with TestClient(app) as client:
        try:
            assert called.wait(timeout=3)
            assert client.get("/health").json() == {"status": "ok"}
        finally:
            finish.set()


@pytest.mark.uses_database
def test_scheduler_recovers_after_error_without_logging_private_details(
    engine: Engine, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    attempts = 0

    def probe(*args: object, **kwargs: object) -> ProbeResult:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("private diagnostic")
        return ProbeResult(True, 200, 10, None)

    with Session(engine) as session:
        session.add(Monitor(name="API", url="https://example.com"))
        session.commit()
    monkeypatch.setattr(scheduler, "get_session_factory", lambda: sessionmaker(engine))
    monkeypatch.setattr("status_monitor.checker.probe_url", probe)
    assert scheduler._check_due_monitors() == 60
    assert "private diagnostic" not in caplog.text
    assert scheduler._check_due_monitors() == 300
    assert scheduler._check_due_monitors() == 60
    assert attempts == 2


@pytest.mark.uses_database
def test_scheduled_post_and_startup_share_the_same_freshness_guard(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = datetime.now(UTC)
    with Session(engine) as session:
        fresh = Monitor(name="Fresh", url="https://example.com/recent")
        due = Monitor(name="Due", url="https://example.com/due")
        paused = Monitor(name="Paused", url="https://example.com/off", enabled=False)
        session.add_all([fresh, due, paused])
        session.flush()
        session.add(Check(monitor_id=fresh.id, checked_at=now, ok=True))
        # A future-dated record cannot suppress today's probe.
        session.add(
            Check(monitor_id=due.id, checked_at=now + timedelta(days=1), ok=True)
        )
        session.commit()

    calls: list[str] = []

    def probe(url: str, **kwargs: object) -> ProbeResult:
        calls.append(url)
        return ProbeResult(True, 200, 10, None)

    monkeypatch.setenv("CHECK_SCHEDULER_ENABLED", "true")
    monkeypatch.setenv("RUN_CHECKS_TOKEN", "test-only")
    monkeypatch.setattr(scheduler, "get_session_factory", lambda: sessionmaker(engine))
    monkeypatch.setattr("status_monitor.checker.probe_url", probe)
    with TestClient(app) as client:
        headers = {"X-Run-Checks-Token": "test-only"}
        first = client.post("/internal/run-checks", headers=headers)
        assert first.status_code == 200
        again = client.post("/internal/run-checks", headers=headers)
        assert again.json() == {"checked": 0, "ok": 0, "failed": 0}
        assert len(client.get("/status").json()["monitors"]) == 2
    assert calls == ["https://example.com/due"]


@pytest.mark.uses_database
def test_overlapping_passes_do_not_double_count_failures(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    start = Barrier(2, timeout=5)

    def failure(*args: object, **kwargs: object) -> ProbeResult:
        return ProbeResult(False, 503, 10, "HTTP 503")

    monkeypatch.setattr("status_monitor.checker.probe_url", failure)
    with Session(engine) as session:
        session.add(Monitor(name="API", url="https://example.com"))
        session.commit()

    def run() -> int:
        with Session(engine) as session:
            start.wait()
            return len(run_checks(session, due_only=True))

    with ThreadPoolExecutor(max_workers=2) as pool:
        counts = [pool.submit(run) for _ in range(2)]
        assert sorted(future.result(timeout=10) for future in counts) == [0, 1]
    with Session(engine) as session:
        assert session.scalar(select(Incident)) is None
        [check] = session.scalars(select(Check)).all()
        check.checked_at = datetime.now(UTC) - timedelta(hours=16)
        session.commit()
        assert len(run_checks(session, due_only=True)) == 1
        assert len(session.scalars(select(Check)).all()) == 2
        assert session.scalar(select(Incident)) is not None
