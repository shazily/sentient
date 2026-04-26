"""Sign-in and registration (gated by env flags)."""

from __future__ import annotations

import hashlib
import os
import re
from collections import defaultdict, deque
from time import time
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import AccessRequest, SignupInvite, User, now_utc
from security.user_auth import (
    access_requests_enabled,
    create_access_token,
    create_operator_session_token,
    get_optional_user,
    hash_password,
    operator_login_configured,
    public_registration_enabled,
    require_user,
    user_auth_enabled,
    user_has_active_premium,
    verify_operator_credentials,
    verify_password,
)
from services.llm.factory import load_active_provider
from services.admin_audit import audit_event

router = APIRouter(prefix="/api/auth", tags=["auth"])

_ACCESS_RATE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
_ACCESS_RATE_LIMIT = 10
_ACCESS_RATE_WINDOW_SEC = 3600


def _access_client_ip(request: Request) -> str:
    if (os.getenv("TRUST_X_FORWARDED_FOR") or "").strip().lower() in ("1", "true", "yes", "on"):
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            return xff.split(",")[0].strip()[:80]
    if request.client:
        return (request.client.host or "")[:80]
    return ""


def _access_rate_allow(ip: str) -> bool:
    if not ip:
        return True
    now = time()
    q = _ACCESS_RATE_BUCKETS[ip]
    while q and now - q[0] > _ACCESS_RATE_WINDOW_SEC:
        q.popleft()
    if len(q) >= _ACCESS_RATE_LIMIT:
        return False
    q.append(now)
    return True

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_RESERVED_ADMIN_LOGIN = "admin"
_USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$")


def _normalize_login_email(raw: str) -> str:
    """Allow short names (e.g. admin) when MVP_AUTH_LOCAL_EMAIL_DOMAIN is set (default mvp.local → admin@mvp.local)."""
    s = (raw or "").strip().lower()
    if "@" in s:
        return s
    domain = (os.getenv("MVP_AUTH_LOCAL_EMAIL_DOMAIN") or "mvp.local").strip().lstrip("@") or "mvp.local"
    return f"{s}@{domain}"


def _normalize_username(raw: str) -> str:
    return (raw or "").strip().lower()


def _email_local_part(email: str) -> str:
    return (email or "").split("@", 1)[0].strip().lower()


def _is_reserved_admin_identity(email: str | None, username: str | None = None) -> bool:
    if _normalize_username(username or "") == _RESERVED_ADMIN_LOGIN:
        return True
    return _email_local_part(email or "") == _RESERVED_ADMIN_LOGIN


async def _username_taken(session: AsyncSession, username: str) -> bool:
    target = _normalize_username(username)
    rows = (await session.exec(select(User))).all()
    for row in rows:
        row_username = _normalize_username(row.username or "")
        if row_username and row_username == target:
            return True
    return False


async def _next_unique_username(session: AsyncSession, email: str) -> str:
    base = _email_local_part(email)
    if not _USERNAME_RE.match(base):
        base = re.sub(r"[^a-z0-9._-]", "-", base)
        base = base.strip("._-")
        if len(base) < 3:
            base = "user"
        if len(base) > 64:
            base = base[:64]
    base = _normalize_username(base)
    if not await _username_taken(session, base):
        return base
    for i in range(2, 1000):
        suffix = f"-{i}"
        candidate = f"{base[: max(3, 64 - len(suffix))]}{suffix}"
        if not await _username_taken(session, candidate):
            return candidate
    raise HTTPException(status_code=409, detail="Could not allocate a unique username")


def _invite_token_hash(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class RegisterIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    username: str = Field(min_length=3, max_length=64)
    first_name: str = Field(min_length=1, max_length=80)
    last_name: str = Field(min_length=1, max_length=80)
    organization: str = Field(default="", max_length=200)
    password: str = Field(min_length=8, max_length=256)


class LoginIn(BaseModel):
    email: str
    password: str


class ChangePasswordIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


class OperatorLoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=256)


AccessRequestUseCase = Literal["Research", "For Work", "Just Curious", "I'm a student"]


class AccessRequestIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    first_name: str = Field(min_length=1, max_length=80)
    last_name: str = Field(min_length=1, max_length=80)
    organization: str = Field(default="", max_length=200)
    hear_about_us: str = Field(default="", max_length=4000)
    use_case: AccessRequestUseCase
    message: str = Field(default="", max_length=4000)


class RegisterInviteIn(BaseModel):
    token: str = Field(min_length=10, max_length=500)
    username: str = Field(min_length=3, max_length=64)
    first_name: str = Field(min_length=1, max_length=80)
    last_name: str = Field(min_length=1, max_length=80)
    organization: str = Field(default="", max_length=200)
    password: str = Field(min_length=8, max_length=256)


class ComposerModelIn(BaseModel):
    """Paid-tier override for chat; null or empty clears to the instance default."""

    model: str | None = Field(default=None, max_length=200)


