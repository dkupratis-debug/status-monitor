"""HTTP checker and SSRF tests.

These tests use a mock transport and an injected resolver. They do not
open sockets. ``socket.getaddrinfo`` is patched to fail if a test reaches
the system resolver by accident.
"""

import socket
from collections.abc import Iterator
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from status_monitor.checker import probe_url, run_checks
from status_monitor.config import get_monitor_host_allowlist
from status_monitor.models import Check, Monitor
from status_monitor.ssrf import (
    Resolver,
    is_blocked_ip,
    parse_host_allowlist,
    resolve_host,
)

_BLOCKED_URLS = (
    "http://127.0.0.1/",
    "http://127.0.0.2/admin",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://172.31.5.5/",
    "http://192.168.1.1/",
    "http://169.254.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://224.0.0.1/",
    "http://240.0.0.1/",
    "http://0.0.0.0/",
    "http://100.64.0.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fc00::1]/",
    "http://[fd00::1]/",
    "http://[fd00:ec2::254]/",
    "http://[fe80::1]/",
    "http://[ff02::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[64:ff9b::8.8.8.8]/",
)

_PUBLIC_IPS = (
    "8.8.8.8",
    "1.1.1.1",
    "2001:4860:4860::8888",
    "::ffff:8.8.8.8",
)

_SCHEMES = (
    "file:///etc/passwd",
    "ftp://good.example/",
    "gopher://good.example:70/",
    "data:text/plain,hi",
    "javascript:alert(1)",
)


def _forbid(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"request was sent to {request.url}")


def _no_dns(host: str, port: int) -> list[str]:
    raise AssertionError(f"DNS was called for {host}:{port}")


def _mapped(addresses: dict[str, list[str]]) -> Resolver:
    def resolve(host: str, port: int) -> list[str]:
        del port
        try:
            return list(addresses[host])
        except KeyError as exc:
            raise AssertionError(f"DNS was called for {host}") from exc

    return resolve


@pytest.fixture(autouse=True)
def _block_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def explode(*_args: object, **_kwargs: object) -> list[object]:
        raise AssertionError("checker test tried to use the network")

    monkeypatch.setattr(socket, "getaddrinfo", explode)


@pytest.mark.parametrize("url", _BLOCKED_URLS)
def test_blocked_literals_are_not_requested(url: str) -> None:
    result = probe_url(
        url,
        resolver=_no_dns,
        transport=httpx.MockTransport(_forbid),
        allowlist=None,
    )

    assert result.ok is False
    assert result.status_code is None
    assert result.error is not None
    assert "blocked address" in result.error
    assert result.latency_ms >= 0


@pytest.mark.parametrize("ip", _PUBLIC_IPS)
def test_public_addresses_are_allowed(ip: str) -> None:
    assert is_blocked_ip(ip) is False


