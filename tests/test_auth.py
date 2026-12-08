"""Admin login, tokens, and demo-mode limits."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from status_monitor.admin_routes import reserve_demo_slot
from status_monitor.config import get_secret_key
from status_monitor.demo import (
    DEMO_CAP_LOCK_KEY,
    DEMO_EMAIL,
    DEMO_MONITOR_CAP,
    DEMO_PASSWORD,
)
from status_monitor.main import app
from status_monitor.models import Incident, Monitor, User
from status_monitor.security import hash_password, verify_password
from status_monitor.seed import ensure_demo_monitors, ensure_user, seed

ADMIN_EMAIL = "admin@example.com"
ADMIN_PASSWORD = "test-admin-password"


def test_password_hash_is_argon2id_and_checks_the_password() -> None:
    hashed = hash_password(ADMIN_PASSWORD)
    assert hashed.startswith("$argon2id$")
    assert hashed != ADMIN_PASSWORD
    assert verify_password(ADMIN_PASSWORD, hashed) is True
    assert verify_password("wrong-password", hashed) is False
    assert verify_password(ADMIN_PASSWORD, None) is False


@pytest.fixture
def client(_isolate_monitor_tests: None) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


def _admin(session: Session) -> None:
    session.add(User(email=ADMIN_EMAIL, hashed_password=hash_password(ADMIN_PASSWORD)))
    session.commit()


def _login(client: TestClient, password: str = ADMIN_PASSWORD) -> str:
    response = client.post(
        "/auth/login",
        json={"email": ADMIN_EMAIL, "password": password},
    )
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Pragma"] == "no-cache"
    body = response.json()
    assert body["token_type"] == "bearer"
    assert body["expires_in"] == 30 * 60
    return str(body["access_token"])


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.uses_database
def test_login_success_and_same_error_for_bad_credentials(
    client: TestClient, engine: object
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        _admin(session)
    token = _login(client)
    payload = jwt.decode(token, get_secret_key(), algorithms=["HS256"])
    assert payload["sub"] == ADMIN_EMAIL
    assert "exp" in payload

    unknown = client.post(
        "/auth/login",
        json={"email": "missing@example.com", "password": ADMIN_PASSWORD},
    )
    wrong = client.post(
        "/auth/login",
        json={"email": ADMIN_EMAIL, "password": "not-the-password"},
    )
    assert unknown.status_code == 401
    assert wrong.status_code == 401
    assert unknown.json()["detail"] == wrong.json()["detail"]
    assert unknown.json()["detail"] == "Incorrect email or password"


@pytest.mark.uses_database
def test_unknown_email_still_runs_password_verification(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[str | None] = []

    def spy(password: str, hashed: str | None) -> bool:
        seen.append(hashed)
        return verify_password(password, hashed)

    monkeypatch.setattr("status_monitor.auth.verify_password", spy)
    response = client.post(
        "/auth/login",
        json={"email": "missing@example.com", "password": "whatever-password"},
    )
    assert response.status_code == 401
    assert seen == [None]


@pytest.mark.uses_database
def test_login_is_rate_limited(client: TestClient, engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        _admin(session)
    for _ in range(10):
        assert (
            client.post(
                "/auth/login",
                json={"email": ADMIN_EMAIL, "password": "not-the-password"},
            ).status_code
            == 401
        )
    blocked = client.post(
        "/auth/login",
        json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD},
    )
    assert blocked.status_code == 429
    assert blocked.headers["retry-after"]


@pytest.mark.uses_database
def test_expired_and_invalid_tokens_are_rejected(
    client: TestClient, engine: object
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as session:
        _admin(session)
        session.add(
            Monitor(name="API", url="https://example.com/", interval_seconds=60)
        )
        session.commit()
    expired = jwt.encode(
        {"sub": ADMIN_EMAIL, "exp": datetime.now(UTC) - timedelta(minutes=1)},
        get_secret_key(),
        algorithm="HS256",
    )
    expired_response = client.post(
        "/monitors",
        headers=_auth(expired),
        json={"name": "New", "url": "https://example.com/new"},
    )
    invalid = client.post(
        "/monitors",
        headers=_auth("not-a-token"),
        json={"name": "New", "url": "https://example.com/new"},
    )
    assert expired_response.status_code == 401
    assert expired_response.json()["detail"] == "Token has expired"
    assert invalid.status_code == 401


@pytest.mark.uses_database
def test_admin_routes_require_a_token(
    client: TestClient, engine: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    monkeypatch.setattr(
        "status_monitor.ssrf.resolve_host",
        lambda host, port: ["8.8.8.8"],
    )
    with Session(engine) as session:
        monitor = Monitor(name="API", url="https://example.com/")
        incident = Incident(monitor_id=1, started_at=datetime.now(UTC))
        session.add(monitor)
        session.flush()
        incident.monitor_id = monitor.id
        session.add(incident)
        session.commit()
        monitor_id = monitor.id
        incident_id = incident.id
    calls = [
        ("get", "/monitors", None),
        ("post", "/monitors", {"name": "Other", "url": "https://example.org/"}),
        ("patch", f"/monitors/{monitor_id}", {"enabled": False}),
        ("delete", f"/monitors/{monitor_id}", None),
        ("patch", f"/incidents/{incident_id}", {"notes": "note", "resolve": True}),
    ]
    for method, path, body in calls:
        response = client.request(method, path, json=body)
        assert response.status_code == 401, path


@pytest.mark.uses_database
def test_admin_can_manage_monitors_and_incidents(
    client: TestClient, engine: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    monkeypatch.setattr(
        "status_monitor.ssrf.resolve_host",
        lambda host, port: ["8.8.8.8"],
    )
    with Session(engine) as session:
        _admin(session)
        monitor = Monitor(name="API", url="https://example.com/")
        session.add(monitor)
        session.flush()
        incident = Incident(monitor_id=monitor.id, started_at=datetime.now(UTC))
        session.add(incident)
        session.commit()
        monitor_id = monitor.id
        incident_id = incident.id
    token = _login(client)
    headers = _auth(token)
    created = client.post(
        "/monitors",
        headers=headers,
        json={
            "name": "Docs",
            "url": "https://example.org/docs",
            "interval_seconds": 60,
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["url"] == "https://example.org/docs"
    blocked = client.post(
        "/monitors",
        headers=headers,
        json={"name": "Local", "url": "http://127.0.0.1/"},
    )
    assert blocked.status_code == 400
    updated = client.patch(
        f"/monitors/{monitor_id}",
        headers=headers,
        json={"enabled": False},
    )
    assert updated.status_code == 200
    assert updated.json()["enabled"] is False
    noted = client.patch(
        f"/incidents/{incident_id}",
        headers=headers,
        json={"notes": "Checked with the customer.", "resolve": True},
    )
    assert noted.status_code == 200, noted.text
    assert noted.json()["notes"] == "Checked with the customer."
    assert noted.json()["state"] == "resolved"
    assert "last_error" not in noted.json()
    deleted = client.delete(f"/monitors/{created.json()['id']}", headers=headers)
    assert deleted.status_code == 204


@pytest.mark.uses_database
def test_demo_mode_limits(
    client: TestClient, engine: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setenv("MONITOR_HOST_ALLOWLIST", "example.com,example.org")
    monkeypatch.setattr(
        "status_monitor.ssrf.resolve_host",
        lambda host, port: ["8.8.8.8"],
    )
    with Session(engine) as session:
        ensure_user(session, DEMO_EMAIL, DEMO_PASSWORD, reset=True)
        ensure_demo_monitors(session)
        session.commit()
        seeded_row = session.scalar(select(Monitor).where(Monitor.seeded.is_(True)))
        assert seeded_row is not None
        seeded_id = seeded_row.id
    login = client.post(
        "/auth/login",
        json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD},
    )
    assert login.status_code == 200, login.text
    headers = _auth(login.json()["access_token"])
    off_list = client.post(
        "/monitors",
        headers=headers,
        json={"name": "Other", "url": "https://example.net/"},
    )
    assert off_list.status_code == 400
    changed = client.patch(
        f"/monitors/{seeded_id}",
        headers=headers,
        json={"url": "https://example.com/other"},
    )
    assert changed.status_code == 403
    removed = client.delete(f"/monitors/{seeded_id}", headers=headers)
    assert removed.status_code == 403
    config = client.get("/config")
    assert config.status_code == 200
    assert config.json()["demo_mode"] is True
    assert config.json()["demo_email"] == DEMO_EMAIL
    assert config.json()["demo_password"] == DEMO_PASSWORD
    assert config.json()["monitor_cap"] == DEMO_MONITOR_CAP
    assert "ADMIN_PASSWORD" not in config.text

    with Session(engine) as session:
        for index in range(DEMO_MONITOR_CAP):
            session.add(
                Monitor(
                    name=f"Extra {index}",
                    url=f"https://extra{index}.example/",
                    seeded=False,
                )
            )
        session.commit()
    capped = client.post(
        "/monitors",
        headers=headers,
        json={"name": "One more", "url": "https://example.com/more"},
    )
    assert capped.status_code == 403


@pytest.mark.uses_database
def test_seed_keeps_an_existing_admin_and_resets_the_demo_password(
    engine: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    monkeypatch.setenv("ADMIN_EMAIL", "owner@example.com")
    monkeypatch.setenv("ADMIN_PASSWORD", "owner-password")
    monkeypatch.setenv("DEMO_MODE", "true")
    with Session(engine) as session:
        seed(session)
        owner = session.scalar(select(User).where(User.email == "owner@example.com"))
        demo = session.scalar(select(User).where(User.email == DEMO_EMAIL))
        assert owner is not None and demo is not None
        owner_hash = owner.hashed_password
    monkeypatch.setenv("ADMIN_PASSWORD", "a-different-password")
    with Session(engine) as session:
        seed(session)
        owner = session.scalar(select(User).where(User.email == "owner@example.com"))
        demo = session.scalar(select(User).where(User.email == DEMO_EMAIL))
        monitors = session.scalars(
            select(Monitor).where(Monitor.seeded.is_(True))
        ).all()
    assert owner is not None and demo is not None
    assert owner.hashed_password == owner_hash
    assert verify_password(DEMO_PASSWORD, demo.hashed_password) is True
    assert len(monitors) == 3


@pytest.mark.uses_database
def test_demo_seed_skips_monitors_when_any_exist(
    engine: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    monkeypatch.setenv("DEMO_MODE", "true")
    with Session(engine) as session:
        session.add(Monitor(name="Mine", url="https://example.com/mine"))
        session.commit()
    with Session(engine) as session:
        seed(session)
        rows = session.scalars(select(Monitor)).all()
    assert len(rows) == 1
    assert rows[0].name == "Mine"
    assert rows[0].seeded is False


@pytest.mark.uses_database
def test_demo_cap_lock_blocks_a_second_create(engine: object) -> None:
    from sqlalchemy.engine import Engine

    assert isinstance(engine, Engine)
    with Session(engine) as first:
        first.execute(
            text("SELECT pg_advisory_xact_lock(:key)"),
            {"key": DEMO_CAP_LOCK_KEY},
        )
        with Session(engine) as second:
            second.execute(text("SET lock_timeout = '300ms'"))
            with pytest.raises(OperationalError):
                reserve_demo_slot(second)


def test_config_hides_demo_credentials_when_demo_mode_is_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("DEMO_MODE", raising=False)
    with TestClient(app) as client:
        body = client.get("/config").json()
    assert body["demo_mode"] is False
    assert body["demo_email"] is None
    assert body["demo_password"] is None
