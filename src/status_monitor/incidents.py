"""Open and resolve incidents from check results.

A monitor gets an open incident when its newest checks are a run of
failures at least ``INCIDENT_FAILURE_THRESHOLD`` long. The next successful
check resolves that incident. A monitor has at most one open incident.
The database enforces that with a partial unique index, and the insert
uses a savepoint so a concurrent run that won the race does not abort
this check.
"""

from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from status_monitor.config import get_incident_failure_threshold
from status_monitor.models import Check, Incident, Monitor

_STREAK_LIMIT = 500
_ERROR_LIMIT = 500


def _clip(message: str | None) -> str | None:
    if message is None:
        return None
    if len(message) <= _ERROR_LIMIT:
        return message
    return message[:_ERROR_LIMIT]


def _trailing_failures(session: Session, monitor_id: int) -> list[Check]:
    """Newest check first, stopping at the first success."""
    rows = session.scalars(
        select(Check)
        .where(Check.monitor_id == monitor_id)
        .order_by(Check.checked_at.desc(), Check.id.desc())
        .limit(_STREAK_LIMIT)
    ).all()
    streak: list[Check] = []
    for row in rows:
        if row.ok:
            break
        streak.append(row)
    return streak


def _lock_monitor(session: Session, monitor_id: int) -> None:
    """Serialize incident changes for one monitor across overlapping runs."""
    session.execute(
        select(Monitor.id).where(Monitor.id == monitor_id).with_for_update()
    )


def _open_incident(session: Session, monitor_id: int) -> Incident | None:
    return session.scalars(
        select(Incident)
        .where(Incident.monitor_id == monitor_id, Incident.resolved_at.is_(None))
        .limit(1)
    ).first()


def _ensure_open(
    session: Session,
    monitor_id: int,
    *,
    started_at: datetime,
    last_error: str | None,
) -> None:
    existing = _open_incident(session, monitor_id)
    if existing is not None:
        existing.last_error = last_error
        return
    incident = Incident(
        monitor_id=monitor_id,
        started_at=started_at,
        last_error=last_error,
    )
    try:
        with session.begin_nested():
            session.add(incident)
            session.flush()
    except IntegrityError:
        winner = _open_incident(session, monitor_id)
        if winner is not None:
            winner.last_error = last_error


def _resolve(session: Session, monitor_id: int, resolved_at: datetime) -> None:
    session.execute(
        update(Incident)
        .where(Incident.monitor_id == monitor_id, Incident.resolved_at.is_(None))
        .values(resolved_at=resolved_at)
    )


def record_check_outcome(
    session: Session,
    check: Check,
    *,
    threshold: int | None = None,
) -> None:
    """Open or resolve the monitor's incident from checks already stored.

    ``check`` must be flushed so it is part of the streak. Calling this
    again for a check that is no longer the newest trailing failure does
    not open a second incident.
    """
    needed = get_incident_failure_threshold() if threshold is None else threshold
    if needed < 1:
        raise RuntimeError("INCIDENT_FAILURE_THRESHOLD must be at least 1")
    _lock_monitor(session, check.monitor_id)
    if check.ok:
        _resolve(session, check.monitor_id, check.checked_at)
        return
    streak = _trailing_failures(session, check.monitor_id)
    if len(streak) < needed:
        return
    oldest = streak[-1]
    _ensure_open(
        session,
        check.monitor_id,
        started_at=oldest.checked_at,
        last_error=_clip(check.error),
    )
