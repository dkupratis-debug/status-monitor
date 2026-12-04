"""Read-only public routes.

Creating and updating monitors waits for a later milestone. This router
does not expose those methods.
"""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from status_monitor.db import get_session
from status_monitor.models import Check, Monitor
from status_monitor.schemas import (
    CheckPage,
    CheckRead,
    MonitorRead,
    StatusMonitorRead,
    StatusRead,
)
from status_monitor.status import list_status

router = APIRouter(tags=["monitors"])

DbSession = Annotated[Session, Depends(get_session)]
_CHECK_PAGE_DEFAULT = 50
_CHECK_PAGE_MAX = 100


@router.get("/status", response_model=StatusRead)
def read_status(session: DbSession) -> StatusRead:
    """Summarize every enabled monitor.

    Disabled monitors are omitted. The host is the URL hostname only.
    """
    generated_at = datetime.now(UTC)
    monitors = [
        StatusMonitorRead(
            id=item.id,
            name=item.name,
            host=item.host,
            state=item.state,
            latency_ms=item.latency_ms,
            uptime_24h=item.uptime_24h,
            uptime_7d=item.uptime_7d,
        )
        for item in list_status(session, now=generated_at)
    ]
    return StatusRead(generated_at=generated_at, monitors=monitors)


@router.get("/monitors", response_model=list[MonitorRead])
def list_monitors(session: DbSession) -> list[Monitor]:
    """Return every monitor, newest first.

    The table is empty until rows are inserted. This route does not create any.
    The stored URL is included. The public page uses ``GET /status`` instead.
    """
    statement = select(Monitor).order_by(Monitor.created_at.desc(), Monitor.id.desc())
    return list(session.scalars(statement).all())


@router.get("/monitors/{monitor_id}/checks", response_model=CheckPage)
def list_checks(
    monitor_id: int,
    session: DbSession,
    limit: Annotated[int, Query(ge=1, le=_CHECK_PAGE_MAX)] = _CHECK_PAGE_DEFAULT,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> CheckPage:
    """Return recent checks for one monitor, newest first."""
    if session.get(Monitor, monitor_id) is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    total = session.scalar(
        select(func.count()).select_from(Check).where(Check.monitor_id == monitor_id)
    )
    rows = session.scalars(
        select(Check)
        .where(Check.monitor_id == monitor_id)
        .order_by(Check.checked_at.desc(), Check.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return CheckPage(
        monitor_id=monitor_id,
        limit=limit,
        offset=offset,
        total=int(total or 0),
        checks=[CheckRead.model_validate(row) for row in rows],
    )
