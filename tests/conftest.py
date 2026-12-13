"""Database setup for the status monitor API tests.

The health and settings tests do not use these fixtures and do not need
PostgreSQL. Monitor tests use a separate database, ``status_monitor_test``,
and never delete rows from the application's database.
"""

import os
from collections.abc import Iterator

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, delete, text
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.orm import Session, sessionmaker

from status_monitor.config import normalize_database_url
from status_monitor.db import get_session
from status_monitor.main import app
from status_monitor.models import Check, Incident, Monitor, User
from status_monitor.rate_limit import login_limiter

# The suite uses the published placeholder key. A non-dev process refuses it.
# Set before any test runs. Importing the app does not read the key.
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("SECRET_KEY", "test-only-secret-not-for-production")

TEST_DATABASE = "status_monitor_test"


def _database_url(database: str) -> str:
    configured = os.environ.get("DATABASE_URL")
    if not configured:
        pytest.fail(
            "DATABASE_URL is not set. Start PostgreSQL and export "
            "DATABASE_URL=postgresql://status:status@localhost:5432/status_monitor"
        )
    url = make_url(normalize_database_url(configured)).set(database=database)
    return url.render_as_string(hide_password=False)


def _ensure_test_database() -> None:
    admin = create_engine(
        _database_url("postgres"),
        isolation_level="AUTOCOMMIT",
        pool_pre_ping=True,
    )
    try:
        with admin.connect() as connection:
            exists = connection.execute(
                text("SELECT 1 FROM pg_database WHERE datname = :name"),
                {"name": TEST_DATABASE},
            ).scalar()
            if exists is None:
                connection.execute(text(f'CREATE DATABASE "{TEST_DATABASE}"'))
    finally:
        admin.dispose()


@pytest.fixture(scope="session")
def engine() -> Iterator[Engine]:
    """Migrate ``status_monitor_test`` and yield an engine bound to it."""
    os.environ.setdefault("SECRET_KEY", "test-only-secret-not-for-production")
    _ensure_test_database()
    test_url = _database_url(TEST_DATABASE)
    previous = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = test_url
    try:
        command.upgrade(Config("alembic.ini"), "head")
    finally:
        if previous is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = previous
    test_engine = create_engine(test_url, pool_pre_ping=True)
    if test_engine.url.database != TEST_DATABASE:
        test_engine.dispose()
        raise RuntimeError(f"test engine is not using {TEST_DATABASE}")
    try:
        yield test_engine
    finally:
        test_engine.dispose()


@pytest.fixture(autouse=True)
def _reset_login_limiter() -> Iterator[None]:
    """Each test starts with an empty login window."""
    login_limiter.reset()
    yield
    login_limiter.reset()


@pytest.fixture(autouse=True)
def _isolate_monitor_tests(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> Iterator[None]:
    """Point the app at the test database and clear it before each test."""
    # Only timer tests opt in, with a test session factory or a fake worker.
    monkeypatch.setenv("CHECK_SCHEDULER_ENABLED", "false")
    if request.node.get_closest_marker("uses_database") is None:
        yield
        return

    test_engine = request.getfixturevalue("engine")
    if test_engine.url.database != TEST_DATABASE:
        raise RuntimeError("refusing to reset a database other than the test database")

    with Session(test_engine) as session:
        session.execute(delete(Check))
        session.execute(delete(Incident))
        session.execute(delete(Monitor))
        session.execute(delete(User))
        session.commit()

    factory = sessionmaker(bind=test_engine)

    def get_test_session() -> Iterator[Session]:
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_session] = get_test_session
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_session, None)
