"""Admin edits committed while a monitor request is in flight."""

import pytest
from sqlalchemy import select, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from status_monitor.checker import ProbeResult, run_checks
from status_monitor.models import Check, Incident, Monitor


@pytest.mark.uses_database
@pytest.mark.parametrize("edit", ["delete", "disable", "retarget", "rename"])
def test_in_flight_edit_preserves_other_checks(
    engine: Engine, monkeypatch: pytest.MonkeyPatch, edit: str
) -> None:
    with Session(engine) as session:
        before, target, after = [
            Monitor(name=name, url=f"https://example.com/{name}")
            for name in ("before", "target", "after")
        ]
        session.add_all([before, target, after])
        session.flush()
        before_id, target_id, after_id = before.id, target.id, after.id
        target_url = target.url
        session.commit()

    def probe(url: str, **kwargs: object) -> ProbeResult:
        if url != target_url:
            return ProbeResult(True, 200, 10, None)
        # A second transaction finishes the edit before the response arrives.
        with Session(engine) as admin:
            admin.execute(text("SET LOCAL lock_timeout = '2s'"))
            row = admin.get(Monitor, target_id)
            assert row is not None
            if edit == "delete":
                admin.delete(row)
            elif edit == "disable":
                row.enabled = False
            elif edit == "retarget":
                row.url = "https://example.com/new"
            else:
                row.name = "Renamed"
            admin.commit()
        return ProbeResult(False, 503, 10, "HTTP 503")

    monkeypatch.setenv("INCIDENT_FAILURE_THRESHOLD", "1")
    monkeypatch.setattr("status_monitor.checker.probe_url", probe)
    expected = (
        [before_id, target_id, after_id] if edit == "rename" else [before_id, after_id]
    )
    with Session(engine) as worker:
        saved = run_checks(worker, due_only=True)
        assert [check.monitor_id for check in saved] == expected
    with Session(engine) as session:
        checks = select(Check.monitor_id).order_by(Check.id)
        assert session.scalars(checks).all() == expected
        assert session.scalars(select(Incident.monitor_id)).all() == (
            [target_id] if edit == "rename" else []
        )