def test_public_literal_is_pinned_without_dns() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(204)

    result = probe_url(
        "http://8.8.8.8/health",
        resolver=_no_dns,
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert result.ok is True
    assert result.status_code == 204
    assert result.error is None
    assert seen[0].url.host == "8.8.8.8"
    assert seen[0].headers["host"] == "8.8.8.8"


def test_any_blocked_address_rejects_the_host() -> None:
    result = probe_url(
        "http://mixed.example/health",
        resolver=_mapped({"mixed.example": ["8.8.8.8", "10.0.0.1"]}),
        transport=httpx.MockTransport(_forbid),
        allowlist=None,
    )

    assert result.ok is False
    assert result.error is not None
    assert "blocked address" in result.error


def test_first_public_address_is_the_connection_target() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200)

    result = probe_url(
        "https://good.example/health",
        resolver=_mapped(
            {"good.example": ["8.8.8.8", "2001:4860:4860::8888"]},
        ),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert result.ok is True
    assert result.status_code == 200
    assert result.error is None
    assert result.latency_ms >= 0
    assert seen[0].url.host == "8.8.8.8"
    assert seen[0].headers["host"] == "good.example"
    assert seen[0].extensions["sni_hostname"] == "good.example"


def test_probe_closes_redirect_and_success_responses_without_reading_bodies() -> None:
    class UnreadBody(httpx.SyncByteStream):
        closed = False

        def __iter__(self) -> Iterator[bytes]:
            raise AssertionError("A status probe only needs the response headers")

        def close(self) -> None:
            self.closed = True

    redirect_body = UnreadBody()
    success_body = UnreadBody()

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        if request.url.path == "/start":
            return httpx.Response(
                302, headers={"location": "/ready"}, stream=redirect_body
            )
        assert request.url.path == "/ready"
        assert redirect_body.closed
        return httpx.Response(200, stream=success_body)

    result = probe_url(
        "https://good.example/start",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert result.ok is True
    assert result.status_code == 200
    assert redirect_body.closed
    assert success_body.closed


@pytest.mark.parametrize(
    ("status", "location"),
    [
        (301, "https://[malformed"),
        (302, "//[malformed"),
        (307, "http://[malformed"),
    ],
)
def test_malformed_redirect_is_a_failed_probe(status: int, location: str) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, headers={"location": location})

    result = probe_url(
        "https://good.example/start",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert len(seen) == 1
    assert result.ok is False
    assert result.status_code == status
    assert result.error == "redirect has an invalid location"
    assert result.latency_ms >= 0


def test_redirect_to_a_non_http_scheme_stops() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"location": "file:///etc/passwd"})

    result = probe_url(
        "http://good.example/start",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert len(seen) == 1
    assert result.ok is False
    assert result.error == "scheme is not allowed"


def test_redirect_to_a_private_literal_stops() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"location": "http://10.0.0.5/secret"})

    result = probe_url(
        "http://good.example/start",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert len(seen) == 1
    assert result.ok is False
    assert result.error is not None
    assert "blocked address" in result.error


def test_redirect_to_metadata_address_stops() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            302,
            headers={"location": "http://169.254.169.254/latest/meta-data/"},
        )

    result = probe_url(
        "https://good.example/start",
        resolver=_mapped({"good.example": ["1.1.1.1"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert len(seen) == 1
    assert seen[0].extensions["sni_hostname"] == "good.example"
    assert result.ok is False
    assert result.error is not None
    assert "blocked address" in result.error


def test_redirect_to_a_private_name_stops() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            307,
            headers={"location": "http://internal.example/latest"},
        )

    result = probe_url(
        "http://good.example/start",
        resolver=_mapped(
            {
                "good.example": ["8.8.8.8"],
                "internal.example": ["192.168.1.20"],
            }
        ),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert len(seen) == 1
    assert result.ok is False
    assert result.error is not None
    assert "blocked address" in result.error


def test_relative_redirect_is_resolved_again() -> None:
    """A later lookup that returns a private address is not requested."""
    lookups: list[str] = []
    seen: list[httpx.Request] = []

    def resolve(host: str, port: int) -> list[str]:
        del port
        lookups.append(host)
        if len(lookups) == 1:
            return ["8.8.8.8"]
        return ["10.9.8.7"]

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"location": "/next"})

    result = probe_url(
        "http://good.example/start",
        resolver=resolve,
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert lookups == ["good.example", "good.example"]
    assert len(seen) == 1
    assert result.ok is False
    assert result.error is not None
    assert "blocked address" in result.error


def test_successful_redirect_pins_each_hop() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if len(seen) == 1:
            return httpx.Response(302, headers={"location": "/health"})
        return httpx.Response(200, text="up")

    result = probe_url(
        "https://good.example/start",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert result.ok is True
    assert result.status_code == 200
    assert result.error is None
    assert [request.url.path for request in seen] == ["/start", "/health"]
    for request in seen:
        assert request.url.host == "8.8.8.8"
        assert request.headers["host"] == "good.example"
        assert request.extensions["sni_hostname"] == "good.example"


@pytest.mark.parametrize("url", _SCHEMES)
def test_non_http_schemes_are_rejected(url: str) -> None:
    result = probe_url(
        url,
        resolver=_no_dns,
        transport=httpx.MockTransport(_forbid),
        allowlist=None,
    )

    assert result.ok is False
    assert result.status_code is None
    assert result.error == "scheme is not allowed"


def test_userinfo_is_rejected() -> None:
    result = probe_url(
        "http://user:pass@good.example/",
        resolver=_no_dns,
        transport=httpx.MockTransport(_forbid),
        allowlist=None,
    )

    assert result.ok is False
    assert result.error == "URL userinfo is not allowed"


def test_allowlist_permits_only_listed_hosts() -> None:
    allowlist = parse_host_allowlist("good.example, Example.COM.")
    assert allowlist is not None
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200)

    allowed = probe_url(
        "http://good.example./health",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=allowlist,
    )
    blocked = probe_url(
        "http://other.example/health",
        resolver=_mapped({"other.example": ["1.1.1.1"]}),
        transport=httpx.MockTransport(_forbid),
        allowlist=allowlist,
    )

    assert allowed.ok is True
    assert len(seen) == 1
    assert blocked.ok is False
    assert blocked.error == "host is not on the allowlist"


def test_allowlist_rejects_a_redirect_to_an_unlisted_host() -> None:
    allowlist = parse_host_allowlist("good.example")
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"location": "https://other.example/"})

    result = probe_url(
        "https://good.example/",
        resolver=_mapped({"good.example": ["8.8.8.8"], "other.example": ["1.1.1.1"]}),
        transport=httpx.MockTransport(handler),
        allowlist=allowlist,
    )

    assert len(seen) == 1
    assert result.ok is False
    assert result.error == "host is not on the allowlist"


def test_empty_allowlist_does_not_restrict_hosts() -> None:
    assert parse_host_allowlist("") is None
    assert parse_host_allowlist("  , ") is None


def test_wildcard_allowlist_is_rejected() -> None:
    with pytest.raises(RuntimeError, match="not \\*"):
        parse_host_allowlist("*")
    with pytest.raises(RuntimeError, match="not \\*"):
        parse_host_allowlist("good.example, *")


def test_allowlist_rejects_urls() -> None:
    with pytest.raises(RuntimeError, match="hosts, not URLs"):
        parse_host_allowlist("https://good.example")


@pytest.mark.parametrize(
    ("dns_seconds", "http_seconds", "ok"),
    [(5, 0, False), (2, 4, False), (2, 3, False), (2, 2, True)],
)
def test_dns_and_headers_share_one_deadline(
    monkeypatch: pytest.MonkeyPatch, dns_seconds: int, http_seconds: int, ok: bool
) -> None:
    elapsed = 0
    monkeypatch.setattr(
        "status_monitor.checker.time", SimpleNamespace(monotonic=lambda: elapsed)
    )

    def resolve(host: str, port: int) -> list[str]:
        nonlocal elapsed
        elapsed += dns_seconds
        return ["8.8.8.8"]

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal elapsed
        assert dns_seconds < 5, "DNS already consumed the deadline"
        assert request.extensions["timeout"]["read"] == 5 - dns_seconds
        elapsed += http_seconds
        return httpx.Response(200)

    result = probe_url(
        "https://good.example/",
        resolver=resolve,
        transport=httpx.MockTransport(handler),
        allowlist=None,
        timeout=5,
    )
    assert result.ok is ok
    assert result.error == (None if ok else "timed out")
    assert result.latency_ms == (dns_seconds + http_seconds) * 1000


def test_timeout_is_a_failed_probe() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    result = probe_url(
        "http://good.example/slow",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert result.ok is False
    assert result.status_code is None
    assert result.error == "timed out"
    assert result.latency_ms >= 0


def test_http_error_status_is_stored() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        del request
        return httpx.Response(503)

    result = probe_url(
        "http://good.example/",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
    )

    assert result.ok is False
    assert result.status_code == 503
    assert result.error == "HTTP 503"


def test_redirect_limit() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"location": "/again"})

    result = probe_url(
        "http://good.example/start",
        resolver=_mapped({"good.example": ["8.8.8.8"]}),
        transport=httpx.MockTransport(handler),
        allowlist=None,
        max_redirects=0,
    )

    assert len(seen) == 1
    assert result.ok is False
    assert result.status_code == 302
    assert result.error == "too many redirects"


