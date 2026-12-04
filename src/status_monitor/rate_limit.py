"""In-memory login limiter.

One process, one window. A restart clears the counts. This matches a single
instance and does not coordinate across more than one process. The address
is the socket peer unless ``TRUST_PROXY`` is on. Then the rightmost
``X-Forwarded-For`` entry is used, because that is the address a single
reverse proxy appended. Earlier entries are whatever the client sent.
"""

import threading
import time

from starlette.requests import Request

from status_monitor.config import trust_proxy

LOGIN_LIMIT = 10
LOGIN_WINDOW_SECONDS = 60


class LoginLimiter:
    """Sliding window of login attempts keyed by client address."""

    def __init__(self, limit: int, window_seconds: int) -> None:
        self.limit = limit
        self.window_seconds = window_seconds
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str, now: float | None = None) -> int | None:
        """Record an attempt. Return Retry-After seconds when over the limit."""
        moment = time.monotonic() if now is None else now
        with self._lock:
            recent = [
                stamp
                for stamp in self._hits.get(key, [])
                if moment - stamp < self.window_seconds
            ]
            if len(recent) >= self.limit:
                self._hits[key] = recent
                retry = int(self.window_seconds - (moment - recent[0])) + 1
                return max(retry, 1)
            recent.append(moment)
            self._hits[key] = recent
            return None

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


login_limiter = LoginLimiter(LOGIN_LIMIT, LOGIN_WINDOW_SECONDS)


def client_address(request: Request) -> str:
    """Address used to bucket login attempts."""
    if trust_proxy():
        forwarded = request.headers.get("x-forwarded-for", "")
        parts = [part.strip() for part in forwarded.split(",") if part.strip()]
        if parts:
            return parts[-1]
    if request.client is None or not request.client.host:
        return "unknown"
    return request.client.host
