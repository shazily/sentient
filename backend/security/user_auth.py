"""End-user JWT auth (optional; enable with USER_AUTH_ENABLED=1)."""

from __future__ import annotations

import ipaddress
import os
from datetime import datetime, timedelta, timezone
from typing import Annotated

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import User

JWT_ALG = "HS256"
bearer_scheme = HTTPBearer(auto_error=False)


def user_auth_enabled() -> bool:
    return (os.getenv("USER_AUTH_ENABLED") or "").strip().lower() in ("1", "true", "yes", "on")


def public_registration_enabled() -> bool:
    return (os.getenv("PUBLIC_USER_REGISTRATION") or "").strip().lower() in ("1", "true", "yes", "on")


def access_requests_enabled() -> bool:
    """Invitation-style onboarding: request form when accounts are on but open registration is off."""
    return user_auth_enabled() and not public_registration_enabled()


def admin_network_enforced() -> bool:
    return (os.getenv("ADMIN_ENFORCE_PRIVATE_NETWORK") or "").strip().lower() in ("1", "true", "yes", "on")


def trust_x_forwarded_for() -> bool:
    return (os.getenv("TRUST_X_FORWARDED_FOR") or "").strip().lower() in ("1", "true", "yes", "on")


def _jwt_secret() -> str:
    s = (os.getenv("SECRET_KEY") or "").strip()
    if not s:
        raise RuntimeError("SECRET_KEY is required for JWT")
    return s


def jwt_expire_days() -> int:
    try:
        return max(1, min(int(os.getenv("JWT_EXPIRE_DAYS", "14")), 365))
    except ValueError:
        return 14


def client_host(request: Request) -> str:
    if trust_x_forwarded_for():
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            return xff.split(",")[0].strip()
    if request.client:
        return request.client.host or ""
    return ""


def assert_admin_request_from_trusted_network(request: Request) -> None:
    """When ADMIN_ENFORCE_PRIVATE_NETWORK=1, admin routes reject non-loopback / non-RFC1918 clients."""
    if not admin_network_enforced():
        return
    host = client_host(request)
    try:
        ip = ipaddress.ip_address(host)
    except ValueError as exc:
        raise HTTPException(status_code=403, detail="Admin requires a trusted client network address") from exc
    if not (ip.is_loopback or ip.is_private):
        raise HTTPException(
            status_code=403,
            detail="Admin API is restricted to loopback or private networks (set ADMIN_ENFORCE_PRIVATE_NETWORK=0 to disable)",
        )


def admin_token_valid(x_admin_token: str | None) -> bool:
    expected = (os.getenv("ADMIN_TOKEN") or "").strip()
    if not expected:
        return True
    return (x_admin_token or "").strip() == expected


def hash_password(plain: str) -> str:
    return bcrypt.hashpw(plain.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("ascii")


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("ascii"))
    except ValueError:
        return False


def user_has_active_premium(user: User | None) -> bool:
    if not user:
        return False
    if (user.subscription_tier or "").strip().lower() != "premium":
        return False
    if user.premium_expires_at is None:
        return False
    return user.premium_expires_at > datetime.utcnow()


def create_access_token(user_id: str) -> str:
    exp = datetime.now(timezone.utc) + timedelta(days=jwt_expire_days())
    return jwt.encode({"sub": user_id, "exp": exp}, _jwt_secret(), algorithm=JWT_ALG)


def operator_login_configured() -> bool:
    """Username + password (or password hash) for owner Setup login — separate from end-user accounts."""
    u = (os.getenv("OPERATOR_USERNAME") or "").strip()
    if not u:
        return False
    if (os.getenv("OPERATOR_PASSWORD_HASH") or "").strip():
        return True
    return bool((os.getenv("OPERATOR_PASSWORD") or "").strip())


def verify_operator_credentials(username: str, password: str) -> bool:
    expect_user = (os.getenv("OPERATOR_USERNAME") or "").strip()
    if (username or "").strip() != expect_user:
        return False
    ph = (os.getenv("OPERATOR_PASSWORD_HASH") or "").strip()
    if ph:
        return verify_password(password, ph)
    plain = (os.getenv("OPERATOR_PASSWORD") or "").strip()
    return bool(plain) and password == plain


def operator_session_hours() -> int:
    try:
        return max(1, min(int(os.getenv("OPERATOR_SESSION_HOURS", "12")), 168))
    except ValueError:
        return 12


def create_operator_session_token(username: str) -> str:
    exp = datetime.now(timezone.utc) + timedelta(hours=operator_session_hours())
    return jwt.encode(
        {"aud": "operator", "sub": (username or "").strip(), "exp": exp},
        _jwt_secret(),
        algorithm=JWT_ALG,
    )


def verify_operator_session_token(token: str | None) -> bool:
    if not token or not str(token).strip():
        return False
    try:
        jwt.decode(
            str(token).strip(),
            _jwt_secret(),
            algorithms=[JWT_ALG],
            audience="operator",
        )
        return True
    except jwt.PyJWTError:
        return False


def decode_user_id(token: str) -> str | None:
    try:
        payload = jwt.decode(token, _jwt_secret(), algorithms=[JWT_ALG])
        sub = payload.get("sub")
        return str(sub).strip() if sub else None
    except jwt.PyJWTError:
        return None


async def get_optional_user(
    session: Annotated[AsyncSession, Depends(get_session)],
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> User | None:
    if not creds or creds.scheme.lower() != "bearer":
        return None
    uid = decode_user_id(creds.credentials)
    if not uid:
        return None
    user = await session.get(User, uid)
    if not user or not user.is_active:
        return None
    return user


async def require_user(user: Annotated[User | None, Depends(get_optional_user)]) -> User:
    if not user:
        raise HTTPException(status_code=401, detail="Sign in required")
    return user
