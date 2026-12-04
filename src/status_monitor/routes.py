"""Read-only monitor routes.

Creating and updating monitors waits for a later milestone. This router
does not expose those methods.
"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from status_monitor.db import get_session
from status_monitor.models import Monitor
from status_monitor.schemas import MonitorRead

router = APIRouter(tags=["monitors"])

DbSession = Annotated[Session, Depends(get_session)]


@router.get("/monitors", response_model=list[MonitorRead])
def list_monitors(session: DbSession) -> list[Monitor]:
    """Return every monitor, newest first.

    The table is empty until rows are inserted. This route does not create any.
    """
    statement = select(Monitor).order_by(Monitor.created_at.desc(), Monitor.id.desc())
    return list(session.scalars(statement).all())