@router.get("/status")
async def auth_status():
    return {
        "user_auth_enabled": user_auth_enabled(),
        "public_registration_enabled": public_registration_enabled(),
        "access_requests_enabled": access_requests_enabled(),
        "operator_login_enabled": operator_login_configured(),
    }


@router.post("/access-request")
async def submit_access_request(payload: AccessRequestIn, request: Request, session: AsyncSession = Depends(get_session)):
    if not access_requests_enabled():
        raise HTTPException(status_code=404, detail="Access requests are not enabled")
    ip = _access_client_ip(request)
    if not _access_rate_allow(ip):
        raise HTTPException(status_code=429, detail="Too many submissions. Try again later.")
    email = payload.email.strip().lower()
    if not _EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email")
    if _is_reserved_admin_identity(email):
        raise HTTPException(status_code=400, detail="The admin username is reserved and cannot be requested")
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if existing:
        raise HTTPException(status_code=409, detail="An account already exists for this email — try signing in.")
    pending = (
        await session.exec(select(AccessRequest).where(col(AccessRequest.email) == email, col(AccessRequest.status) == "pending"))
    ).first()
    if pending:
        return {"received": True, "id": pending.id}
    fn = payload.first_name.strip()
    ln = payload.last_name.strip()
    display_name = f"{fn} {ln}".strip()[:120]
    row = AccessRequest(
        email=email,
        display_name=display_name,
        message=(payload.message or "").strip()[:4000],
        first_name=fn[:80],
        last_name=ln[:80],
        organization=payload.organization.strip()[:200],
        hear_about_us=(payload.hear_about_us or "").strip()[:4000],
        use_case=payload.use_case,
        status="pending",
    )
    session.add(row)
    audit_event(
        session,
        entity_type="access_request",
        entity_id=row.id,
        action="submit",
        message=f"Submitted access request for {email}",
        metadata={"email": email, "use_case": payload.use_case},
    )
    await session.commit()
    await session.refresh(row)
    return {"received": True, "id": row.id}


@router.get("/invite-info")
async def invite_info(token: str, session: AsyncSession = Depends(get_session)):
    if not user_auth_enabled():
        return {"valid": False, "email": None}
    th = _invite_token_hash(token.strip())
    inv = (await session.exec(select(SignupInvite).where(col(SignupInvite.token_hash) == th))).first()
    if not inv or inv.used_at is not None or inv.expires_at < now_utc():
        return {"valid": False, "email": None}
    return {"valid": True, "email": inv.email}


@router.post("/register-invite")
async def register_invite(payload: RegisterInviteIn, session: AsyncSession = Depends(get_session)):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User registration is not enabled")
    th = _invite_token_hash(payload.token.strip())
    inv = (await session.exec(select(SignupInvite).where(col(SignupInvite.token_hash) == th))).first()
    if not inv or inv.used_at is not None or inv.expires_at < now_utc():
        raise HTTPException(status_code=400, detail="Invalid or expired invite")
    email = inv.email.strip().lower()
    username = _normalize_username(payload.username or "")
    first_name = (payload.first_name or "").strip()
    last_name = (payload.last_name or "").strip()
    organization = (payload.organization or "").strip()
    if not _EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid invite email")
    if not _USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="Invalid username (use 3-64 chars: a-z, 0-9, dot, underscore, hyphen)")
    if _is_reserved_admin_identity(email):
        raise HTTPException(status_code=400, detail="The admin username is reserved for the administrator account")
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if existing:
        raise HTTPException(status_code=409, detail="Email already registered")
    if await _username_taken(session, username):
        raise HTTPException(status_code=409, detail="Username already registered")
    user = User(
        email=email,
        username=username,
        first_name=first_name,
        last_name=last_name,
        organization=organization,
        password_hash=hash_password(payload.password),
        is_admin=False,
        subscription_tier="free",
    )
    session.add(user)
    inv.used_at = now_utc()
    await session.commit()
    await session.refresh(user)
    out_tok = create_access_token(user.id)
    return {"access_token": out_tok, "token_type": "bearer", "user": _user_out(user)}


@router.post("/operator-login")
async def operator_login(payload: OperatorLoginIn):
    """Owner Setup session (JWT in x-operator-token). Configure OPERATOR_USERNAME + OPERATOR_PASSWORD or OPERATOR_PASSWORD_HASH."""
    if not operator_login_configured():
        raise HTTPException(status_code=404, detail="Operator login is not configured")
    if not verify_operator_credentials(payload.username, payload.password):
        raise HTTPException(status_code=401, detail="Invalid operator credentials")
    token = create_operator_session_token(payload.username.strip())
    return {"operator_token": token, "token_type": "operator"}


