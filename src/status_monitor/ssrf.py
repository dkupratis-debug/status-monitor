"""Decide whether a monitor URL is safe to request.

The checker connects to an address returned here. It does not resolve the
name again for that hop, which is what stops a DNS rebinding between the
check and the TCP connection.
"""

import ipaddress
import socket
from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import urlsplit

Resolver = Callable[[str, int], list[str]]

# Python 3.12 does not treat RFC 6598 shared space as private. It is not
# globally routable, and cloud networks use it, so it is blocked explicitly.
# The NAT64 well-known prefix is also reserved; it is listed so the reason
# is visible next to the metadata addresses.
_EXTRA_BLOCKED = (
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("64:ff9b::/96"),
)
_METADATA_IPS = frozenset(
    {
        ipaddress.ip_address("169.254.169.254"),
        ipaddress.ip_address("fd00:ec2::254"),
    }
)


class URLRejected(Exception):
    """The URL failed a check. The message is safe to store on a Check row."""


def has_url_controls(value: str) -> bool:
    """Detect raw ASCII controls before URL parsers can discard them."""
    return any(ord(char) < 32 or ord(char) == 127 for char in value)


@dataclass(frozen=True)
class ResolvedURL:
    """A URL that passed the checks, and the address to connect to."""

    logical_url: str
    scheme: str
    host: str
    port: int
    path: str
    query: str
    ip: str

    @property
    def host_header(self) -> str:
        """Host header value. The TCP connection uses ``ip``, not this name."""
        display = f"[{self.host}]" if ":" in self.host else self.host
        default_port = 443 if self.scheme == "https" else 80
        if self.port == default_port:
            return display
        return f"{display}:{self.port}"

    @property
    def sni_hostname(self) -> str | None:
        """Name for TLS, or ``None`` when the URL host is already an address."""
        try:
            ipaddress.ip_address(self.host)
        except ValueError:
            return self.host
        return None

    @property
    def pinned_url(self) -> str:
        """Request URL whose host is the validated address."""
        ip_host = f"[{self.ip}]" if ":" in self.ip else self.ip
        path = self.path if self.path.startswith("/") else f"/{self.path}"
        return f"{self.scheme}://{ip_host}:{self.port}{path}" + (
            f"?{self.query}" if self.query else ""
        )


def is_blocked_ip(value: str) -> bool:
    """Return whether an address must not be connected to.

    An unparseable value is blocked. IPv4-mapped IPv6 is judged as the
    embedded IPv4 address. Metadata addresses are blocked even if a future
    library stops classifying them as link-local or private.
    """
    text = value.strip().split("%", 1)[0]
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return True
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    if address in _METADATA_IPS:
        return True
    if any(
        address.version == network.version and address in network
        for network in _EXTRA_BLOCKED
    ):
        return True
    return bool(
        address.is_loopback
        or address.is_private
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    )


def host_forms(host: str) -> frozenset[str]:
    """Return lowercase forms of a host, including IDNA and a stripped dot."""
    normalized = host.strip().lower().rstrip(".")
    forms = {normalized}
    try:
        ascii_host = normalized.encode("idna").decode("ascii")
    except UnicodeError:
        ascii_host = normalized
    forms.add(ascii_host)
    try:
        forms.add(ascii_host.encode("ascii").decode("idna").rstrip("."))
    except UnicodeError:
        pass
    return frozenset(form.rstrip(".") for form in forms if form)


def parse_host_allowlist(raw: str) -> frozenset[str] | None:
    """Parse ``MONITOR_HOST_ALLOWLIST``.

    ``None`` means the variable does not restrict hosts. A value restricts
    the checker to those exact hosts. ``*`` and URL-shaped entries are
    configuration errors.
    """
    parts = [part.strip() for part in raw.split(",") if part.strip()]
    if not parts:
        return None
    if any(part == "*" for part in parts):
        raise RuntimeError("MONITOR_HOST_ALLOWLIST must list explicit hosts, not *")
    forms: set[str] = set()
    for part in parts:
        if "://" in part or "/" in part:
            raise RuntimeError("MONITOR_HOST_ALLOWLIST entries are hosts, not URLs")
        parsed = host_forms(part)
        if not parsed:
            raise RuntimeError("MONITOR_HOST_ALLOWLIST has an empty host")
        forms.update(parsed)
    return frozenset(forms)


def resolve_host(host: str, port: int) -> list[str]:
    """Resolve ``host`` with the system resolver. Zone indexes are removed.

    The caller checks every returned address. The checker then connects to
    one of them instead of asking the OS to resolve the name again.
    """
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise URLRejected("DNS resolution failed") from exc
    addresses: dict[str, None] = {}
    for info in infos:
        ip = str(info[4][0]).split("%", 1)[0]
        addresses.setdefault(ip, None)
    if not addresses:
        raise URLRejected("DNS resolution failed")
    return list(addresses)


def _literal_ip(host: str) -> str | None:
    try:
        return str(ipaddress.ip_address(host))
    except ValueError:
        return None


def _select_ip(host: str, port: int, resolver: Resolver) -> str:
    literal = _literal_ip(host)
    if literal is not None:
        if is_blocked_ip(literal):
            raise URLRejected("host is a blocked address")
        return literal
    try:
        addresses = resolver(host, port)
    except URLRejected:
        raise
    except OSError as exc:
        raise URLRejected("DNS resolution failed") from exc
    if not addresses:
        raise URLRejected("DNS resolution failed")
    if any(is_blocked_ip(address) for address in addresses):
        raise URLRejected("host resolves to a blocked address")
    return addresses[0]


def validate_url(
    url: str,
    *,
    resolver: Resolver | None = None,
    allowlist: frozenset[str] | None = None,
) -> ResolvedURL:
    """Accept an http(s) URL and choose one validated address.

    Every address from DNS must be acceptable. One blocked address rejects
    the host, including when another address is public. ``resolver`` is
    read at call time when omitted, so tests can replace ``resolve_host``.
    """
    if has_url_controls(url):
        raise URLRejected("URL contains control characters")
    if resolver is None:
        resolver = resolve_host
    try:
        parsed = urlsplit(url.strip())
        parsed_port = parsed.port
    except ValueError as exc:
        raise URLRejected("URL is not allowed") from exc
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        raise URLRejected("scheme is not allowed")
    if parsed.username is not None or parsed.password is not None:
        raise URLRejected("URL userinfo is not allowed")
    host = parsed.hostname
    if host is None or host == "":
        raise URLRejected("URL host is missing")
    if any(character in host for character in " \t\r\n/\\"):
        raise URLRejected("URL host is not allowed")
    try:
        forms = host_forms(host)
    except UnicodeError as exc:
        raise URLRejected("URL host is not allowed") from exc
    if not forms:
        raise URLRejected("URL host is missing")
    if allowlist is not None and forms.isdisjoint(allowlist):
        raise URLRejected("host is not on the allowlist")
    # host_forms strips a trailing dot and lowercases. Use the ASCII form
    # for DNS, the Host header, and SNI.
    try:
        ascii_host = host.strip().lower().rstrip(".").encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise URLRejected("URL host is not allowed") from exc
    if parsed_port is None:
        port = 443 if scheme == "https" else 80
    else:
        port = parsed_port
    ip = _select_ip(ascii_host, port, resolver)
    path = parsed.path or "/"
    logical = f"{scheme}://{parsed.netloc}{path}"
    if parsed.query:
        logical = f"{logical}?{parsed.query}"
    return ResolvedURL(
        logical_url=logical,
        scheme=scheme,
        host=ascii_host,
        port=port,
        path=path,
        query=parsed.query,
        ip=ip,
    )
