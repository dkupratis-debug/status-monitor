"""Probe monitor URLs and store one Check row per enabled monitor.

The API timer and authenticated workflow share a five-minute cadence.
Direct calls to :func:`run_checks` can still probe every enabled monitor.

Each hop is checked by :mod:`status_monitor.ssrf`, then requested with httpx.
Automatic redirects stay off. The request URL host is the address that
already passed the check, so the connection is not resolved a second time.
The Host header, and for HTTPS the TLS name (``sni_hostname``), stay the
original host. httpcore connects to the URL host and uses ``sni_hostname``
as the TLS server name when it is set. Certificate verification stays on.
``trust_env`` is off, so ``HTTP_PROXY`` and ``HTTPS_PROXY`` cannot move the
connection to a proxy that would resolve the name itself.
"""

import time
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urljoin

import httpx
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from status_monitor.config import (
    CHECK_PERIOD,
    get_incident_failure_threshold,
    get_monitor_host_allowlist,
)
from status_monitor.incidents import lock_monitor, record_check_outcome
from status_monitor.models import Check, Monitor
from status_monitor.ssrf import (
    Resolver,
    URLRejected,
    has_url_controls,
    resolve_host,
    validate_url,
)

CHECK_TIMEOUT_SECONDS = 5.0
# Separate from the demo create lock. Released on commit or rollback.
_CHECK_PASS_LOCK = 582020
MAX_REDIRECTS = 5
_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
_ERROR_LIMIT = 500


class _DefaultAllowlist:
    """Sentinel: read ``MONITOR_HOST_ALLOWLIST`` at call time."""


_DEFAULT_ALLOWLIST = _DefaultAllowlist()


class _SharedTransport(httpx.BaseTransport):
    """Keep a caller-supplied transport open after each Client closes."""

    def __init__(self, inner: httpx.BaseTransport) -> None:
        self._inner = inner

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        return self._inner.handle_request(request)

    def close(self) -> None:
        return None


@dataclass(frozen=True)
class ProbeResult:
    """Outcome of one URL probe, before it is stored."""

    ok: bool
    status_code: int | None
    latency_ms: int
    error: str | None


def _clip(message: str) -> str:
    if len(message) <= _ERROR_LIMIT:
        return message
    return message[:_ERROR_LIMIT]


def _latency_ms(started: float) -> int:
    return max(0, int((time.monotonic() - started) * 1000))


def _failure(
    started: float,
    message: str,
    status_code: int | None = None,
) -> ProbeResult:
    return ProbeResult(
        ok=False,
        status_code=status_code,
        latency_ms=_latency_ms(started),
        error=_clip(message),
    )


def _allowlist(
    allowlist: frozenset[str] | None | _DefaultAllowlist,
) -> frozenset[str] | None:
    if isinstance(allowlist, _DefaultAllowlist):
        return get_monitor_host_allowlist()
    return allowlist


