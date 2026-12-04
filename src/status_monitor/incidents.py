"""Open and resolve incidents from check results.

A monitor gets an open incident when its newest checks are a run of
failures at least ``INCIDENT_FAILURE_THRESHOLD`` long. The next successful
check resolves that incident. A monitor has at most one open incident.
The database enforces that with a partial unique index, and the insert
uses a savepoint so a concurrent run that won the race does not abort
this check.
"""

from datetime import datetime

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from status_monitor.config import get_incident_failure_threshold
from status_monitor.models import Check, Incident, Monitor

_ERROR_LIMIT = 500


def _clip(message: str | None) -> str | None:
    if message is None:
        return None
    if len(message) <= _ERROR_LIMIT:
        return message
    return message[:_ERROR_LIMIT]


def _failure_streak(session: Session, monitor_id: int) -> tuple[int, datetime | None]:
    """Return the trailing failure count and the oldest failure's time.

    The count is not capped. A configured threshold larger than a previous
    query limit still opens an incident once that many failures exist.
    """
    latest_success = session.scalars(
        select(Check)
        .where(Check.monitor_id == monitor_id, Check.ok.is_(True))
        .order_by(Check.checked_at.desc(), Check.id.desc())
        .limit(1)
    ).first()
    filters = [Check.monitor_id == monitor_id, Check.ok.is_(False)]
    if latest_success is not None:
        filters.append(
            or_(
                Check.checked_at > latest_success.checked_at,
                and_(
                    Check.checked_at == latest_success.checked_at,
                    Check.id > latest_success.id,
                ),
            )
        )
    total = session.scalar(select(func.count()).select_from(Check).where(*filters))
    if not total:
        return 0, None
    oldest = session.scalars(
        select(Check)
        .where(*filters)
        .order_by(Check.checked_at.asc(), Check.id.asc())
        .limit(1)
    ).first()
    if oldest is None:
        return 0, None
    return int(total), oldest.checked_at


def lock_monitor(session: Session, monitor_id: int) -> None:
    """Serialize incident changes for one monitor across overlapping runs.

    ``FOR NO KEY UPDATE`` does not conflict with the ``KEY SHARE`` lock a
    check insert takes on this monitor. Taking ``FOR UPDATE`` after that
    insert can deadlock when two runs flush the check first.
    """
    session.execute(
        select(Monitor.id)
        .where(Monitor.id == monitor_id)
        .with_for_update(key_share=True)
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
    lock_monitor(session, check.monitor_id)
    if check.ok:
        _resolve(session, check.monitor_id, check.checked_at)
        return
    count, started_at = _failure_streak(session, check.monitor_id)
    if count < needed or started_at is None:
        return
    _ensure_open(
        session,
        check.monitor_id,
        started_at=started_at,
        last_error=_clip(check.error),
    )
