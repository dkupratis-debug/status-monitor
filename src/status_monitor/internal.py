"""Shared-secret trigger for one check pass.

``RUN_CHECKS_TOKEN`` is compared with SHA-256 digests so a shorter or longer
header does not return before the comparison. The response is counts only.
"""

import hashlib
import hmac
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException

from status_monitor.checker import run_checks
from status_monitor.config import check_scheduler_enabled, get_run_checks_token
from status_monitor.schemas import RunChecksSummary
from status_monitor.security import DbSession

router = APIRouter(tags=["internal"])


def tokens_match(provided: str, expected: str) -> bool:
    """Return whether the two secrets match.

    Both sides are hashed first. The digests have the same length, so the
    comparison does not return early because one secret is shorter.
    """
    return hmac.compare_digest(
        hashlib.sha256(provided.encode()).digest(),
        hashlib.sha256(expected.encode()).digest(),
    )


@router.post("/internal/run-checks", response_model=RunChecksSummary)
def run_checks_now(
    session: DbSession,
    x_run_checks_token: Annotated[str | None, Header()] = None,
) -> RunChecksSummary:
    """Run enabled monitors, skipping recent checks when the timer is active.

    A missing configuration is 503. A missing or wrong
    ``X-Run-Checks-Token`` is 401. Both failures use one message.
    """
    expected = get_run_checks_token()
    if expected is None:
        raise HTTPException(
            status_code=503,
            detail="RUN_CHECKS_TOKEN is not configured",
        )
    provided = "" if x_run_checks_token is None else x_run_checks_token
    if not tokens_match(provided, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
    checks = run_checks(session, due_only=check_scheduler_enabled())
    ok = sum(1 for check in checks if check.ok)
    return RunChecksSummary(checked=len(checks), ok=ok, failed=len(checks) - ok)
