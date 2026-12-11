"""Public status derived from stored checks.

Uptime is the share of checks whose ``checked_at`` is inside the window,
rounded to one decimal. A window with no checks has no percentage.
The last recorded state and its timestamp come from the newest check,
even when that check is older than seven days.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlsplit

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from status_monitor.models import Check, Incident, Monitor

MonitorState = Literal["up", "down", "unknown"]
WINDOW_24H = timedelta(hours=24)
WINDOW_7D = timedelta(days=7)


@dataclass(frozen=True)
class OpenIncident:
    """The monitor's current open incident. No stored error text."""

    id: int
    started_at: datetime


@dataclass(frozen=True)
class MonitorStatus:
    """One enabled monitor as shown on the public page."""

    id: int
    name: str
    host: str | None
    state: MonitorState
    last_checked_at: datetime | None
    latency_ms: int | None
    uptime_24h: float | None
    uptime_7d: float | None
    checks_24h: int
    checks_7d: int
    open_incident: OpenIncident | None


def public_host(url: str) -> str | None:
    """Return the URL host, without userinfo, port, path, or query.

    A host is the only part of a monitor URL the public page shows.
    """
    try:
        host = urlsplit(url).hostname
    except ValueError:
        return None
    if host is None or host == "":
        return None
    return host


def uptime_percent(ok_count: int, total: int) -> float | None:
    """Return a one-decimal percentage, or ``None`` when ``total`` is zero."""
    if total == 0:
        return None
    return round(100 * ok_count / total, 1)


def _state(check: Check | None) -> MonitorState:
    if check is None:
        return "unknown"
    if check.ok:
        return "up"
    return "down"


def _latest_check(session: Session, monitor_id: int) -> Check | None:
    return session.scalars(
        select(Check)
        .where(Check.monitor_id == monitor_id)
        .order_by(Check.checked_at.desc(), Check.id.desc())
        .limit(1)
    ).first()


def _window_counts(
    session: Session,
    monitor_id: int,
    *,
    start: datetime,
) -> tuple[int, int]:
    total, ok_count = session.execute(
        select(
            func.count(),
            func.count().filter(Check.ok.is_(True)),
        ).where(Check.monitor_id == monitor_id, Check.checked_at >= start)
    ).one()
    return int(total), int(ok_count)


def _open_incident(session: Session, monitor_id: int) -> OpenIncident | None:
    row = session.scalars(
        select(Incident)
        .where(Incident.monitor_id == monitor_id, Incident.resolved_at.is_(None))
        .limit(1)
    ).first()
    if row is None:
        return None
    return OpenIncident(id=row.id, started_at=row.started_at)


def monitor_status(
    session: Session, monitor: Monitor, *, now: datetime
) -> MonitorStatus:
    """Summarize one monitor at ``now``."""
    latest = _latest_check(session, monitor.id)
    day_total, day_ok = _window_counts(session, monitor.id, start=now - WINDOW_24H)
    week_total, week_ok = _window_counts(session, monitor.id, start=now - WINDOW_7D)
    return MonitorStatus(
        id=monitor.id,
        name=monitor.name,
        host=public_host(monitor.url),
        state=_state(latest),
        last_checked_at=None if latest is None else latest.checked_at,
        latency_ms=None if latest is None else latest.latency_ms,
        uptime_24h=uptime_percent(day_ok, day_total),
        uptime_7d=uptime_percent(week_ok, week_total),
        checks_24h=day_total,
        checks_7d=week_total,
        open_incident=_open_incident(session, monitor.id),
    )


def list_status(
    session: Session, *, now: datetime | None = None
) -> list[MonitorStatus]:
    """Return enabled monitors, ordered by name then id."""
    moment = datetime.now(UTC) if now is None else now
    monitors = session.scalars(
        select(Monitor)
        .where(Monitor.enabled.is_(True))
        .order_by(Monitor.name.asc(), Monitor.id.asc())
    ).all()
    return [monitor_status(session, monitor, now=moment) for monitor in monitors]
