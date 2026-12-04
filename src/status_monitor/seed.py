"""Create the first admin, and the documented demo data when asked.

Run ``python -m status_monitor.seed`` after migrations. ``ADMIN_EMAIL`` and
``ADMIN_PASSWORD`` create that user when the email is missing. The password
of an existing user is left unchanged. ``DEMO_MODE`` also ensures the
published demo account and the two seeded monitors. Re-running the command
resets the demo password to the documented value and recreates a missing
seeded monitor. It does not delete monitors someone added.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from status_monitor.config import demo_mode, get_admin_email, get_admin_password
from status_monitor.db import get_session_factory
from status_monitor.demo import DEMO_EMAIL, DEMO_MONITORS, DEMO_PASSWORD
from status_monitor.models import Monitor, User
from status_monitor.security import hash_password


def ensure_user(session: Session, email: str, password: str, *, reset: bool) -> None:
    """Insert ``email`` or, when ``reset`` is set, replace its password hash."""
    normalized = email.strip().lower()
    existing = session.scalar(select(User).where(User.email == normalized))
    if existing is None:
        session.add(User(email=normalized, hashed_password=hash_password(password)))
        return
    if reset:
        existing.hashed_password = hash_password(password)


def ensure_demo_monitors(session: Session) -> None:
    """Insert any missing seeded demo monitors. Existing rows stay."""
    for name, url, interval in DEMO_MONITORS:
        existing = session.scalar(
            select(Monitor).where(Monitor.seeded.is_(True), Monitor.url == url)
        )
        if existing is None:
            session.add(
                Monitor(
                    name=name,
                    url=url,
                    enabled=True,
                    interval_seconds=interval,
                    seeded=True,
                )
            )


def seed(session: Session) -> None:
    """Apply env-based admin creation and, in demo mode, the fake account."""
    email = get_admin_email()
    password = get_admin_password()
    if email and password:
        if len(password) < 8:
            raise RuntimeError("ADMIN_PASSWORD must be at least 8 characters")
        ensure_user(session, email, password, reset=False)
    elif email or password:
        raise RuntimeError("Set both ADMIN_EMAIL and ADMIN_PASSWORD, or neither")
    if demo_mode():
        ensure_user(session, DEMO_EMAIL, DEMO_PASSWORD, reset=True)
        ensure_demo_monitors(session)
    session.commit()


def main() -> None:
    """Seed from the environment. Passwords are not printed."""
    session = get_session_factory()()
    try:
        seed(session)
    finally:
        session.close()
    print("Seed finished.")


if __name__ == "__main__":
    main()
