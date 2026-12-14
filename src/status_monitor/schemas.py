"""Response bodies."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from status_monitor.timeline import TimelineBlock


class MonitorRead(BaseModel):
    """A monitor as stored. Check history is not included.

    ``url`` is the stored target. The public status page uses ``GET /status``,
    which returns only the host.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    url: str
    enabled: bool
    interval_seconds: int
    seeded: bool
    created_at: datetime


class OpenIncidentRead(BaseModel):
    """An open incident on the status page. The stored error is omitted."""

    id: int
    started_at: datetime


class StatusMonitorRead(BaseModel):
    """One enabled monitor on the public status page."""

    id: int
    name: str
    host: str | None
    state: Literal["up", "down", "unknown"]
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
    open_incident: OpenIncidentRead | None


class StatusRead(BaseModel):
    """Body of GET /status."""

    generated_at: datetime
    monitors: list[StatusMonitorRead]


class CheckRead(BaseModel):
    """The fields of one stored probe shown in public history."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    checked_at: datetime
    ok: bool
    status_code: int | None
    latency_ms: int | None


class IncidentRead(BaseModel):
    """A public incident. ``last_error`` is not included."""

    id: int
    monitor_id: int
    monitor_name: str
    host: str | None
    started_at: datetime
    resolved_at: datetime | None
    notes: str | None
    state: Literal["open", "resolved"]


class IncidentPage(BaseModel):
    """A page of incidents, newest first."""

    limit: int
    offset: int
    total: int
    incidents: list[IncidentRead]


class RunChecksSummary(BaseModel):
    """Counts from one ``run_checks`` pass. No URL or error text."""

    checked: int
    ok: int
    failed: int


class PublicConfig(BaseModel):
    """Non-secret settings the browser may show.

    Demo credentials are the published fake account. They are null when
    demo mode is off. The real admin password is never included.
    """

    demo_mode: bool
    demo_email: str | None
    demo_password: str | None
    monitor_cap: int | None
    host_allowlist: list[str]


class CheckPage(BaseModel):
    """A page of checks, newest first."""

    monitor_id: int
    limit: int
    offset: int
    total: int
    checks: list[CheckRead]
