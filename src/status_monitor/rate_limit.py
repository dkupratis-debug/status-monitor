"""In-memory login limiter.

One process, one window. A restart clears the counts. This matches a single
instance and does not coordinate across more than one process. The address
is the socket peer. Forwarded headers are ignored, so a caller cannot pick
a fresh bucket by setting them.
"""

import threading
import time

from starlette.requests import Request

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
    """Socket peer used to bucket login attempts."""
    if request.client is None or not request.client.host:
        return "unknown"
    return request.client.host
