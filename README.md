# Status Monitor

**When should two failed requests become an incident?** Try a rule, watch the signal change, then compare the result with real monitoring data.

[Run the incident simulator](https://dkupratis-debug.github.io/status-monitor/#simulate) · [Explore a fictional week](https://dkupratis-debug.github.io/status-monitor/#example) · [See recorded checks](https://dkupratis-debug.github.io/status-monitor/) · [Explore the API](https://status-monitor-afzd.onrender.com/docs)

[![Status Monitor running locally. The dashboard reads all systems operational after the latest checks, then the incident simulator plays an outage: the first HTTP 503 is at 09:05, the incident opens at 09:10, and a success at 09:15 resolves it.](docs/simulator-play.gif)](https://dkupratis-debug.github.io/status-monitor/#simulate)

[![The fictional Depot API has failed twice. The incident opens at 09:10 and the train stops at a red signal.](docs/simulator.jpg)](https://dkupratis-debug.github.io/status-monitor/#simulate)

## Try it in 30 seconds

1. Press **Play**. Two HTTP 503 responses open one incident at 09:10. Its duration starts at the first failure at 09:05. A successful check at 09:15 closes it after ten minutes.
2. Compare the three rules below the replay. Select **3 failures**. This time the service recovers before an incident opens. [Try a sustained failure](https://dkupratis-debug.github.io/status-monitor/#simulate?scenario=sustained&step=3&threshold=3) to see the same rule fire at 09:15. **Copy scenario link** preserves the scenario, rule and selected time.
3. Open the [fictional case study](https://dkupratis-debug.github.io/status-monitor/#example). All three services show 100% observed uptime over the last day. Select **Coverage** to find the service checked only once. Switch to **24 hours** and **P95 latency** to find the slowdown.

The simulator and case study use fictional data and run entirely in the browser, even while the API wakes up. The simulator also includes a rate limit and missed checks. Changing a rule affects only the simulation.

[Follow Dave on GitHub](https://github.com/dkupratis-debug) for incident replays that show what monitoring data can and can’t prove.

## What the monitor recorded

[![Night view of Status Monitor with a failed HTTP 429 check selected in the response-time chart](docs/dashboard.jpg)](https://dkupratis-debug.github.io/status-monitor/)

All three sites passed their only check in 24 hours. Each read **100%**, yet none had a fresh result. One observation covers just **1 of 288 five-minute periods (0.35%)**. The dashboard and text report now show coverage alongside observed uptime. Open **Timeline** to compare services or **Status report** to copy or download a summary.

*This second screenshot replays a December 11, 2026 snapshot of the public demo. HTTPBin passed 15 of 16 checks in seven days. The selected HTTP 429 is a recorded failure. The API read time is from the local preview.*

[![CI](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/dkupratis-debug/status-monitor/actions/workflows/ci.yml)
[![Scheduled checks](https://github.com/dkupratis-debug/status-monitor/actions/workflows/run-checks.yml/badge.svg)](https://github.com/dkupratis-debug/status-monitor/actions/workflows/run-checks.yml)
[![License: MIT](https://img.shields.io/github/license/dkupratis-debug/status-monitor)](LICENSE)

FastAPI records checks and incidents in PostgreSQL. React and TypeScript display those records on a static site. GitHub Actions requests scheduled checks, and an API timer picks up due work on startup and while the service is awake. The free API can take about a minute to wake up.

## Demo login

Open **Admin**, choose **Fill demo login**, then **Log in**. The public demo account comes from `GET /config` when `DEMO_MODE=true`.

- Email: `demo@example.com`
- Password: `demo-password`

**Everyone shares this demo. Use fictional data only.** Saved incident notes are public. The admin page warns before discarding drafts or deleting a monitor and its history. The demo holds at most 10 monitors. New URLs must be on `MONITOR_HOST_ALLOWLIST`. Seeded rows cannot be deleted or have their URL changed. Enable, disable, rename, and interval changes are allowed. See [Demo limits](#demo-limits).

## Reading the dashboard

- **Response time** shows up to 24 checks per service, oldest to newest. Each chart scales to its own peak. Drag across the bars or focus the chart and use the arrow keys to inspect a check. Stripes mark failures and a cross marks a missing latency. **Last failure** jumps to an earlier failed check when one is available. **Check log** lists the same observations newest first.
- **Cards** use the API's counts. If an older API omits a count, the dashboard calculates it only when the log covers the period and agrees with the reported uptime. Otherwise it displays **Count unknown**.
- **Coverage** counts five-minute periods containing a saved check, successful or failed. Several checks in one period count once. The denominator is the entire rolling day (288 periods) or week (2,016), including time before a new monitor existed. Missing periods tell you where evidence is absent. Older APIs show **Unavailable** for coverage.
- **Timeline** compares all saved checks in the last 24 hours or seven days. Select a three-hour or daily block to see the latest failure and any later success in local time. Switch between **Checks**, **Coverage** and **P95 latency** to locate the latest failure, the least sampled block or the slowest block by 95th percentile.
- **Download CSV** exports the selected window with UTC boundaries, counts, coverage, latency and the latest failure per block. The fictional example labels its exports. When an older API supplies no timeline, the page falls back to up to 24 recent checks per service and hides the extra metrics and CSV. In **Checks**, a dash means no checks and an ellipsis means the log cannot confirm what happened.
- **API read** measures how long this browser took to retrieve the status summary. Each service card shows the separate latency of its last probe.
- The **moon** and **sun** switch themes across the dashboard, simulator and admin. The browser remembers your choice if local storage is available. Pause freezes the scene. Reduced motion disables animation.
- **Status report** summarizes results, coverage and the latest failure in seven days when available. Both exports omit URLs and incident notes. You can select the report manually if clipboard access is unavailable.
- **Checks overdue** means at least 15 minutes have passed since a check. The page updates the ages even when left open. A missing check time gives an unknown result. If the first snapshot has missing or overdue results, the dashboard reads it once more after 15 seconds to pick up startup checks.
- **Refresh** reads stored results. If the request fails, the last snapshot stays visible with a warning and a retry button. A maintainer can collect new results through [Run checks](https://github.com/dkupratis-debug/status-monitor/actions/workflows/run-checks.yml) using **Run workflow**.
- **Replay an incident** opens automatically during a slow start. Your place in the simulation stays selected when the actual results arrive. The replay runs entirely in the browser. The example uses the default two-failure threshold. It never contacts a target or writes an incident.

## Architecture

```mermaid
flowchart LR
  browser[Browser]
  pages[GitHub Pages]
  actions[GitHub Actions]
  api[FastAPI on Render]
  db[(Neon Postgres)]
  targets[Public URLs]

  browser --> pages
  browser --> api
  actions -->|"POST /internal/run-checks"| api
  api --> db
  api --> targets
```

The static page is built in `web/` and published at `/status-monitor/`. It calls the API with `VITE_API_BASE_URL`. GitHub Actions requests a run every five minutes, at minutes 03, 08, and so on through 58. Actual runs can be hours apart. The workflow waits for the public health endpoint, then sends one authenticated check request.

### How missed checks recover

On December 13 the [latest scheduled run](https://github.com/dkupratis-debug/status-monitor/actions/runs/49079336773) had succeeded, yet the next check was more than 15 hours overdue. Retrying a failed request alone would have missed that gap.

The hosted demo starts a timer with the API. It probes due monitors on startup and waits five minutes after a completed pass. An empty pass or a worker error retries after a minute. The timer and the authenticated workflow share a PostgreSQL transaction lock. After acquiring it, each skips monitors with a saved result less than five minutes old. Two overlapping calls therefore cannot turn a single failed probe into a two-failure incident. A late start collects one current observation per due monitor and leaves missed periods empty.

The timer runs only while the API process is awake. [Render's free service can sleep](https://render.com/docs/free) and [GitHub can delay scheduled runs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). If both are idle, collection resumes on wake. The dashboard continues to flag stale results in the meantime.

## Stack

- Python 3.12, FastAPI, SQLAlchemy 2, Alembic, psycopg 3, Pydantic Settings
- Argon2id passwords (`argon2-cffi`) and HS256 JWTs (`PyJWT`)
- httpx for probes, with the SSRF checks in `status_monitor.ssrf`
- PostgreSQL. Local Compose uses Postgres 16. The deploy notes use Neon.
- React, TypeScript, and Vite for the status page and admin screens
- GitHub Actions for CI, the check schedule, and GitHub Pages
- Render free web service from the Dockerfile. There is no Render cron job.

## What the API does

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| `GET` | `/health` | No | Process is up. Does not query the database. |
| `GET` | `/config` | No | Demo flag. Demo credentials are included only when demo mode is on. |
| `GET` | `/status` | No | Host, state, latency, uptime, coverage, timelines and open incident for each enabled monitor. |
| `GET` | `/incidents` | No | Incidents, newest first. Includes admin notes. Omits the stored check error. |
| `GET` | `/monitors` | Admin JWT | Monitor configuration, including the stored URL. Newest first. |
| `GET` | `/monitors/{id}/checks` | No | Recent check times and outcomes for an enabled monitor. `limit` 1–100, `offset`. |
| `POST` | `/auth/login` | No | Email and password for a short-lived bearer token. |
| `POST` | `/monitors` | Admin JWT | Create a monitor after the SSRF checks. |
| `PATCH` | `/monitors/{id}` | Admin JWT | Update, enable, or disable a monitor. |
| `DELETE` | `/monitors/{id}` | Admin JWT | Delete a monitor. |
| `PATCH` | `/incidents/{id}` | Admin JWT | Set notes and optionally resolve. |
| `POST` | `/internal/run-checks` | `X-Run-Checks-Token` | Probe enabled monitors. Returns counts only. |

`GET /status` returns `up`, `down`, or `unknown`. Uptime is a percentage to one decimal, or null when that window has no checks. The `checks_24h` and `checks_7d` fields give the full sample sizes used in those percentages, even if the log shows fewer checks. The host has no userinfo, port, path, or query. Admins can read the stored target URL with `GET /monitors`. Use public targets in the shared demo.

One [PostgreSQL statement](src/status_monitor/status.py) reads all enabled monitors at the same snapshot. The API derives card totals from two [timelines](src/status_monitor/timeline.py), ordered oldest first. `timeline_24h` has eight three-hour blocks and `timeline_7d` has seven daily blocks. Each block includes `checks`, `passed`, `covered_slots`, `p95_ms`, `latest` and `latest_failure`. P95 uses the nearest rank across recorded latencies, including failed checks, and is null when no latency was recorded.

`covered_slots_24h` and `covered_slots_7d` count distinct five-minute periods working backwards from the snapshot. Both windows include their endpoints and exclude future checks. A check on a shared boundary belongs to the older block. A check exactly at the start of a window belongs to its oldest block.

A failed check streak of `INCIDENT_FAILURE_THRESHOLD` (default 2) opens one incident. The next success resolves it. A monitor has at most one open incident. An admin can also resolve an incident and set notes. Notes are public. The stored probe error is not.

Only the newest eligible check can change an incident. DNS lookup and response headers share the probe timeout. If an admin deletes, disables or changes the target of a monitor during a request, the worker skips the obsolete result and keeps the other monitors' checks.

Login returns an HS256 JWT with `sub` and `exp`. The default lifetime is 30 minutes. A wrong email and a wrong password return the same `401`. Ten attempts per minute per client address return `429` on the next one. The limiter is in memory and covers this process only.

`POST /internal/run-checks` returns `503` when `RUN_CHECKS_TOKEN` is unset. A missing or wrong `X-Run-Checks-Token` returns `401` with the same body. A match runs `run_checks` and returns `checked`, `ok`, and `failed`. It does not return URLs or error text.

## Security

Details are in [SECURITY.md](SECURITY.md). Short version:

- Probes allow only `http` and `https`, reject userinfo, and reject a host when any resolved address is loopback, private, link-local, multicast, reserved, unspecified, `100.64.0.0/10`, or a metadata address. The TCP connection uses an address from that lookup. `HTTP_PROXY` and `HTTPS_PROXY` are ignored.
- `MONITOR_HOST_ALLOWLIST` is an optional exact-host list. It is not a suffix list. `*` is rejected.
- Admin passwords are Argon2id hashes. `SECRET_KEY` signs tokens, has no default, and must be at least 32 characters outside `APP_ENV=dev` and `APP_ENV=test`. Published placeholders are refused in that case.
- The check token is compared as SHA-256 digests so a length difference does not return early.
- Demo mode publishes the fake login and limits monitor changes. It is not a private deployment.

## Demo limits

`DEMO_MODE=true` is for a public trial.

- The login is `demo@example.com` / `demo-password`, shown on the page from `GET /config`.
- When the monitor table is empty, seed inserts three seeded rows: `https://example.com/`, `https://www.githubstatus.com/`, and `https://httpbin.org/status/200`. If any monitor already exists, seed does not add them and does not delete what is there. Re-running seed still resets the demo password.
- Those URLs need `MONITOR_HOST_ALLOWLIST=example.com,www.githubstatus.com,httpbin.org`. The allowlist is exact hosts. `www.githubstatus.com` does not allow `githubstatus.com`.
- New URLs must pass the SSRF checks and match the allowlist. An empty allowlist rejects creates and URL changes.
- At most 10 monitors, including seeded and disabled rows. A create holds a transaction advisory lock across the count and the insert.
- Seeded rows cannot be deleted or have their URL changed. Enable, disable, rename, and interval changes are allowed.

## Run it locally

Docker Compose builds the API and starts PostgreSQL 16. The container applies migrations, runs `python -m status_monitor.seed`, then listens on `0.0.0.0:$PORT` (8000 when `PORT` is unset).

```bash
docker compose up --build
```

- API: <http://127.0.0.1:8000> (`GET /health` returns `{"status":"ok"}`)
- PostgreSQL: port 5432, user `status`, password `status`, database `status_monitor`

The database password and `SECRET_KEY=dev-only-change-me-not-a-real-secret` are the placeholders in `.env.example`. They are not private credentials. `APP_ENV=dev` is what lets the process accept that key. A process other people can reach needs a unique `SECRET_KEY` of at least 32 characters and `APP_ENV` left unset.

Without Compose, use Python 3.12 and the database only:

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
uvicorn status_monitor.main:app --host 0.0.0.0 --port 8000
```

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 8 characters) before seed to create an admin. The command does not print the password and does not replace an existing admin password. Set `DEMO_MODE=true` and the allowlist above to use the published demo account. Set `RUN_CHECKS_TOKEN` to call `POST /internal/run-checks` locally. Leave `TRUST_PROXY` unset unless a reverse proxy is in front of the process.

The status page, from `web/`:

```bash
npm install
npm run dev
```

Vite serves <http://localhost:5173/status-monitor/>. The base path is `/status-monitor/`. The page calls `VITE_API_BASE_URL` when that variable is set, and otherwise `http://127.0.0.1:8000`.

## Tests

CI has three jobs. Lint and test runs Ruff, mypy, and pytest against PostgreSQL. Web runs ESLint, the TypeScript check, Vitest, and the production build. Docker image builds from `requirements.lock` and requests `/health`.

```bash
export APP_ENV=test
export DATABASE_URL=postgresql://status:status@localhost:5432/status_monitor
export SECRET_KEY=dev-only-change-me-not-a-real-secret
ruff check .
ruff format --check .
mypy src
pytest
```

From `web/`: `npm run lint`, `npm run typecheck`, and `npm test`.

Pytest creates `status_monitor_test` on the same server, migrates it, and clears it between tests. `APP_ENV=test` accepts the published placeholder key.

[Input recovery tests](tests/test_input_recovery.py) exercise real API requests and PostgreSQL persistence: rejected partial updates leave every field unchanged, and a legacy malformed URL records a failed check without losing the valid monitors before or after it. DNS and HTTP responses in those probe tests are simulated; they do not contact public targets.

## Deploy

Nothing in this repository creates the Neon database, the Render service, the GitHub secret, or the Pages site. The steps below are the ones to run by hand after merge.

1. Create a Neon project and copy the Postgres connection string (`postgresql://...?...sslmode=require`). The app rewrites `postgresql://` to the psycopg driver and keeps `sslmode`.
2. In Render, create a Blueprint from `render.yaml`, or create a free web service from the Dockerfile in this repo. The image listens on `0.0.0.0:$PORT`. Render sets `PORT`. The health check path is `/health`. The container runs `alembic upgrade head` and `python -m status_monitor.seed` before it serves.
3. Set the `sync: false` values in the Render Dashboard. Do not commit them.
   - `DATABASE_URL`: the Neon URL
   - `SECRET_KEY`: at least 32 characters, not the placeholder in `.env.example`
   - `RUN_CHECKS_TOKEN`: a long random string, one line, no spaces
   - `ADMIN_EMAIL` and `ADMIN_PASSWORD`: optional extra admin. Leave both empty to skip. The demo account is created when `DEMO_MODE=true`.
4. The Blueprint sets `DEMO_MODE=true`, `MONITOR_HOST_ALLOWLIST=example.com,www.githubstatus.com,httpbin.org`, `CORS_ORIGINS=https://dkupratis-debug.github.io`, and `TRUST_PROXY=true`. The Pages origin has no path. `TRUST_PROXY` makes login limits use the rightmost `X-Forwarded-For` address, which is the one Render appended.
5. In the GitHub repo, set Actions secrets `STATUS_MONITOR_API_URL` (the Render origin, no path) and `RUN_CHECKS_TOKEN` (the same value as on Render). Set the Actions variable `VITE_API_BASE_URL` to that same origin. Turn on GitHub Pages with GitHub Actions as the source. `.github/workflows/pages.yml` builds `web/` and deploys `web/dist` to `/status-monitor/` on pushes to `main` that touch `web/`, and on manual dispatch. `.github/workflows/run-checks.yml` posts every five minutes and can also be dispatched. If either secret is missing, that workflow prints a notice and exits successfully so a fork does not fail.

The Pages build requires an HTTPS `VITE_API_BASE_URL` repository variable with no path, query, or credentials. The localhost fallback is for local development. CI starts the Docker image through its normal entrypoint against a fresh test database and verifies that the status endpoint can read the seeded demo monitors.

The timer defaults on for a hosted demo with `DEMO_MODE=true`, a check token, and a host allowlist outside dev and test. Set `CHECK_SCHEDULER_ENABLED=false` to use the workflow alone, or `true` to opt in elsewhere. A token is always required, and demo mode also requires the allowlist. The sampling target is five minutes for all enabled monitors. The stored `interval_seconds` field is reserved for future per-monitor scheduling.

## Response and session failure handling

Monitor creates and URL updates reject raw ASCII control characters before whitespace trimming or URL parsing. Percent-encoded path data remains valid. A partial monitor update may omit a field, but cannot set `name`, `url`, `enabled`, or `interval_seconds` to null; those requests return `422` without saving any changes. Incident notes may still be cleared with null.

A malformed stored URL or redirect becomes a failed probe with a generic diagnostic, allowing other monitors' observations to be saved. The redirect status is retained when the checker receives the response; it is unavailable when the HTTP client rejects the response first. Raw rejected URLs and redirect headers are not copied into those diagnostics.

History responses must name the requested monitor before they are shown under it. Timeline exports reject aggregates whose observations fall outside their snapshot buckets or contradict their counts; coverage is unavailable when it contradicts a known check total. This is bounded defensive validation, not a complete runtime schema validator for every API field.

If session storage is blocked, login state stays in memory for the current page. A failed storage removal clears that page's state but cannot guarantee deletion of an older stored token after reload. Browser storage restrictions and server-side token revocation are separate concerns.

## Limitations

- Render's free service sleeps after a period without traffic. The workflow waits for up to six health checks. A healthy response means the process is serving. The separate check request also needs the database. The workflow sends that request once because a timeout can occur after results have been saved.
- GitHub Actions may delay or drop scheduled runs. The dashboard shows the last recorded observation and flags checks as overdue at 15 minutes. For a fresh pass when needed, a maintainer can open **Actions → Run checks → Run workflow**.
- The login rate limit lives in the memory of one process. A restart clears it. A second instance would not share it. This deploy is one free instance.
- The public status page uses `GET /status`, which returns hosts only. The admin monitor list returns full URLs after authentication.
- Demo mode is a public login with a published password. Do not use it for data you need to keep private.
- Seed does not restore the three demo monitors once any monitor row exists.
- The service is not highly available, and this README does not claim uptime, traffic, or users.

## Project structure

```
src/status_monitor/
  main.py         FastAPI app, CORS, GET /health and /config
  routes.py       Public status, monitors, incidents, and checks
  status.py       Consistent snapshots and card totals
  timeline.py     PostgreSQL aggregation for both time windows
  admin_routes.py Authenticated monitor and incident changes
  auth.py         POST /auth/login
  internal.py     POST /internal/run-checks
  scheduler.py    Startup and periodic checks while the API runs
  security.py     Argon2id passwords and JWT checks
  rate_limit.py   In-memory login limiter for this process
  seed.py         First admin and demo seed
  demo.py         Published demo account and seeded monitors
  checker.py      httpx probe and run_checks
  ssrf.py         URL and address checks
  incidents.py    Open and resolve incidents from check streaks
  models.py       Monitor, Check, Incident, and User
alembic/          Schema migrations
web/              React dashboard, simulator, fictional case study and admin views
.github/workflows/
  ci.yml          Lint, tests, and the image build
  run-checks.yml  Scheduled probe trigger
  pages.yml       GitHub Pages deploy
render.yaml       Render web service definition
SECURITY.md
```
