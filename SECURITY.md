# Security

This describes what the code does. It is not a penetration test. The service is deployed only after the steps in the README, and those steps are manual.

## Reporting

Report a vulnerability through [GitHub private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-manage-vulnerabilities/report-a-vulnerability/privately-reporting-a-security-vulnerability) on this repository. Please do not open a public issue for an unpublished security problem.

## Authentication

`POST /auth/login` accepts a JSON email and password. Passwords are stored as Argon2id hashes from `argon2-cffi`. A missing user still runs a verification against a placeholder hash, including when the email is unknown, so that path does not return before the hash check. Unknown emails and wrong passwords return the same `401` message, `Incorrect email or password`.

A successful login returns an HS256 JWT. The payload has `sub` (the admin email) and `exp`. The browser keeps that token in `sessionStorage`. A script on the page can read it. Log out removes it. Closing the tab does too. `SECRET_KEY` is the signing key. It has no default. Outside `APP_ENV=dev` and `APP_ENV=test`, a published placeholder or a key shorter than 32 characters stops the process. The default lifetime is 30 minutes (`ACCESS_TOKEN_EXPIRE_MINUTES`). Admin routes use `get_current_admin`, which loads the user from the database. A token for a deleted user is rejected. Every user row is an admin. There is no separate role.

Login attempts are limited to 10 per 60 seconds per client address. The eleventh response is `429` with `Retry-After`. The limiter is in memory in this process. A restart clears it, and it does not coordinate across more than one instance. With `TRUST_PROXY` unset, the address is the socket peer and `X-Forwarded-For` is ignored. With `TRUST_PROXY` set, the address is the rightmost `X-Forwarded-For` entry, which is the one a single reverse proxy appended. Earlier entries are client-supplied. Turn the flag on only when the process is reached through that proxy. Render's free service is one instance behind Render's proxy, so the Blueprint sets the flag. A client who can connect to the process directly can still choose a bucket by setting the header.

Create the first admin with `python -m status_monitor.seed` after setting `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The command does not print the password and does not replace the hash of an existing user. Do not commit a real password. `.env.example` leaves both values empty.

`GET /monitors` requires an admin token and returns the stored URL with `Cache-Control: private, no-store`. `GET /status` includes only the host. Public history returns check times, outcomes, and latency for enabled monitors. Incident `notes` are written by an admin and are included on `GET /incidents`.

## Scheduled checks

`POST /internal/run-checks` runs one probe pass. `RUN_CHECKS_TOKEN` is required. When it is unset or blank, the route returns `503` and does not probe. The caller sends the token in `X-Run-Checks-Token`. A missing header and a wrong token both return `401` with the body `Unauthorized`. The comparison hashes both strings with SHA-256 and then uses `hmac.compare_digest`, so a different length does not return before the compare. The token is not logged and is not in the repository. GitHub Actions stores it as the secret `RUN_CHECKS_TOKEN`. The workflow also needs `STATUS_MONITOR_API_URL`. If either secret is empty, the workflow prints a notice and exits successfully.

The response is `checked`, `ok`, and `failed`. It does not include URLs or probe errors. When the API timer is enabled, a request can return zero checks because all enabled monitors already have recent observations.

The timer uses the same probe validation and database lock as the authenticated request. It requires a configured check token and, in demo mode, a host allowlist. Set `CHECK_SCHEDULER_ENABLED=false` to disable it. Public reads access saved results only.

## SSRF

Monitor URLs are checked in `status_monitor.ssrf` before a row is created or its URL is changed, and again when `run_checks` probes them. Only `http` and `https` are accepted. Userinfo is rejected. DNS is resolved first. The host is rejected when any returned address is loopback, private, link-local, multicast, reserved, unspecified, `100.64.0.0/10`, or a cloud metadata address (`169.254.169.254`, `fd00:ec2::254`). IPv4-mapped IPv6 is judged as the embedded IPv4 address. Redirects are followed manually, at most five, and each hop is checked. The TCP connection uses an address from that lookup. The Host header and HTTPS server name stay the original host. `HTTP_PROXY` and `HTTPS_PROXY` are ignored.

`MONITOR_HOST_ALLOWLIST`, when set, allows only those exact hosts. It is not a suffix list. Unset, the SSRF checks above are the only host restriction. That is not a promise that every unsafe address is rejected. DNS can change between the check and a later connection if something else resolves the name. The checker pins the validated address for its own request.

## Demo limits

`DEMO_MODE=true` is a public trial mode, not a private deployment.

- The demo account is `demo@example.com` / `demo-password`. Those values are fake, documented, and returned by `GET /config`. Anyone can log in.
- When no monitor exists, seed inserts `https://example.com/`, `https://www.githubstatus.com/`, and `https://httpbin.org/status/200`, marked seeded. Demo mode refuses to delete a seeded row or change its URL. Enable, disable, rename, and interval changes are allowed. If any monitor already exists, seed does not insert these rows and does not delete existing ones. It does reset the demo password.
- New monitor URLs must pass the SSRF checks and match `MONITOR_HOST_ALLOWLIST`. The matching list for the seeded URLs is `example.com,www.githubstatus.com,httpbin.org`. If the allowlist is unset, creating or changing a URL is rejected.
- The process holds at most 10 monitors, including the seeded ones and disabled rows. A demo create takes a transaction advisory lock, recounts, and inserts before releasing it, so parallel requests cannot all pass the same count.

Do not set `DEMO_MODE` on a service that stores anything you need to keep private. A real admin password, if also configured, is not published. The demo password is.

## Deploy secrets

`render.yaml` marks `DATABASE_URL`, `SECRET_KEY`, `RUN_CHECKS_TOKEN`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` with `sync: false`. Those values are entered in the Render Dashboard and are not in git. `CORS_ORIGINS` in the Blueprint is `https://dkupratis-debug.github.io`, which is the browser origin for the Pages site. The path `/status-monitor/` is not part of the origin.
