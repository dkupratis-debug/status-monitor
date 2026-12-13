"""HTTP application for the status monitor.

Monitors, checks, and incidents are stored in PostgreSQL. The process
serves a health check, a public status summary, and admin changes.
``POST /internal/run-checks`` is the only route that probes a URL.
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from status_monitor import __version__
from status_monitor.admin_routes import router as admin_router
from status_monitor.auth import router as auth_router
from status_monitor.config import (
    check_scheduler_enabled,
    demo_mode,
    get_cors_origins,
    validate_secret_key,
)
from status_monitor.demo import DEMO_EMAIL, DEMO_MONITOR_CAP, DEMO_PASSWORD
from status_monitor.headers import SecurityHeadersMiddleware
from status_monitor.internal import router as internal_router
from status_monitor.routes import router
from status_monitor.scheduler import run_scheduler
from status_monitor.schemas import PublicConfig


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Start the optional timer after validation and drain it at shutdown."""
    validate_secret_key()
    if not check_scheduler_enabled():
        yield
        return
    stop = asyncio.Event()
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(run_scheduler(stop))
        try:
            yield
        finally:
            stop.set()


class HealthResponse(BaseModel):
    """Body of GET /health. ``status`` is ``ok`` when the process can serve."""

    status: Literal["ok"]


app = FastAPI(title="Status Monitor", version=__version__, lifespan=lifespan)

_cors_origins = get_cors_origins()
if _cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors_origins,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

app.add_middleware(SecurityHeadersMiddleware)

app.include_router(router)
app.include_router(auth_router)
app.include_router(admin_router)
app.include_router(internal_router)


@app.get("/config", response_model=PublicConfig)
def public_config() -> PublicConfig:
    """Return demo flags the browser may show. No real admin secret is included."""
    from status_monitor.config import get_monitor_host_allowlist

    if not demo_mode():
        return PublicConfig(
            demo_mode=False,
            demo_email=None,
            demo_password=None,
            monitor_cap=None,
            host_allowlist=[],
        )
    allowlist = get_monitor_host_allowlist()
    return PublicConfig(
        demo_mode=True,
        demo_email=DEMO_EMAIL,
        demo_password=DEMO_PASSWORD,
        monitor_cap=DEMO_MONITOR_CAP,
        host_allowlist=sorted(allowlist) if allowlist is not None else [],
    )


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    """Report that this process is up. This check does not touch the database."""
    return HealthResponse(status="ok")