@router.post("/register")
async def register(payload: RegisterIn, session: AsyncSession = Depends(get_session)):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User registration is not enabled")
    if not public_registration_enabled():
        raise HTTPException(status_code=403, detail="Public registration is closed")
    email = payload.email.strip().lower()
    username = _normalize_username(payload.username or "")
    first_name = (payload.first_name or "").strip()
    last_name = (payload.last_name or "").strip()
    organization = (payload.organization or "").strip()
    if not _EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email")
    if not _USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="Invalid username (use 3-64 chars: a-z, 0-9, dot, underscore, hyphen)")
    if _is_reserved_admin_identity(email, username):
        raise HTTPException(status_code=400, detail="The admin username is reserved for the administrator account")
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if existing:
        raise HTTPException(status_code=409, detail="Email already registered")
    if await _username_taken(session, username):
        raise HTTPException(status_code=409, detail="Username already registered")
    user = User(
        email=email,
        username=username,
        first_name=first_name,
        last_name=last_name,
        organization=organization,
        password_hash=hash_password(payload.password),
        is_admin=False,
        subscription_tier="free",
    )
    session.add(user)
    await session.commit()
    await session.refresh(user)
    token = create_access_token(user.id)
    return {"access_token": token, "token_type": "bearer", "user": _user_out(user)}


@router.post("/login")
async def login(payload: LoginIn, session: AsyncSession = Depends(get_session)):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User sign-in is not enabled")
    raw_login = (payload.email or "").strip().lower()
    user: User | None = None
    if raw_login and "@" not in raw_login:
        user = (await session.exec(select(User).where(col(User.username) == raw_login))).first()
    email = _normalize_login_email(payload.email)
    if not _EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email or username")
    if user is None:
        user = (await session.exec(select(User).where(col(User.email) == email))).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    if not user.is_active:
        raise HTTPException(
            status_code=403,
            detail="This account has been deactivated. Ask your administrator to reactivate it.",
        )
    token = create_access_token(user.id)
    return {"access_token": token, "token_type": "bearer", "user": _user_out(user)}


@router.get("/me")
async def me(user: Annotated[User | None, Depends(get_optional_user)]):
    if not user_auth_enabled():
        return {"authenticated": False, "user": None}
    if not user:
        return {"authenticated": False, "user": None}
    return {"authenticated": True, "user": _user_out(user)}


@router.patch("/me/password")
async def change_my_password(
    payload: ChangePasswordIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_user),
):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User auth is not enabled")
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    user.password_hash = hash_password(payload.new_password)
    session.add(user)
    await session.commit()
    return {"ok": True}


def _is_premium_tier(user: User) -> bool:
    return user_has_active_premium(user)


@router.get("/composer-models")
async def composer_models(session: AsyncSession = Depends(get_session), user: User = Depends(require_user)):
    """Catalog from the active LLM provider; premium accounts only (used by Research composer)."""
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User auth is not enabled")
    if not _is_premium_tier(user):
        raise HTTPException(status_code=403, detail="Active premium subscription required to choose a composer model")
    provider, default_model = await load_active_provider(session)
    if not provider or not default_model:
        return {"models": [], "default_model": None, "preferred": user.preferred_chat_model}
    try:
        models = await provider.list_models()
    except Exception:
        models = []
    return {"models": models, "default_model": default_model, "preferred": user.preferred_chat_model}


@router.patch("/me/composer-model")
async def patch_composer_model(
    payload: ComposerModelIn,
    session: AsyncSession = Depends(get_session),
    user: User = Depends(require_user),
):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User auth is not enabled")
    if not _is_premium_tier(user):
        raise HTTPException(status_code=403, detail="Active premium subscription required to choose a composer model")
    raw = (payload.model or "").strip()
    if not raw:
        user.preferred_chat_model = None
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return {"ok": True, "preferred_chat_model": None}

    provider, default_model = await load_active_provider(session)
    if not provider or not default_model:
        raise HTTPException(status_code=400, detail="No active LLM provider configured")
    try:
        models = await provider.list_models()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not list models: {exc}") from exc
    if models:
        if raw not in models:
            raise HTTPException(status_code=400, detail="Model is not in the provider catalog")
    elif raw != default_model:
        raise HTTPException(
            status_code=400,
            detail="Could not verify model catalog; only the instance default is allowed right now",
        )

    user.preferred_chat_model = raw
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return {"ok": True, "preferred_chat_model": user.preferred_chat_model}


def _setup_access_for_user(user: User) -> dict:
    if user.is_admin:
        return {"models": True, "system": True, "user_admin_tab": True}
    if user_has_active_premium(user):
        return {"models": True, "system": False, "user_admin_tab": False}
    return {"models": False, "system": False, "user_admin_tab": False}


def _user_out(user: User) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "username": user.username or _email_local_part(user.email),
        "first_name": user.first_name or "",
        "last_name": user.last_name or "",
        "organization": user.organization or "",
        "subscription_tier": user.subscription_tier,
        "premium_expires_at": user.premium_expires_at.isoformat() if user.premium_expires_at else None,
        "premium_active": user_has_active_premium(user),
        "is_admin": user.is_admin,
        "preferred_chat_model": user.preferred_chat_model,
        "setup_access": _setup_access_for_user(user),
    }
