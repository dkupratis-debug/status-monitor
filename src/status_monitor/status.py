"""Public status derived from stored checks.

Uptime is the percentage of successful checks in each window, rounded to
one decimal. Both endpoints are inclusive. Empty windows have no percentage.
The last recorded state comes from the newest check at or before the
snapshot time, even when that check is older than seven days.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal, NamedTuple
from urllib.parse import urlsplit

from sqlalchemy import extract, func, literal, select
from sqlalchemy.orm import Session

from status_monitor.config import CHECK_PERIOD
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
    covered_slots_24h: int
    covered_slots_7d: int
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


def _latest_check(session: Session, monitor_id: int, *, now: datetime) -> Check | None:
    return session.scalars(
        select(Check)
        .where(Check.monitor_id == monitor_id, Check.checked_at <= now)
        .order_by(Check.checked_at.desc(), Check.id.desc())
        .limit(1)
    ).first()


class _WindowCounts(NamedTuple):
    day_total: int
    day_ok: int
    week_total: int
    week_ok: int
    day_slots: int
    week_slots: int


def _window_counts(
    session: Session, monitor_id: int, *, now: datetime
) -> _WindowCounts:
    """Count both windows in a single scan of the last seven days."""
    in_day = Check.checked_at >= now - WINDOW_24H
    ok = Check.ok.is_(True)
    # Roll back from the snapshot in five-minute periods. Count a burst once,
    # and put an exact lower-bound sample in the oldest period of its window.
    age = extract("epoch", literal(now) - Check.checked_at)
    slot = func.floor(age / int(CHECK_PERIOD.total_seconds()))
    day_slot = func.least(slot, WINDOW_24H // CHECK_PERIOD - 1)
    week_slot = func.least(slot, WINDOW_7D // CHECK_PERIOD - 1)
    counts = session.execute(
        select(
            func.count().filter(in_day),
            func.count().filter(in_day, ok),
            func.count(),
            func.count().filter(ok),
            func.count(day_slot.distinct()).filter(in_day),
            func.count(week_slot.distinct()),
        ).where(
            Check.monitor_id == monitor_id,
            Check.checked_at.between(now - WINDOW_7D, now),
        )
    ).one()
    return _WindowCounts(*counts)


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
    latest = _latest_check(session, monitor.id, now=now)
    counts = _window_counts(session, monitor.id, now=now)
    return MonitorStatus(
        id=monitor.id,
        name=monitor.name,
        host=public_host(monitor.url),
        state=_state(latest),
        last_checked_at=None if latest is None else latest.checked_at,
        latency_ms=None if latest is None else latest.latency_ms,
        uptime_24h=uptime_percent(counts.day_ok, counts.day_total),
        uptime_7d=uptime_percent(counts.week_ok, counts.week_total),
        checks_24h=counts.day_total,
        checks_7d=counts.week_total,
        covered_slots_24h=counts.day_slots,
        covered_slots_7d=counts.week_slots,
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
