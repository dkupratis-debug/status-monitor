"""Public status derived from stored checks.

Uptime is the percentage of successful checks in each window, rounded to
one decimal. Both endpoints are inclusive. Empty windows have no percentage.
The last recorded state comes from the newest check at or before the
snapshot time, even when that check is older than seven days.
"""

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Literal
from urllib.parse import urlsplit

from sqlalchemy import and_, select
from sqlalchemy.orm import Session, aliased, load_only

from status_monitor.models import Check, Incident, Monitor
from status_monitor.timeline import (
    DAY_BLOCKS,
    WEEK_BLOCKS,
    Observation,
    TimelineBlock,
    timeline_rollups,
)

MonitorState = Literal["up", "down", "unknown"]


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
    timeline_24h: list[TimelineBlock]
    timeline_7d: list[TimelineBlock]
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


def _observation(check: Check | None) -> Observation | None:
    if check is None:
        return None
    return Observation(check.checked_at, check.ok, check.status_code, check.latency_ms)


@dataclass
class _Summary:
    monitor: Monitor
    newest: Check | None
    incident: Incident | None
    day: list[TimelineBlock] = field(
        default_factory=lambda: [TimelineBlock()] * DAY_BLOCKS
    )
    week: list[TimelineBlock] = field(
        default_factory=lambda: [TimelineBlock()] * WEEK_BLOCKS
    )

    def status(self) -> MonitorStatus:
        """Derive the card totals from the blocks so both views always agree."""
        day_total = sum(block.checks for block in self.day)
        week_total = sum(block.checks for block in self.week)
        return MonitorStatus(
            id=self.monitor.id,
            name=self.monitor.name,
            host=public_host(self.monitor.url),
            state=_state(self.newest),
            last_checked_at=self.newest.checked_at if self.newest else None,
            latency_ms=self.newest.latency_ms if self.newest else None,
            uptime_24h=uptime_percent(sum(b.passed for b in self.day), day_total),
            uptime_7d=uptime_percent(sum(b.passed for b in self.week), week_total),
            checks_24h=day_total,
            checks_7d=week_total,
            covered_slots_24h=sum(b.covered_slots for b in self.day),
            covered_slots_7d=sum(b.covered_slots for b in self.week),
            timeline_24h=self.day,
            timeline_7d=self.week,
            open_incident=(
                OpenIncident(self.incident.id, self.incident.started_at)
                if self.incident
                else None
            ),
        )


def list_status(
    session: Session, *, now: datetime | None = None
) -> list[MonitorStatus]:
    """Read all enabled monitors in one statement and one consistent snapshot."""
    moment = datetime.now(UTC) if now is None else now
    blocks = timeline_rollups(moment)
    # The last reading may predate both windows. Use the monitor/time index
    # to include that reading without scanning all historical checks.
    newest_id = (
        select(Check.id)
        .where(Check.monitor_id == Monitor.id, Check.checked_at <= moment)
        .order_by(Check.checked_at.desc(), Check.id.desc())
        .limit(1)
        .correlate(Monitor)
        .scalar_subquery()
    )
    newest = aliased(Check, name="newest")
    latest = aliased(Check, name="latest")
    failure = aliased(Check, name="failure")
    statement = (
        select(Monitor, newest, Incident, blocks, latest, failure)
        .select_from(Monitor)
        .outerjoin(newest, newest.id == newest_id)
        .outerjoin(
            Incident,
            and_(Incident.monitor_id == Monitor.id, Incident.resolved_at.is_(None)),
        )
        .outerjoin(blocks, blocks.c.monitor_id == Monitor.id)
        .outerjoin(latest, latest.id == blocks.c.latest_id)
        .outerjoin(failure, failure.id == blocks.c.failure_id)
        .options(
            load_only(Monitor.id, Monitor.name, Monitor.url),
            load_only(Incident.id, Incident.started_at),
            load_only(
                newest.checked_at, newest.ok, newest.status_code, newest.latency_ms
            ),
            load_only(
                latest.checked_at, latest.ok, latest.status_code, latest.latency_ms
            ),
            load_only(
                failure.checked_at, failure.ok, failure.status_code, failure.latency_ms
            ),
        )
        .where(Monitor.enabled.is_(True))
        .order_by(Monitor.name.asc(), Monitor.id.asc())
    )
    summaries: dict[int, _Summary] = {}
    for row in session.execute(statement):
        monitor = row.Monitor
        if monitor.id not in summaries:
            summaries[monitor.id] = _Summary(monitor, row.newest, row.Incident)
        if row.block_age is None:
            continue
        summary = summaries[monitor.id]
        timeline = summary.day if row.is_day else summary.week
        timeline[-1 - row.block_age] = TimelineBlock(
            checks=row.checks,
            passed=row.passed,
            covered_slots=row.covered_slots,
            p95_ms=row.p95_ms,
            latest=_observation(row.latest),
            latest_failure=_observation(row.failure),
        )
    return [summary.status() for summary in summaries.values()]