def probe_url(
    url: str,
    *,
    resolver: Resolver = resolve_host,
    transport: httpx.BaseTransport | None = None,
    allowlist: frozenset[str] | None | _DefaultAllowlist = _DEFAULT_ALLOWLIST,
    timeout: float = CHECK_TIMEOUT_SECONDS,
    max_redirects: int = MAX_REDIRECTS,
) -> ProbeResult:
    """GET ``url``, following a few redirects and re-checking every hop.

    Latency measures elapsed time through the final hop's response headers.
    ``resolver`` and ``transport`` exist so tests can avoid the network.
    The default resolver uses the system DNS. The default transport is httpx
    with proxy environment variables ignored.
    """
    hosts = _allowlist(allowlist)
    started = time.monotonic()
    deadline = started + timeout
    current = url
    client_transport: httpx.BaseTransport
    if transport is None:
        client_transport = httpx.HTTPTransport(retries=0, trust_env=False)
    else:
        client_transport = _SharedTransport(transport)
    try:
        with httpx.Client(
            transport=client_transport,
            follow_redirects=False,
            trust_env=False,
            timeout=httpx.Timeout(timeout),
        ) as client:
            followed = 0
            while True:
                if time.monotonic() >= deadline:
                    return _failure(started, "timed out")
                try:
                    resolved = validate_url(
                        current,
                        resolver=resolver,
                        allowlist=hosts,
                    )
                except URLRejected as exc:
                    return _failure(started, str(exc))
                # DNS may have consumed part or all of this probe's budget.
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return _failure(started, "timed out")
                extensions: dict[str, str] = {}
                if resolved.sni_hostname is not None:
                    extensions["sni_hostname"] = resolved.sni_hostname
                try:
                    with client.stream(
                        "GET",
                        resolved.pinned_url,
                        headers={"Host": resolved.host_header},
                        extensions=extensions or None,
                        timeout=httpx.Timeout(remaining),
                    ) as response:
                        # HTTPX timeouts apply to individual I/O operations.
                        if time.monotonic() >= deadline:
                            return _failure(started, "timed out")
                        status = response.status_code
                        location = response.headers.get("location")
                except httpx.TimeoutException:
                    return _failure(started, "timed out")
                except httpx.TransportError as exc:
                    return _failure(
                        started,
                        f"connection failed: {type(exc).__name__}",
                    )
                if status not in _REDIRECT_STATUSES:
                    if 200 <= status <= 299:
                        return ProbeResult(
                            ok=True,
                            status_code=status,
                            latency_ms=_latency_ms(started),
                            error=None,
                        )
                    return _failure(started, f"HTTP {status}", status)
                if followed >= max_redirects:
                    return _failure(started, "too many redirects", status)
                if location is not None and has_url_controls(location):
                    return _failure(started, "redirect has an invalid location", status)
                if location is None or location.strip() == "":
                    return _failure(started, "redirect is missing a location", status)
                followed += 1
                try:
                    current = urljoin(resolved.logical_url, location.strip())
                except ValueError:
                    # A malformed Location must not abort the whole check pass.
                    return _failure(started, "redirect has an invalid location", status)
    except httpx.InvalidURL:
        return _failure(started, "invalid request URL")
    except httpx.TimeoutException:
        return _failure(started, "timed out")
    except httpx.TransportError as exc:
        return _failure(started, f"connection failed: {type(exc).__name__}")


def run_checks(
    session: Session,
    *,
    due_only: bool = False,
    resolver: Resolver = resolve_host,
    transport: httpx.BaseTransport | None = None,
    allowlist: frozenset[str] | None | _DefaultAllowlist = _DEFAULT_ALLOWLIST,
    timeout: float = CHECK_TIMEOUT_SECONDS,
    max_redirects: int = MAX_REDIRECTS,
) -> list[Check]:
    """Probe enabled monitors and commit results for still-current targets.

    Scheduled runs skip monitors checked in the last five minutes.
    Disabled monitors are left alone. ``interval_seconds`` is not read.
    After each saved probe, an incident is opened or resolved from the failure
    streak. The probes are committed together. A rejected URL or a timeout
    is a failed Check, not an exception. The returned rows stay readable
    after this function returns.
    """
    hosts = _allowlist(allowlist)
    threshold = get_incident_failure_threshold()
    targets = (
        select(Monitor.id, Monitor.url)
        .where(Monitor.enabled.is_(True))
        .order_by(Monitor.id)
    )
    if due_only:
        # Serialize *before* reading the latest checks. A waiting worker sees
        # the first worker's committed results under READ COMMITTED.
        session.execute(
            text("SELECT pg_advisory_xact_lock(:key)"), {"key": _CHECK_PASS_LOCK}
        )
        now = datetime.now(UTC)
        recent = select(Check.id).where(
            Check.monitor_id == Monitor.id,
            Check.checked_at > now - CHECK_PERIOD,
            Check.checked_at <= now,
        )
        targets = targets.where(~recent.exists())
    monitors = session.execute(targets).all()
    saved: list[Check] = []
    for monitor_id, url in monitors:
        result = probe_url(
            url,
            resolver=resolver,
            transport=transport,
            allowlist=hosts,
            timeout=timeout,
            max_redirects=max_redirects,
        )
        check = Check(
            monitor_id=monitor_id,
            checked_at=datetime.now(UTC),
            ok=result.ok,
            status_code=result.status_code,
            latency_ms=result.latency_ms,
            error=result.error,
        )
        # An admin may have deleted, disabled or retargeted this monitor
        # during the request. Recheck it under the lock before inserting.
        if not lock_monitor(session, monitor_id, probed_url=url):
            continue
        session.add(check)
        session.flush()
        record_check_outcome(session, check, threshold=threshold)
        saved.append(check)
    if saved or due_only:
        session.commit()
        for check in saved:
            session.refresh(check)
    return saved