def test_dns_failure() -> None:
    def resolve(host: str, port: int) -> list[str]:
        del host, port
        raise socket.gaierror("Name or service not known")

    result = probe_url(
        "http://missing.example/",
        resolver=resolve,
        transport=httpx.MockTransport(_forbid),
        allowlist=None,
    )

    assert result.ok is False
    assert result.error == "DNS resolution failed"


def test_resolve_host_reads_getaddrinfo(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_getaddrinfo(
        host: str,
        port: int,
        *args: object,
        **kwargs: object,
    ) -> list[tuple[int, int, int, str, tuple[str, int] | tuple[str, int, int, int]]]:
        del args, kwargs
        assert host == "good.example"
        assert port == 80
        return [
            (socket.AF_INET, socket.SOCK_STREAM, 0, "", ("8.8.8.8", 80)),
            (
                socket.AF_INET6,
                socket.SOCK_STREAM,
                0,
                "",
                ("fe80::1%eth0", 80, 0, 1),
            ),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    assert resolve_host("good.example", 80) == ["8.8.8.8", "fe80::1"]
    assert is_blocked_ip("fe80::1") is True


@pytest.mark.uses_database
def test_run_checks_records_enabled_monitors_only(engine: Engine) -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200)

    with Session(engine) as session:
        session.add_all(
            [
                Monitor(
                    name="Up",
                    url="https://good.example/health",
                    interval_seconds=86400,
                ),
                Monitor(
                    name="Off",
                    url="http://127.0.0.1/",
                    enabled=False,
                ),
            ]
        )
        session.commit()
        saved = run_checks(
            session,
            resolver=_mapped({"good.example": ["8.8.8.8"]}),
            transport=httpx.MockTransport(handler),
            allowlist=None,
        )

    assert len(saved) == 1
    assert saved[0].ok is True
    assert saved[0].status_code == 200
    assert saved[0].error is None
    assert saved[0].latency_ms is not None
    assert saved[0].latency_ms >= 0
    assert saved[0].checked_at is not None
    assert len(seen) == 1
    with Session(engine) as session:
        rows = list(session.scalars(select(Check)).all())
    assert len(rows) == 1
    assert rows[0].monitor_id == saved[0].monitor_id


@pytest.mark.uses_database
def test_run_checks_stores_a_blocked_url_and_a_timeout(engine: Engine) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out", request=request)

    with Session(engine) as session:
        session.add_all(
            [
                Monitor(name="Local", url="http://[::1]/"),
                Monitor(name="Slow", url="http://good.example/slow"),
            ]
        )
        session.commit()
        saved = run_checks(
            session,
            resolver=_mapped({"good.example": ["8.8.8.8"]}),
            transport=httpx.MockTransport(handler),
            allowlist=None,
        )

    assert saved[0].ok is False
    assert saved[1].ok is False
    assert saved[0].error is not None
    assert "blocked address" in saved[0].error
    assert saved[0].status_code is None
    assert saved[1].error == "timed out"
    assert saved[1].status_code is None
    with Session(engine) as session:
        count = len(list(session.scalars(select(Check)).all()))
    assert count == 2


def test_settings_allowlist_is_read_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MONITOR_HOST_ALLOWLIST", "good.example, api.example")

    allowlist = get_monitor_host_allowlist()
    assert allowlist is not None
    assert "good.example" in allowlist
    assert "api.example" in allowlist

    monkeypatch.setenv("MONITOR_HOST_ALLOWLIST", "*")
    with pytest.raises(RuntimeError, match="not \\*"):
        get_monitor_host_allowlist()
