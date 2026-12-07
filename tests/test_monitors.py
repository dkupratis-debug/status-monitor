"""API tests for the read-only monitor list.

Requests go through the test database ``status_monitor_test``, not the
database named in ``DATABASE_URL``.
"""

import os
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, inspect, select
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from status_monitor.config import normalize_database_url
from status_monitor.main import app
from status_monitor.models import Check, Incident, Monitor, User
from status_monitor.security import create_access_token, hash_password

pytestmark = pytest.mark.uses_database


@pytest.fixture
def client(_isolate_monitor_tests: None) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def admin_headers(engine: Engine, client: TestClient) -> dict[str, str]:
    email = "monitor-list-admin@example.com"
    with Session(engine) as session:
        session.add(
            User(email=email, hashed_password=hash_password("list-test-password"))
        )
        session.commit()
    return {"Authorization": f"Bearer {create_access_token(email)}"}


def test_monitor_tests_use_a_separate_database(engine: Engine) -> None:
    configured = os.environ.get("DATABASE_URL")
    assert configured is not None
    application_database = make_url(normalize_database_url(configured)).database
    assert engine.url.database == "status_monitor_test"
    assert application_database != "status_monitor_test"


def _use_test_database(engine: Engine) -> tuple[str | None, Config]:
    previous = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = engine.url.render_as_string(hide_password=False)
    return previous, Config("alembic.ini")


def _restore_database_url(previous: str | None) -> None:
    if previous is None:
        os.environ.pop("DATABASE_URL", None)
    else:
        os.environ["DATABASE_URL"] = previous


def test_migration_creates_the_tables(engine: Engine) -> None:
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    assert {"monitors", "checks", "incidents", "users"} <= tables

    monitors = {column["name"] for column in inspector.get_columns("monitors")}
    checks = {column["name"] for column in inspector.get_columns("checks")}
    incidents = {column["name"] for column in inspector.get_columns("incidents")}
    users = {column["name"] for column in inspector.get_columns("users")}
    assert monitors == {
        "id",
        "name",
        "url",
        "enabled",
        "interval_seconds",
        "seeded",
        "created_at",
    }
    assert checks == {
        "id",
        "monitor_id",
        "checked_at",
        "ok",
        "status_code",
        "latency_ms",
        "error",
    }
    assert incidents == {
        "id",
        "monitor_id",
        "started_at",
        "resolved_at",
        "last_error",
        "notes",
    }
    assert users == {"id", "email", "hashed_password", "created_at"}


def test_models_match_the_migration(engine: Engine) -> None:
    previous, config = _use_test_database(engine)
    try:
        command.check(config)
        command.downgrade(config, "base")
        inspector = inspect(engine)
        assert "monitors" not in inspector.get_table_names()
        command.upgrade(config, "head")
        command.check(config)
    finally:
        command.upgrade(config, "head")
        _restore_database_url(previous)


def test_list_monitors_is_empty(
    client: TestClient, admin_headers: dict[str, str]
) -> None:
    response = client.get("/monitors", headers=admin_headers)

    assert response.status_code == 200
    assert response.json() == []


def test_list_monitors_returns_rows_newest_first(
    client: TestClient, engine: Engine, admin_headers: dict[str, str]
) -> None:
    older = datetime.now(UTC) - timedelta(minutes=5)
    newer = datetime.now(UTC)
    with Session(engine) as session:
        session.add_all(
            [
                Monitor(
                    name="Older",
                    url="https://example.com/older",
                    enabled=False,
                    interval_seconds=60,
                    created_at=older,
                ),
                Monitor(
                    name="Newer",
                    url="https://example.com/newer",
                    enabled=True,
                    interval_seconds=300,
                    created_at=newer,
                ),
            ]
        )
        session.commit()

    response = client.get("/monitors", headers=admin_headers)

    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    body = response.json()
    assert [row["name"] for row in body] == ["Newer", "Older"]
    assert set(body[0]) == {
        "id",
        "name",
        "url",
        "enabled",
        "interval_seconds",
        "seeded",
        "created_at",
    }
    assert body[0]["seeded"] is False
    assert body[0]["url"] == "https://example.com/newer"
    assert body[0]["enabled"] is True
    assert body[0]["interval_seconds"] == 300
    assert body[1]["enabled"] is False
    assert body[0]["created_at"]
    assert body[1]["created_at"] < body[0]["created_at"]


def test_post_monitors_requires_a_token(client: TestClient, engine: Engine) -> None:
    response = client.post(
        "/monitors",
        json={"name": "API", "url": "https://example.com/health"},
    )

    assert response.status_code == 401
    with Session(engine) as session:
        count = session.scalar(select(func.count()).select_from(Monitor))
    assert count == 0


def test_interval_seconds_must_be_positive(engine: Engine) -> None:
    with pytest.raises(IntegrityError):
        with Session(engine) as session:
            session.add(
                Monitor(
                    name="API",
                    url="https://example.com/health",
                    interval_seconds=0,
                )
            )
            session.commit()


def test_deleting_a_monitor_deletes_checks_and_incidents(engine: Engine) -> None:
    with Session(engine) as session:
        monitor = Monitor(name="API", url="https://example.com/health")
        session.add(monitor)
        session.flush()
        session.add(
            Check(
                monitor_id=monitor.id,
                ok=False,
                error="connection timed out",
            )
        )
        session.add(
            Incident(
                monitor_id=monitor.id,
                last_error="connection timed out",
            )
        )
        session.commit()
        monitor_id = monitor.id

    with Session(engine) as session:
        session.execute(delete(Monitor).where(Monitor.id == monitor_id))
        session.commit()
        checks = session.scalar(select(func.count()).select_from(Check))
        incidents = session.scalar(select(func.count()).select_from(Incident))

    assert checks == 0
    assert incidents == 0
