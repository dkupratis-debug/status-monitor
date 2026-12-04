"""HTTP application for the status monitor.

Monitors, checks, and incidents are stored in PostgreSQL. The process
serves a health check, a read-only monitor list, and a public status
summary. Nothing here probes a URL.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from status_monitor import __version__
from status_monitor.config import get_cors_origins, validate_secret_key
from status_monitor.headers import SecurityHeadersMiddleware
from status_monitor.routes import router


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Reject a weak signing key before the process serves traffic."""
    validate_secret_key()
    yield


class HealthResponse(BaseModel):
    """Body of GET /health. ``status`` is ``ok`` when the process can serve."""

    status: Literal["ok"]


app = FastAPI(title="Status Monitor", version=__version__, lifespan=lifespan)

_cors_origins = get_cors_origins()
if _cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors_origins,
        allow_methods=["GET", "OPTIONS"],
        allow_headers=["Content-Type"],
    )

app.add_middleware(SecurityHeadersMiddleware)

app.include_router(router)


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    """Report that this process is up. This check does not touch the database."""
    return HealthResponse(status="ok")
