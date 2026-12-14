"""PostgreSQL rollups for the public status timeline."""

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import Integer, extract, func, literal, select, union_all
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.sql import Subquery

from status_monitor.config import CHECK_PERIOD
from status_monitor.models import Check, Monitor

DAY = timedelta(hours=24)
WEEK = timedelta(days=7)
DAY_BLOCKS = 8
WEEK_BLOCKS = 7


@dataclass(frozen=True)
class Observation:
    """Public evidence only. Never return a stored probe error."""

    checked_at: datetime
    ok: bool
    status_code: int | None
    latency_ms: int | None


@dataclass(frozen=True)
class TimelineBlock:
    """One three-hour or one-day block, including empty blocks."""

    checks: int = 0
    passed: int = 0
    covered_slots: int = 0
    p95_ms: int | None = None
    latest: Observation | None = None
    latest_failure: Observation | None = None


def timeline_rollups(now: datetime) -> Subquery:
    """Aggregate all enabled monitors in one scan of the last seven days.

    Age zero belongs to the newest slot. A shared block boundary belongs
    to the older block. Each window also includes its exact oldest edge.
    """
    age = extract("epoch", literal(now) - Check.checked_at)
    slot = func.floor(age / int(CHECK_PERIOD.total_seconds())).cast(Integer)
    recent = (
        select(
            Check.monitor_id,
            Check.id,
            Check.checked_at,
            Check.ok,
            Check.latency_ms,
            slot.label("slot"),
        )
        .join(Monitor, Monitor.id == Check.monitor_id)
        .where(Monitor.enabled.is_(True), Check.checked_at.between(now - WEEK, now))
        .cte("recent")
    )
    # Clamp the lower edge independently for each window before grouping.
    # A sample exactly 24 hours old is in the first day block, but is
    # already one full day back in the week view.
    day_slot = func.least(recent.c.slot, DAY // CHECK_PERIOD - 1, type_=Integer)
    week_slot = func.least(recent.c.slot, WEEK // CHECK_PERIOD - 1, type_=Integer)
    samples = union_all(
        select(
            recent,
            literal(True).label("is_day"),
            day_slot.label("window_slot"),
            (day_slot // (DAY // CHECK_PERIOD // DAY_BLOCKS)).label("block_age"),
        ).where(recent.c.checked_at >= now - DAY),
        select(
            recent,
            literal(False),
            week_slot,
            week_slot // (WEEK // CHECK_PERIOD // WEEK_BLOCKS),
        ),
    ).subquery("samples")
    row = samples.c
    # Select both representatives deterministically. Only the winning IDs
    # leave the aggregate, regardless of the number of checks in a burst.
    ids = func.array_agg(
        aggregate_order_by(row.id, row.checked_at.desc(), row.id.desc())
    )
    return (
        select(
            row.monitor_id,
            row.is_day,
            row.block_age,
            func.count().label("checks"),
            func.count().filter(row.ok).label("passed"),
            func.count(row.window_slot.distinct()).label("covered_slots"),
            func.percentile_disc(0.95).within_group(row.latency_ms).label("p95_ms"),
            ids[1].label("latest_id"),
            ids.filter(row.ok.is_(False))[1].label("failure_id"),
        )
        .group_by(row.monitor_id, row.is_day, row.block_age)
        .subquery("rollups")
    )
