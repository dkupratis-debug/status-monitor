"""Authenticated monitor and incident changes."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from status_monitor.config import demo_mode, get_monitor_host_allowlist
from status_monitor.demo import DEMO_CAP_LOCK_KEY, DEMO_MONITOR_CAP
from status_monitor.models import Incident, Monitor
from status_monitor.schemas import IncidentRead, MonitorRead
from status_monitor.security import CurrentAdmin, DbSession
from status_monitor.ssrf import URLRejected, has_url_controls, validate_url
from status_monitor.status import public_host

router = APIRouter(tags=["admin"])


def _url_without_controls(value: object) -> object:
    # Run before Pydantic strips whitespace; tabs/newlines must not disappear.
    if isinstance(value, str) and has_url_controls(value):
        raise ValueError("URL contains control characters")
    return value


MonitorURL = Annotated[str, BeforeValidator(_url_without_controls)]


class MonitorCreate(BaseModel):
    """Fields for a new monitor. The URL is checked before it is stored."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=200)
    url: MonitorURL = Field(min_length=1, max_length=2048)
    enabled: bool = True
    interval_seconds: int = Field(default=300, gt=0, le=86400)


class MonitorUpdate(BaseModel):
    """Partial update. Omitted fields stay as they are."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str | None = Field(default=None, min_length=1, max_length=200)
    url: MonitorURL | None = Field(default=None, min_length=1, max_length=2048)
    enabled: bool | None = None
    interval_seconds: int | None = Field(default=None, gt=0, le=86400)

    @model_validator(mode="before")
    @classmethod
    def reject_explicit_null(cls, value: object) -> object:
        """Omitting a field is valid; clearing a required column is not."""
        if isinstance(value, dict):
            for field in ("name", "url", "enabled", "interval_seconds"):
                if field in value and value[field] is None:
                    raise ValueError(f"{field} cannot be null")
        return value


class IncidentUpdate(BaseModel):
    """Notes and an optional manual resolve. The check error is not editable."""

    model_config = ConfigDict(extra="forbid")

    notes: str | None = Field(default=None, max_length=2000)
    resolve: bool = False


def _check_url(url: str) -> None:
    allowlist = get_monitor_host_allowlist()
    if demo_mode() and allowlist is None:
        raise HTTPException(
            status_code=403,
            detail="DEMO_MODE requires MONITOR_HOST_ALLOWLIST",
        )
    try:
        validate_url(url, allowlist=allowlist)
    except URLRejected as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def reserve_demo_slot(session: Session) -> None:
    """Hold the demo cap lock, then reject the create when the table is full.

    The lock lasts until this transaction ends. A second create waits and
    then counts the row the first one committed, so parallel requests cannot
    all pass a count that is still under the cap.
    """
    session.execute(
        text("SELECT pg_advisory_xact_lock(:key)"),
        {"key": DEMO_CAP_LOCK_KEY},
    )
    count = session.scalar(select(func.count()).select_from(Monitor)) or 0
    if count >= DEMO_MONITOR_CAP:
        raise HTTPException(
            status_code=403,
            detail=f"DEMO_MODE holds at most {DEMO_MONITOR_CAP} monitors",
        )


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


@router.post("/monitors", response_model=MonitorRead, status_code=201)
def create_monitor(
    body: MonitorCreate,
    _admin: CurrentAdmin,
    session: DbSession,
) -> Monitor:
    """Create a monitor after the SSRF checks accept its URL."""
    _check_url(body.url)
    if demo_mode():
        reserve_demo_slot(session)
    monitor = Monitor(
        name=body.name,
        url=body.url,
        enabled=body.enabled,
        interval_seconds=body.interval_seconds,
        seeded=False,
    )
    session.add(monitor)
    session.commit()
    session.refresh(monitor)
    return monitor


@router.patch("/monitors/{monitor_id}", response_model=MonitorRead)
def update_monitor(
    monitor_id: int,
    body: MonitorUpdate,
    _admin: CurrentAdmin,
    session: DbSession,
) -> Monitor:
    """Update a monitor. Demo mode refuses URL changes on seeded rows."""
    monitor = session.get(Monitor, monitor_id)
    if monitor is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    changes = body.model_dump(exclude_unset=True)
    if demo_mode() and monitor.seeded and "url" in changes:
        raise HTTPException(
            status_code=403,
            detail="DEMO_MODE does not change the URL of a seeded monitor",
        )
    if "url" in changes and changes["url"] != monitor.url:
        _check_url(changes["url"])
    for field, value in changes.items():
        setattr(monitor, field, value)
    session.commit()
    session.refresh(monitor)
    return monitor


@router.delete("/monitors/{monitor_id}", status_code=204)
def delete_monitor(
    monitor_id: int,
    _admin: CurrentAdmin,
    session: DbSession,
) -> None:
    """Delete a monitor. Demo mode refuses to delete a seeded row."""
    monitor = session.get(Monitor, monitor_id)
    if monitor is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    if demo_mode() and monitor.seeded:
        raise HTTPException(
            status_code=403,
            detail="DEMO_MODE does not delete a seeded monitor",
        )
    session.delete(monitor)
    session.commit()


@router.patch("/incidents/{incident_id}", response_model=IncidentRead)
def update_incident(
    incident_id: int,
    body: IncidentUpdate,
    _admin: CurrentAdmin,
    session: DbSession,
) -> IncidentRead:
    """Set notes and optionally mark the incident resolved."""
    incident = session.get(Incident, incident_id)
    if incident is None:
        raise HTTPException(status_code=404, detail="Incident not found")
    if "notes" in body.model_fields_set:
        incident.notes = body.notes
    if body.resolve and incident.resolved_at is None:
        incident.resolved_at = datetime.now(UTC)
    session.commit()
    session.refresh(incident)
    monitor = session.get(Monitor, incident.monitor_id)
    if monitor is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    return _incident_read(incident, monitor)
