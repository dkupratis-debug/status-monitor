"""Persisted monitors, checks, incidents, and admin users.

Authenticated routes create and change monitors and add incident notes.
``checker.run_checks`` inserts Check rows and opens or resolves incidents.
``POST /internal/run-checks`` calls it.
"""

from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    false,
    func,
    text,
    true,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Monitor(Base):
    """One URL ``checker.run_checks`` will probe while ``enabled`` is true."""

    __tablename__ = "monitors"
    __table_args__ = (
        CheckConstraint(
            "interval_seconds > 0",
            name="ck_monitors_interval_seconds_positive",
        ),
        CheckConstraint("length(name) > 0", name="ck_monitors_name_not_blank"),
        CheckConstraint("length(url) > 0", name="ck_monitors_url_not_blank"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    url: Mapped[str] = mapped_column(String(2048))
    enabled: Mapped[bool] = mapped_column(
        Boolean,
        default=True,
        server_default=true(),
    )
    interval_seconds: Mapped[int] = mapped_column(
        Integer,
        default=300,
        server_default=text("300"),
    )
    seeded: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default=false(),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )


class Check(Base):
    """One probe of a monitor. ``checker.run_checks`` inserts these rows."""

    __tablename__ = "checks"
    __table_args__ = (
        CheckConstraint(
            "latency_ms IS NULL OR latency_ms >= 0",
            name="ck_checks_latency_ms_non_negative",
        ),
        Index("ix_checks_monitor_id_checked_at", "monitor_id", "checked_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    monitor_id: Mapped[int] = mapped_column(
        ForeignKey("monitors.id", name="fk_checks_monitor_id", ondelete="CASCADE"),
    )
    checked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
    ok: Mapped[bool] = mapped_column(Boolean)
    status_code: Mapped[int | None] = mapped_column(Integer, default=None)
    latency_ms: Mapped[int | None] = mapped_column(Integer, default=None)
    error: Mapped[str | None] = mapped_column(Text, default=None)


class Incident(Base):
    """One open or resolved stretch of consecutive failures for a monitor.

    At most one row per monitor has ``resolved_at`` null. ``last_error`` is
    stored for a later admin view and is not part of the public API.
    """

    __tablename__ = "incidents"
    __table_args__ = (
        Index(
            "uq_incidents_one_open_per_monitor",
            "monitor_id",
            unique=True,
            postgresql_where=text("resolved_at IS NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    monitor_id: Mapped[int] = mapped_column(
        ForeignKey(
            "monitors.id",
            name="fk_incidents_monitor_id",
            ondelete="CASCADE",
        ),
        index=True,
    )
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
    resolved_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=None,
    )
    last_error: Mapped[str | None] = mapped_column(Text, default=None)
    notes: Mapped[str | None] = mapped_column(Text, default=None)


class User(Base):
    """An administrator. Passwords are stored only as Argon2id hashes."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True)
    hashed_password: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
