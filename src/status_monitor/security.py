"""Argon2id passwords and short-lived HS256 tokens.

The hasher is argon2-cffi's PasswordHasher, which uses Argon2id by default.
A missing user still runs a verify against a placeholder hash so the login
response does not return early. Tokens require an ``exp`` claim. The admin
is loaded from the database; the token is not trusted for anything else.
"""

from datetime import UTC, datetime, timedelta
from typing import Annotated, NoReturn

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt.exceptions import ExpiredSignatureError, InvalidTokenError
from sqlalchemy import select
from sqlalchemy.orm import Session

from status_monitor.config import get_secret_key, get_token_ttl_minutes
from status_monitor.db import get_session
from status_monitor.models import User

_hasher = PasswordHasher()
_placeholder_hash: str | None = None
_ALGORITHM = "HS256"
_bearer = HTTPBearer(auto_error=False)

DbSession = Annotated[Session, Depends(get_session)]


def hash_password(password: str) -> str:
    """Return an Argon2id hash. The password is not stored."""
    return _hasher.hash(password)


def verify_password(password: str, hashed: str | None) -> bool:
    """Return whether ``password`` matches ``hashed``.

    A missing hash still runs a verification so unknown emails are not faster.
    """
    candidate = hashed if hashed else _placeholder()
    try:
        _hasher.verify(candidate, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False
    return hashed is not None


def create_access_token(email: str) -> str:
    """Sign a token that expires after the configured number of minutes."""
    expires = datetime.now(UTC) + timedelta(minutes=get_token_ttl_minutes())
    payload = {"sub": email, "exp": expires}
    token = jwt.encode(payload, get_secret_key(), algorithm=_ALGORITHM)
    if not isinstance(token, str):
        raise RuntimeError("JWT encoder did not return a string")
    return token


def get_current_admin(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    session: DbSession,
) -> User:
    """Return the admin named by a valid bearer token, or raise 401."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        _unauthorized("Could not validate credentials")
    email = _email_from_token(credentials.credentials)
    user = session.scalar(select(User).where(User.email == email))
    if user is None:
        _unauthorized("Could not validate credentials")
    return user


CurrentAdmin = Annotated[User, Depends(get_current_admin)]


def _placeholder() -> str:
    global _placeholder_hash
    if _placeholder_hash is None:
        _placeholder_hash = _hasher.hash("placeholder-not-a-password")
    return _placeholder_hash


def _email_from_token(token: str) -> str:
    try:
        payload = jwt.decode(
            token,
            get_secret_key(),
            algorithms=[_ALGORITHM],
            options={"require": ["exp", "sub"]},
        )
    except ExpiredSignatureError:
        _unauthorized("Token has expired")
    except InvalidTokenError:
        _unauthorized("Could not validate credentials")
    subject = payload.get("sub")
    if not isinstance(subject, str) or subject.strip() == "":
        _unauthorized("Could not validate credentials")
    return subject.strip().lower()


def _unauthorized(detail: str) -> NoReturn:
    raise HTTPException(
        status_code=401,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )
