# status-monitor

[![CI](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/dkupratis-debug/status-monitor)](LICENSE)

A small status page and uptime monitor. The API stores monitors, check results, and incidents in PostgreSQL. Later milestones serve a public page and schedule the checks.

**Status: in progress.** The library can probe an enabled monitor and store the result. It does not serve a status page, open incidents, authenticate callers, or run on a schedule. No HTTP route starts a check.

## What works now

- `GET /health` reports that the process is up. It does not touch the database.
- `GET /monitors` lists every monitor, newest first. The list is empty until rows exist. No route creates or updates a monitor.
- Alembic creates `monitors`, `checks`, and `incidents`. `run_checks` inserts a Check for each enabled monitor. Nothing writes an incident.
- `SECRET_KEY` is required. Outside `APP_ENV=dev` and `APP_ENV=test`, a published placeholder or a key shorter than 32 characters stops the process. This milestone does not sign tokens with that key.
- `DATABASE_URL` may use a `postgresql://` or `postgres://` scheme. The app rewrites it to the psycopg 3 driver and leaves query parameters such as `sslmode` in place.

`GET /monitors` is not authenticated. Do not expose this process on a shared network. Authentication is a later milestone.

## Checks

`status_monitor.checker.run_checks` GETs each enabled monitor with httpx and commits one `checks` row: `ok`, `status_code`, `latency_ms`, and `error`. A final status from 200 through 299 is `ok`. Anything else is a failed check, including a rejected URL. `interval_seconds` is stored and not applied. Disabled monitors are skipped. The API process does not call this function.

Only `http` and `https` are requested. Userinfo in the URL is rejected. DNS is resolved first, and the host is rejected when any returned address is loopback, private, link-local, multicast, reserved, unspecified, the shared range `100.64.0.0/10`, or a cloud metadata address (`169.254.169.254`, `fd00:ec2::254`). IPv4-mapped IPv6 is judged as the embedded IPv4 address. Automatic redirects are off. The checker follows at most five redirects itself and runs the same checks on every hop.

The TCP connection uses an address from that lookup, not a second resolution of the name. The Host header stays the original host. HTTPS also sets `sni_hostname` to that host, which httpcore uses as the TLS server name, and certificate verification stays on. `HTTP_PROXY` and `HTTPS_PROXY` are ignored so a proxy cannot resolve the name instead. An HTTPS check of a bare IP fails unless the certificate matches that IP.

`MONITOR_HOST_ALLOWLIST` is optional. Unset or empty does not add a host restriction. A comma-separated list allows only those exact hosts, compared without case or a trailing dot. It is not a suffix list. `*` is rejected.

After a monitor row exists, a local interpreter can run the checks. This contacts the URL.

```bash
python - <<'PY'
from status_monitor.checker import run_checks
from status_monitor.db import get_session_factory

with get_session_factory()() as session:
    for row in run_checks(session):
        print(row.monitor_id, row.ok, row.status_code, row.latency_ms, row.error)
PY
```

## Planned milestones

1. Scaffold, models, Alembic, health check, and CI. Done.
2. HTTP checker with httpx and SSRF protection. This is the current milestone. The checker and the guards above are in the library. No route or schedule calls them yet.
3. Public status page in `web/` (React, TypeScript, and Vite) with latency history.
4. Open an incident after consecutive failures, and resolve it when checks succeed again.
5. Admin authentication with JWT (HS256) and Argon2id passwords. `DEMO_MODE` blocks creating and updating monitors.
6. A GitHub Actions schedule, every 5 minutes, that POSTs to an authenticated `/internal/run-checks` endpoint and retries once if the host is cold. Deploy notes for a Render free web service, Neon, and GitHub Pages. No Render cron job.

## Run it locally

Docker Compose builds the API and starts PostgreSQL 16. The API container applies migrations, then serves traffic. `APP_ENV=dev` lets the process use the placeholder signing key from `.env.example`.

```bash
docker compose up --build
```

- API: <http://127.0.0.1:8000> (`GET /health` returns `{"status":"ok"}`)
- PostgreSQL: port 5432, user `status`, password `status`, database `status_monitor`

Those database values, and `SECRET_KEY=dev-only-change-me-not-a-real-secret`, are the placeholders in `.env.example`. They are not private credentials. A process that other people can reach needs a unique `SECRET_KEY` of at least 32 characters, and `APP_ENV` left unset.

`GET /monitors` returns `[]` until a row exists. Insert one if you want to see the list:

```bash
docker compose exec db psql -U status -d status_monitor \
  -c "INSERT INTO monitors (name, url) VALUES ('Example', 'https://example.com');"
```

To work on the API without running it in Compose, use Python 3.12, start only the database, and run Uvicorn yourself:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
docker compose up db -d
export APP_ENV=dev
export DATABASE_URL=postgresql://status:status@localhost:5432/status_monitor
export SECRET_KEY=dev-only-change-me-not-a-real-secret
alembic upgrade head
uvicorn status_monitor.main:app --reload
```

## Tests

CI has three jobs. Lint and test runs Ruff, mypy, and pytest against PostgreSQL. Docker image builds the API image from `requirements.lock` and requests `/health`. Web is reserved for the status page: until `web/package.json` exists, that job records the gap and exits successfully. When the page is added, the same job runs ESLint, the TypeScript check, Vitest, and the production build.

Pytest uses the `DATABASE_URL` above. Monitor tests create a separate database named `status_monitor_test` on that server, migrate it, and clear it between tests. The health and settings tests do not use PostgreSQL. `tests/conftest.py` sets `APP_ENV=test` so the published placeholder key is accepted.

```bash
export APP_ENV=test
export DATABASE_URL=postgresql://status:status@localhost:5432/status_monitor
export SECRET_KEY=dev-only-change-me-not-a-real-secret
ruff check .
ruff format --check .
mypy src
pytest
```

## API

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/health` | Process is up. Does not query the database. |
| `GET` | `/monitors` | Every monitor, newest first. No authentication. |

`POST /monitors` returns 405. There is no create or update route.

## Project structure

```
src/status_monitor/
  main.py      FastAPI app, CORS, security headers, GET /health
  routes.py    GET /monitors
  models.py    Monitor, Check, and Incident tables
  schemas.py   Response models
  db.py        SQLAlchemy session
  config.py    Settings from the environment
  headers.py   Response headers
  ssrf.py      URL and address checks
  checker.py   httpx probe and run_checks
alembic/       Schema migrations
tests/         pytest
docker/        API container entrypoint
docker-compose.yml
requirements.lock
.github/workflows/ci.yml
```
