"""Settings that do not need a database."""

import pytest
from sqlalchemy import create_engine

from status_monitor.config import (
    get_cors_origins,
    get_database_url,
    get_port,
    get_secret_key,
    normalize_database_url,
    validate_secret_key,
)

_HOSTED = (
    "postgresql://demo:demo@ep-example.us-east-2.aws.neon.tech/neondb?sslmode=require"
)


def test_hosted_url_uses_psycopg_and_keeps_sslmode() -> None:
    normalized = normalize_database_url(_HOSTED)
    assert normalized == (
        "postgresql+psycopg://demo:demo@ep-example.us-east-2.aws.neon.tech/neondb"
        "?sslmode=require"
    )
    engine = create_engine(normalized)
    try:
        _args, kwargs = engine.dialect.create_connect_args(engine.url)
    finally:
        engine.dispose()
    assert kwargs["sslmode"] == "require"
    assert kwargs["host"] == "ep-example.us-east-2.aws.neon.tech"
    assert kwargs["dbname"] == "neondb"
    assert kwargs["user"] == "demo"


def test_postgres_scheme_is_rewritten() -> None:
    normalized = normalize_database_url(
        "postgres://status:status@localhost:5432/status_monitor"
    )
    assert normalized.startswith("postgresql+psycopg://")


def test_psycopg_url_is_unchanged() -> None:
    url = "postgresql+psycopg://status:status@localhost/status_monitor"
    assert normalize_database_url(url) == url


def test_settings_normalize_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(
        "DATABASE_URL",
        "postgresql://status:status@localhost:5432/status_monitor",
    )
    assert get_database_url() == (
        "postgresql+psycopg://status:status@localhost:5432/status_monitor"
    )


def test_port_defaults_to_8000(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PORT", raising=False)
    assert get_port() == 8000


def test_port_reads_host_value(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORT", "10000")
    assert get_port() == 10000


def test_port_rejects_words(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORT", "http")
    with pytest.raises(RuntimeError, match="integer"):
        get_port()


def test_port_rejects_out_of_range(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORT", "0")
    with pytest.raises(RuntimeError, match="between 1 and 65535"):
        get_port()


def test_empty_port_uses_8000(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORT", "  ")
    assert get_port() == 8000


def test_missing_secret_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SECRET_KEY", "   ")
    with pytest.raises(RuntimeError, match="not set"):
        get_secret_key()


def test_weak_secret_key_is_refused_outside_dev_and_test(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("SECRET_KEY", "short-key")
    with pytest.raises(RuntimeError, match="32 characters"):
        validate_secret_key()

    monkeypatch.setenv("SECRET_KEY", "dev-only-change-me-not-a-real-secret")
    with pytest.raises(RuntimeError, match="placeholder"):
        validate_secret_key()

    monkeypatch.setenv("SECRET_KEY", "ci-only-not-a-secret-do-not-reuse")
    with pytest.raises(RuntimeError, match="placeholder"):
        validate_secret_key()

    monkeypatch.setenv("SECRET_KEY", "x" * 32)
    validate_secret_key()

    monkeypatch.setenv("APP_ENV", "dev")
    monkeypatch.setenv("SECRET_KEY", "dev-only-change-me-not-a-real-secret")
    validate_secret_key()
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("SECRET_KEY", "short-key")
    validate_secret_key()


def test_default_origin_is_the_vite_dev_server(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    assert get_cors_origins() == ["http://localhost:5173"]


def test_origins_are_split_and_trimmed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:8080, http://localhost:5173")
    assert get_cors_origins() == ["http://localhost:8080", "http://localhost:5173"]


def test_wildcard_origin_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "*")
    with pytest.raises(RuntimeError, match="not \\*"):
        get_cors_origins()


def test_pages_origin_is_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(
        "CORS_ORIGINS",
        "https://dkupratis-debug.github.io",
    )
    assert get_cors_origins() == ["https://dkupratis-debug.github.io"]


def test_empty_origins_allow_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "")
    assert get_cors_origins() == []
