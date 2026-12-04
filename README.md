# status-monitor

[![CI](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/dkupratis-debug/status-monitor)](LICENSE)

A small status page and uptime monitor. The API stores monitors, check results, and incidents in PostgreSQL. Later milestones serve a public page and run the checks.

**Status: in progress.** This repository has the API skeleton. It does not run checks, serve a page, authenticate callers, or schedule work.

## What works now

- `GET /health` reports that the process is up. It does not touch the database.
- `GET /monitors` lists every monitor, newest first. The list is empty until rows exist. No route creates or updates a monitor.
- Alembic creates `monitors`, `checks`, and `incidents`. Nothing in this process writes a check or an incident.
- `SECRET_KEY` is required. Outside `APP_ENV=dev` and `APP_ENV=test`, a published placeholder or a key shorter than 32 characters stops the process. This milestone does not sign tokens with that key.
- `DATABASE_URL` may use a `postgresql://` or `postgres://` scheme. The app rewrites it to the psycopg 3 driver and leaves query parameters such as `sslmode` in place.

`GET /monitors` is not authenticated. Do not expose this process on a shared network. Authentication is a later milestone.

## Planned milestones

1. Scaffold, models, Alembic, health check, and CI. This is the current milestone.
2. HTTP checker with httpx, plus SSRF protection: resolve DNS, then refuse loopback, private, link-local, and metadata addresses, refuse redirects to those addresses, and honor a host allowlist.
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
alembic/       Schema migrations
tests/         pytest
docker/        API container entrypoint
docker-compose.yml
requirements.lock
.github/workflows/ci.yml
```
