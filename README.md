# status-monitor

[![CI](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/dkupratis-debug/status-monitor)](LICENSE)

A small status page and uptime monitor. The API stores monitors, check results, and incidents in PostgreSQL. A public page reads that data. An admin can sign in and edit monitors and incident notes. Checks are not on a schedule, and the page is not deployed.

**Status: in progress.** Admin login and a demo mode work. Nothing runs checks on a timer, and no route starts a check. See `SECURITY.md` for auth, SSRF, and demo limits.

## What works now

- `GET /health` reports that the process is up. It does not touch the database.
- `GET /status` lists each enabled monitor with its name, URL host, state (`up`, `down`, or `unknown`), latest latency, uptime over 24 hours and 7 days, and the current open incident when there is one. The host has no userinfo, port, path, or query. A window with no checks has no uptime percentage. Disabled monitors are omitted. The stored check error is not included.
- `GET /incidents` lists incidents, newest first. `state` is `open` or `resolved`. `limit` is 1–100 (default 50) and `offset` pages the rest. The response has the monitor name, host, start, end, and admin notes. It does not include the stored error text.
- `run_checks` opens an incident after `INCIDENT_FAILURE_THRESHOLD` consecutive failures (default 2) and resolves it on the next success. A monitor has at most one open incident. An admin can also resolve an incident and set its notes.
- `GET /monitors/{id}/checks` returns recent checks, newest first, with `limit` (1–100, default 50) and `offset`.
- `GET /monitors` lists every monitor, including the stored URL and whether the row was seeded. It is not authenticated.
- `POST /auth/login` checks an Argon2id password and returns an HS256 JWT with an `exp` claim. Admin routes require that token. A wrong email and a wrong password return the same `401`. Ten login attempts per minute per socket address return `429` on the next one. The limiter is in memory and applies to this process only.
- With a token, `POST /monitors`, `PATCH /monitors/{id}`, and `DELETE /monitors/{id}` create, update, enable, disable, or delete a monitor. Creating a monitor, or changing its URL, runs the same SSRF checks as the checker. `PATCH /incidents/{id}` sets notes and can mark the incident resolved.
- `python -m status_monitor.seed` creates an admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD` when that email is missing. It does not replace an existing password and does not print the password.
- `DEMO_MODE=true` publishes `demo@example.com` / `demo-password` on `GET /config`. New URLs must match `MONITOR_HOST_ALLOWLIST` (an empty allowlist rejects them). The monitor count is capped at 10, including seeded and disabled rows. A demo create holds a transaction advisory lock across the count and the insert, so concurrent requests cannot slip past that cap. Seeded `example.com` and `example.org` monitors cannot be deleted or have their URL changed. Enable, disable, rename, and interval changes are allowed. Running the seed command again resets the demo password and recreates a missing seeded monitor. It does not delete monitors you added.
- `web/` is a React status page with an admin login. The token is kept in `sessionStorage`. Log out clears it. When demo mode is on, the page shows the demo credentials and the limits above.
- Alembic creates `monitors`, `checks`, `incidents`, and `users`.
- `SECRET_KEY` signs the login tokens. It has no default. Outside `APP_ENV=dev` and `APP_ENV=test`, a published placeholder or a key shorter than 32 characters stops the process.
- `DATABASE_URL` may use a `postgresql://` or `postgres://` scheme. The app rewrites it to the psycopg 3 driver and leaves query parameters such as `sslmode` in place.

`GET /monitors` is still public. Do not put a secret in a monitor URL if other people can reach this process.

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
2. HTTP checker with httpx and SSRF protection. Done. No route or schedule calls the checker yet.
3. Public status page in `web/` (React, TypeScript, and Vite) with latency and uptime. Done. It is not deployed.
4. Incidents opened after consecutive failures and resolved on recovery. Done.
5. Admin authentication with JWT (HS256) and Argon2id passwords, plus `DEMO_MODE`. This is the current milestone. Checks are not scheduled.
6. A GitHub Actions schedule, every 5 minutes, that POSTs to an authenticated `/internal/run-checks` endpoint and retries once if the host is cold. Deploy notes for a Render free web service, Neon, and GitHub Pages. No Render cron job. Not started.

## Run it locally

Docker Compose builds the API and starts PostgreSQL 16. The API container applies migrations, runs `python -m status_monitor.seed`, then serves traffic. With the example env, seed does nothing: `DEMO_MODE` is false and the admin email and password are empty. `APP_ENV=dev` lets the process use the placeholder signing key from `.env.example`.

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
python -m status_monitor.seed
uvicorn status_monitor.main:app --reload
```

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 8 characters) before the seed command to create the first admin. Set `DEMO_MODE=true` and `MONITOR_HOST_ALLOWLIST` to use the published demo account instead. The demo password is `demo-password`. It is not a secret.

The status page, from `web/`:

```bash
npm install
npm run dev
```

Vite serves <http://localhost:5173/status-monitor/>. The base path is `/status-monitor/` so a later GitHub Pages deploy can use that path. The page calls `VITE_API_BASE_URL` when that variable is set at build or dev time, and otherwise calls `http://127.0.0.1:8000`. There is no hosted page yet.

## Tests

CI has three jobs. Lint and test runs Ruff, mypy, and pytest against PostgreSQL. Web runs ESLint, the TypeScript check, Vitest, and the production build in `web/`. Docker image builds the API image from `requirements.lock` and requests `/health`.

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

From `web/`:

```bash
npm run lint
npm run typecheck
npm test
```

## API

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/health` | Process is up. Does not query the database. |
| `GET` | `/status` | Enabled monitors: host, state, latest latency, 24h and 7d uptime, open incident. |
| `GET` | `/incidents` | Incidents, newest first. `state` is `open` or `resolved`. `limit` 1–100, `offset`. |
| `GET` | `/config` | Whether demo mode is on. Demo credentials are included only then. |
| `GET` | `/monitors` | Every monitor, including the stored URL. Newest first. No authentication. |
| `GET` | `/monitors/{id}/checks` | Recent checks, newest first. `limit` 1–100 (default 50), `offset`. |
| `POST` | `/auth/login` | Email and password for a short-lived bearer token. |
| `POST` | `/monitors` | Create a monitor. Requires the bearer token. The URL is checked for SSRF. |
| `PATCH` | `/monitors/{id}` | Update, enable, or disable a monitor. Requires the bearer token. |
| `DELETE` | `/monitors/{id}` | Delete a monitor. Requires the bearer token. |
| `PATCH` | `/incidents/{id}` | Set notes and optionally resolve. Requires the bearer token. |

A request without a token to an admin route returns `401`. It does not create or change a row.

## Project structure

```
src/status_monitor/
  main.py        FastAPI app, CORS, security headers, GET /health and /config
  routes.py      Public GET /status, /monitors, /incidents, and checks
  admin_routes.py Authenticated monitor and incident changes
  auth.py        POST /auth/login
  security.py    Argon2id passwords and JWT checks
  rate_limit.py  In-memory login limiter for this process
  seed.py        First admin and demo seed
  demo.py        Published demo account and seeded monitors
  status.py      Uptime and current state
  incidents.py   Open and resolve incidents from check streaks
  models.py      Monitor, Check, Incident, and User tables
  schemas.py     Response models
  db.py          SQLAlchemy session
  config.py      Settings from the environment
  headers.py     Response headers
  ssrf.py        URL and address checks
  checker.py     httpx probe and run_checks
alembic/         Schema migrations
tests/           pytest
web/             React and TypeScript status page and admin login
docker/          API container entrypoint
docker-compose.yml
requirements.lock
SECURITY.md
.github/workflows/ci.yml
```
