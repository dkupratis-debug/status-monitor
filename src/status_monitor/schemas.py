"""Response bodies."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict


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
    created_at: datetime


class StatusMonitorRead(BaseModel):
    """One enabled monitor on the public status page."""

    id: int
    name: str
    host: str | None
    state: Literal["up", "down", "unknown"]
    latency_ms: int | None
    uptime_24h: float | None
    uptime_7d: float | None


class StatusRead(BaseModel):
    """Body of GET /status."""

    generated_at: datetime
    monitors: list[StatusMonitorRead]


class CheckRead(BaseModel):
    """One stored probe. The monitor URL is not included."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    checked_at: datetime
    ok: bool
    status_code: int | None
    latency_ms: int | None
    error: str | None


class CheckPage(BaseModel):
    """A page of checks, newest first."""

    monitor_id: int
    limit: int
    offset: int
    total: int
    checks: list[CheckRead]
