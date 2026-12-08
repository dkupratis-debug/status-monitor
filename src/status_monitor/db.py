"""Engine and request-scoped sessions."""

from collections.abc import Iterator

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from status_monitor.config import get_database_url

_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None


def get_engine() -> Engine:
    """Create the engine on first use so imports do not open a connection."""
    global _engine
    if _engine is None:
        _engine = create_engine(
            get_database_url(), pool_pre_ping=True, hide_parameters=True
        )
    return _engine


def get_session_factory() -> sessionmaker[Session]:
    global _session_factory
    if _session_factory is None:
        _session_factory = sessionmaker(bind=get_engine())
    return _session_factory


def get_session() -> Iterator[Session]:
    """Yield a session and close it when the request finishes.

    Routes that write call ``commit`` themselves. Closing without a commit
    rolls the transaction back. This milestone only reads.
    """
    session = get_session_factory()()
    try:
        yield session
    finally:
        session.close()
