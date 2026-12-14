"""Read-only status and monitor routes.

The monitor configuration requires admin authentication. Monitor and
incident writes live on the admin router.
"""

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from status_monitor.db import get_session
from status_monitor.models import Check, Incident, Monitor
from status_monitor.schemas import (
    CheckPage,
    CheckRead,
    IncidentPage,
    IncidentRead,
    MonitorRead,
    OpenIncidentRead,
    StatusMonitorRead,
    StatusRead,
)
from status_monitor.security import CurrentAdmin
from status_monitor.status import list_status, public_host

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
            last_checked_at=item.last_checked_at,
            latency_ms=item.latency_ms,
            uptime_24h=item.uptime_24h,
            uptime_7d=item.uptime_7d,
            checks_24h=item.checks_24h,
            checks_7d=item.checks_7d,
            covered_slots_24h=item.covered_slots_24h,
            covered_slots_7d=item.covered_slots_7d,
            timeline_24h=item.timeline_24h,
            timeline_7d=item.timeline_7d,
            open_incident=(
                None
                if item.open_incident is None
                else OpenIncidentRead(
                    id=item.open_incident.id,
                    started_at=item.open_incident.started_at,
                )
            ),
        )
        for item in list_status(session, now=generated_at)
    ]
    return StatusRead(generated_at=generated_at, monitors=monitors)


def _incident_read(incident: Incident, monitor: Monitor) -> IncidentRead:
    return IncidentRead(
        id=incident.id,
        monitor_id=incident.monitor_id,
        monitor_name=monitor.name,
        host=public_host(monitor.url),
        started_at=incident.started_at,
        resolved_at=incident.resolved_at,
        notes=incident.notes,
        state="open" if incident.resolved_at is None else "resolved",
    )


@router.get("/incidents", response_model=IncidentPage)
def list_incidents(
    session: DbSession,
    state: Annotated[Literal["open", "resolved"] | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=_CHECK_PAGE_MAX)] = _CHECK_PAGE_DEFAULT,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> IncidentPage:
    """Return incidents, newest first.

    The stored error text is not included.
    """
    filters = []
    if state == "open":
        filters.append(Incident.resolved_at.is_(None))
    elif state == "resolved":
        filters.append(Incident.resolved_at.is_not(None))
    total = session.scalar(select(func.count()).select_from(Incident).where(*filters))
    rows = session.execute(
        select(Incident, Monitor)
        .join(Monitor, Monitor.id == Incident.monitor_id)
        .where(*filters)
        .order_by(Incident.started_at.desc(), Incident.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return IncidentPage(
        limit=limit,
        offset=offset,
        total=int(total or 0),
        incidents=[_incident_read(incident, monitor) for incident, monitor in rows],
    )


@router.get("/monitors", response_model=list[MonitorRead])
def list_monitors(
    response: Response, _admin: CurrentAdmin, session: DbSession
) -> list[Monitor]:
    """Return monitor configuration to admins, newest first."""
    response.headers["Cache-Control"] = "private, no-store"
    statement = select(Monitor).order_by(Monitor.created_at.desc(), Monitor.id.desc())
    return list(session.scalars(statement).all())


@router.get("/monitors/{monitor_id}/checks", response_model=CheckPage)
def list_checks(
    monitor_id: int,
    session: DbSession,
    limit: Annotated[int, Query(ge=1, le=_CHECK_PAGE_MAX)] = _CHECK_PAGE_DEFAULT,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> CheckPage:
    """Return public check history for one enabled monitor, newest first."""
    monitor = session.get(Monitor, monitor_id)
    if monitor is None or not monitor.enabled:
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
