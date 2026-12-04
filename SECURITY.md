# Security

This is a draft for a portfolio project. It describes what the code does today. It is not a completed security review, and the service is not deployed.

## Reporting

Report a vulnerability through [GitHub private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-manage-vulnerabilities/report-a-vulnerability/privately-reporting-a-security-vulnerability) on this repository. Please do not open a public issue for an unpublished security problem.

## Authentication

`POST /auth/login` accepts a JSON email and password. Passwords are stored as Argon2id hashes from `argon2-cffi`. A missing user still runs a verification against a placeholder hash. Unknown emails and wrong passwords return the same `401` message, `Incorrect email or password`.

A successful login returns an HS256 JWT. The payload has `sub` (the admin email) and `exp`. The browser keeps that token in `sessionStorage`. A script on the page can read it. Log out removes it. Closing the tab does too. `SECRET_KEY` is the signing key. It has no default. Outside `APP_ENV=dev` and `APP_ENV=test`, a published placeholder or a key shorter than 32 characters stops the process. The default lifetime is 30 minutes (`ACCESS_TOKEN_EXPIRE_MINUTES`). Admin routes use `get_current_admin`, which loads the user from the database. A token for a deleted user is rejected. Every user row is an admin. There is no separate role.

Login attempts are limited to 10 per 60 seconds per socket address. The eleventh response is `429` with `Retry-After`. The limiter is in memory in this process. A restart clears it, and it does not coordinate across more than one instance. `X-Forwarded-For` is ignored, so the limit is the peer the process sees. Behind a reverse proxy that shares one address, every caller shares one bucket.

Create the first admin with `python -m status_monitor.seed` after setting `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The command does not print the password and does not replace the hash of an existing user. Do not commit a real password. `.env.example` leaves both values empty.

`GET /monitors` is still public and returns the stored URL, including any path or query. `GET /status` returns only the host. The stored check error (`last_error`) is not in any response. Incident `notes` are written by an admin and are included on `GET /incidents`.

## SSRF

Monitor URLs are checked in `status_monitor.ssrf` before a row is created or its URL is changed, and again when `run_checks` probes them. Only `http` and `https` are accepted. Userinfo is rejected. DNS is resolved first. The host is rejected when any returned address is loopback, private, link-local, multicast, reserved, unspecified, `100.64.0.0/10`, or a cloud metadata address (`169.254.169.254`, `fd00:ec2::254`). IPv4-mapped IPv6 is judged as the embedded IPv4 address. Redirects are followed manually, at most five, and each hop is checked. The TCP connection uses an address from that lookup. The Host header and HTTPS server name stay the original host. `HTTP_PROXY` and `HTTPS_PROXY` are ignored.

`MONITOR_HOST_ALLOWLIST`, when set, allows only those exact hosts. It is not a suffix list. Unset, the SSRF checks above are the only host restriction. That is not a promise that every unsafe address is rejected. DNS can change between the check and a later connection if something else resolves the name. The checker pins the validated address for its own request.

## Demo mode

`DEMO_MODE=true` is a public trial mode, not a private deployment.

- The demo account is `demo@example.com` / `demo-password`. Those values are fake, documented, and returned by `GET /config`. Anyone can log in.
- Seeded monitors are `https://example.com/` and `https://example.org/`. Demo mode refuses to delete them or change their URL. Enable, disable, rename, and interval changes are allowed.
- New monitor URLs must pass the SSRF checks and match `MONITOR_HOST_ALLOWLIST`. If the allowlist is unset, creating or changing a URL is rejected.
- The process holds at most 10 monitors, including the seeded ones and disabled rows. A demo create takes a transaction advisory lock, recounts, and inserts before releasing it, so parallel requests cannot all pass the same count.
- `python -m status_monitor.seed` resets the demo password to the documented value and recreates a missing seeded monitor. It does not delete monitors someone added.

Do not set `DEMO_MODE` on a service that stores anything you need to keep private. A real admin password, if also configured, is not published. The demo password is.

Checks are not on a schedule yet, and this repository does not deploy the service. Those are a later milestone.
