"""Runtime settings read from the environment."""

from datetime import timedelta

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from status_monitor.ssrf import parse_host_allowlist

CHECK_PERIOD = timedelta(minutes=5)

_DEFAULT_DATABASE_URL = (
    "postgresql+psycopg://status:status@localhost:5432/status_monitor"
)

# Values published in this repository for local development and CI.
# They are not signing keys for a reachable service.
_PLACEHOLDER_SECRET_KEYS = frozenset(
    {
        "dev-only-change-me-not-a-real-secret",
        "ci-only-not-a-secret-do-not-reuse",
        "test-only-secret-not-for-production",
    }
)
_MIN_SECRET_KEY_LENGTH = 32


def normalize_database_url(url: str) -> str:
    """Rewrite a plain ``postgresql://`` URL so SQLAlchemy uses the psycopg 3 driver.

    A hosted URL is ``postgresql://user:pass@host/db?sslmode=require``. Only the
    scheme changes. ``sslmode`` stays in the query string, and the psycopg
    dialect passes it through as a connection argument.
    """
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url.removeprefix("postgresql://")
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url.removeprefix("postgres://")
    return url


class Settings(BaseSettings):
    """Settings loaded from the process environment.

    A ``.env`` file is not read here. Compose and the shell export the
    variables. The field ``database_url`` is the variable ``DATABASE_URL``.
    """

    model_config = SettingsConfigDict(extra="ignore")

    database_url: str = _DEFAULT_DATABASE_URL
    secret_key: str = ""
    app_env: str = ""
    port: str = "8000"
    cors_origins: str = "http://localhost:5173"
    monitor_host_allowlist: str = ""
    incident_failure_threshold: str = "2"
    access_token_expire_minutes: str = "30"
    demo_mode: str = ""
    admin_email: str = ""
    admin_password: str = ""
    run_checks_token: str = ""
    check_scheduler_enabled: bool | None = None
    trust_proxy: str = ""

    @field_validator("database_url")
    @classmethod
    def _use_psycopg_driver(cls, value: str) -> str:
        return normalize_database_url(value)


def get_settings() -> Settings:
    """Read settings from the environment at the moment of the call."""
    return Settings()


def get_database_url() -> str:
    """Return the SQLAlchemy URL for the application database."""
    return get_settings().database_url


def get_secret_key() -> str:
    """Return the signing key.

    There is no default. A missing key is a misconfiguration. Login tokens
    are signed with this value. Startup refuses a weak key so a process
    cannot boot with a published placeholder.
    """
    key = get_settings().secret_key.strip()
    if not key:
        raise RuntimeError("SECRET_KEY is not set")
    return key


def allows_placeholder_secret() -> bool:
    """Local development and the test suite may use the published placeholders."""
    return get_settings().app_env.strip().lower() in {"dev", "test"}


def validate_secret_key() -> None:
    """Refuse a placeholder or short signing key outside dev and test.

    The message does not include the key.
    """
    key = get_secret_key()
    if allows_placeholder_secret():
        return
    if key in _PLACEHOLDER_SECRET_KEYS:
        raise RuntimeError(
            "SECRET_KEY is a documented placeholder. "
            "Set a unique value of at least 32 characters, "
            "or set APP_ENV=dev or APP_ENV=test for a local run."
        )
    if len(key) < _MIN_SECRET_KEY_LENGTH:
        raise RuntimeError("SECRET_KEY must be at least 32 characters.")


def get_cors_origins() -> list[str]:
    """Return allowed browser origins. ``*`` is rejected.

    An unset variable allows the Vite dev server. An empty value allows none.
    The GitHub Pages origin is ``https://dkupratis-debug.github.io`` with no
    path. A wildcard is rejected.
    """
    raw = get_settings().cors_origins
    origins = [part.strip() for part in raw.split(",") if part.strip()]
    if any(origin == "*" for origin in origins):
        raise RuntimeError("CORS_ORIGINS must list explicit origins, not *")
    return origins


def get_monitor_host_allowlist() -> frozenset[str] | None:
    """Return hosts the checker may request, or ``None`` when unset.

    Unset and empty allow any host that passes the SSRF checks. Entries are
    exact hosts, compared without case or a trailing dot, not suffixes and
    not URLs. ``*`` is rejected.
    """
    return parse_host_allowlist(get_settings().monitor_host_allowlist)


def get_incident_failure_threshold() -> int:
    """Return how many trailing failed checks open an incident.

    Unset or blank uses 2. The value must be an integer of at least 1.
    """
    raw = get_settings().incident_failure_threshold.strip()
    if raw == "":
        raw = "2"
    try:
        threshold = int(raw)
    except ValueError as exc:
        raise RuntimeError("INCIDENT_FAILURE_THRESHOLD must be an integer") from exc
    if threshold < 1:
        raise RuntimeError("INCIDENT_FAILURE_THRESHOLD must be at least 1")
    return threshold


_TRUE_VALUES = frozenset({"1", "true", "yes", "on"})


def demo_mode() -> bool:
    """Return whether this process is the public demo.

    Unset, empty, and any other value leave demo mode off. Demo mode uses
    the documented fake admin and limits monitor changes.
    """
    return get_settings().demo_mode.strip().lower() in _TRUE_VALUES


def get_admin_email() -> str:
    """Return ADMIN_EMAIL, stripped and lowercased, or an empty string."""
    return get_settings().admin_email.strip().lower()


def get_admin_password() -> str:
    """Return ADMIN_PASSWORD. The value is not logged."""
    return get_settings().admin_password


def get_token_ttl_minutes() -> int:
    """Return how long an access token stays valid. Blank uses 30."""
    raw = get_settings().access_token_expire_minutes.strip()
    if raw == "":
        raw = "30"
    try:
        minutes = int(raw)
    except ValueError as exc:
        raise RuntimeError("ACCESS_TOKEN_EXPIRE_MINUTES must be an integer") from exc
    if minutes < 1:
        raise RuntimeError("ACCESS_TOKEN_EXPIRE_MINUTES must be at least 1")
    return minutes


def get_run_checks_token() -> str | None:
    """Return ``RUN_CHECKS_TOKEN``, or ``None`` when it is unset or blank.

    The value is not logged. A missing token makes ``POST /internal/run-checks``
    answer 503 instead of accepting a caller.
    """
    token = get_settings().run_checks_token.strip()
    if token == "":
        return None
    return token


def check_scheduler_enabled() -> bool:
    """Run automatically only for a configured, hosted demo by default."""
    enabled = get_settings().check_scheduler_enabled
    if enabled is None:
        enabled = demo_mode() and not allows_placeholder_secret()
    if not enabled or not get_run_checks_token():
        return False
    return not demo_mode() or bool(get_monitor_host_allowlist())


def trust_proxy() -> bool:
    """Return whether login limits may use the proxy's client address.

    Unset, empty, and any other value keep the socket peer. ``1``, ``true``,
    ``yes``, and ``on`` use the rightmost ``X-Forwarded-For`` entry, which is
    the address a single reverse proxy appended.
    """
    return get_settings().trust_proxy.strip().lower() in _TRUE_VALUES


def get_port() -> int:
    """Return the port Uvicorn should bind.

    A host can set ``PORT``. Local runs and Compose leave it unset and use 8000.
    """
    raw = get_settings().port.strip()
    if raw == "":
        raw = "8000"
    try:
        port = int(raw)
    except ValueError as exc:
        raise RuntimeError("PORT must be an integer") from exc
    if port < 1 or port > 65535:
        raise RuntimeError("PORT must be between 1 and 65535")
    return port
