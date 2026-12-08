"""Admin login."""

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from status_monitor.config import get_token_ttl_minutes
from status_monitor.models import User
from status_monitor.rate_limit import client_address, login_limiter
from status_monitor.security import DbSession, create_access_token, verify_password

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    """Email and password. Extra fields are rejected."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=128)


class TokenResponse(BaseModel):
    """Bearer token. The password is not included."""

    access_token: str
    token_type: str
    expires_in: int


@router.post("/login", response_model=TokenResponse)
def login(
    request: Request,
    response: Response,
    body: LoginRequest,
    session: DbSession,
) -> TokenResponse:
    """Exchange an email and password for a short-lived JWT.

    Unknown emails and wrong passwords return the same message. Ten attempts
    per minute per socket address; the eleventh returns 429. The limiter is
    in memory and applies to this process only.
    """
    retry_after = login_limiter.check(client_address(request))
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many login attempts. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )
    email = body.email.strip().lower()
    user = session.scalar(select(User).where(User.email == email))
    hashed = user.hashed_password if user is not None else None
    # Always verify. `or` would skip the placeholder check for an unknown email.
    password_ok = verify_password(body.password, hashed)
    if user is None or not password_ok:
        raise HTTPException(status_code=401, detail="Incorrect email or password")
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    return TokenResponse(
        access_token=create_access_token(user.email),
        token_type="bearer",
        expires_in=get_token_ttl_minutes() * 60,
    )
