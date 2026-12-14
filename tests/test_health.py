"""API tests for GET /health. These tests do not use PostgreSQL."""

import pytest
from fastapi.testclient import TestClient

from status_monitor.main import app


def test_health_returns_ok() -> None:
    with TestClient(app) as client:
        response = client.get("/health")

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}


def test_security_headers_on_api_and_docs() -> None:
    with TestClient(app) as client:
        health = client.get("/health")
        docs = client.get("/docs")

    assert health.headers["strict-transport-security"] == "max-age=31536000"
    assert health.headers["x-content-type-options"] == "nosniff"
    assert health.headers["x-frame-options"] == "DENY"
    assert health.headers["referrer-policy"] == "no-referrer"
    assert "camera=()" in health.headers["permissions-policy"]
    assert health.headers["content-security-policy"] == (
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    )
    assert docs.headers["content-security-policy"] == (
        "default-src 'none'; "
        "script-src https://cdn.jsdelivr.net 'unsafe-inline'; "
        "style-src https://cdn.jsdelivr.net 'unsafe-inline'; "
        "img-src https://fastapi.tiangolo.com data:; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'none'"
    )


def test_lifespan_refuses_a_placeholder_key_outside_dev(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("SECRET_KEY", "dev-only-change-me-not-a-real-secret")
    with pytest.raises(RuntimeError, match="placeholder"):
        with TestClient(app) as client:
            client.get("/health")
