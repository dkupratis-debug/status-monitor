"""Collect real observations when the service starts and while it is awake."""

import asyncio
import logging

from status_monitor.checker import run_checks
from status_monitor.config import CHECK_PERIOD
from status_monitor.db import get_session_factory

logger = logging.getLogger(__name__)


def _check_due_monitors() -> float:
    """Close the transaction and connection before waiting for the next pass."""
    try:
        with get_session_factory()() as session:
            checks = run_checks(session, due_only=True)
    except Exception as exc:
        # Database and transport errors may contain private configuration.
        logger.warning(
            "Scheduled pass failed (%s), retrying in 60s", type(exc).__name__
        )
        return 60
    if not checks:
        # A restart or overlapping workflow may occur mid-interval.
        return 60
    logger.info("Recorded %d scheduled monitor checks", len(checks))
    return CHECK_PERIOD.total_seconds()


async def run_scheduler(stop: asyncio.Event) -> None:
    """Run one pass at a time. A transient failure must not stop the timer."""
    while not stop.is_set():
        delay = await asyncio.to_thread(_check_due_monitors)
        try:
            await asyncio.wait_for(stop.wait(), timeout=delay)
        except TimeoutError:
            continue
