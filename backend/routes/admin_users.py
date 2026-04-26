"""Administrator-only user provisioning (premium accounts)."""

from __future__ import annotations

from datetime import datetime, timedelta
import os
import re
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import User
from security.setup_rbac import require_instance_owner
from security.user_auth import get_optional_user, hash_password, user_auth_enabled
from services.admin_audit import audit_event

router = APIRouter(prefix="/api/admin/users", tags=["admin-users"])

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_ALLOWED_TIERS = frozenset({"free", "premium"})
_ALLOWED_PREMIUM_DAYS = frozenset({30, 60, 90, 365})
_RESERVED_ADMIN_LOGIN = "admin"
_USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$")


class CreatePremiumUserIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    username: str = Field(min_length=3, max_length=64)
    first_name: str = Field(min_length=1, max_length=80)
    last_name: str = Field(min_length=1, max_length=80)
    organization: str = Field(default="", max_length=200)
    password: str = Field(min_length=8, max_length=256)
    is_admin: bool = False
    premium_days: int = Field(default=30)


class PatchUserIn(BaseModel):
    email: str | None = Field(default=None, min_length=3, max_length=254)
    username: str | None = Field(default=None, min_length=3, max_length=64)
    first_name: str | None = Field(default=None, min_length=1, max_length=80)
    last_name: str | None = Field(default=None, min_length=1, max_length=80)
    organization: str | None = Field(default=None, max_length=200)
    password: str | None = Field(default=None, min_length=8, max_length=256)
    is_admin: bool | None = None
    is_active: bool | None = None
    subscription_tier: str | None = Field(default=None, max_length=32)
    premium_days: int | None = None


def _serialize_user(u: User) -> dict:
    is_reserved_admin = _is_reserved_admin_identity(u.email, u.username)
    premium_active = (
        (u.subscription_tier or "").strip().lower() == "premium"
        and (is_reserved_admin or (u.premium_expires_at is not None and u.premium_expires_at > datetime.utcnow()))
    )
    return {
        "id": u.id,
        "email": u.email,
        "username": u.username or _email_local_part(u.email),
        "first_name": u.first_name or "",
        "last_name": u.last_name or "",
        "organization": u.organization or "",
        "is_reserved_admin": is_reserved_admin,
        "is_admin": u.is_admin,
        "is_active": u.is_active,
        "subscription_tier": u.subscription_tier,
        "premium_expires_at": u.premium_expires_at.isoformat() if u.premium_expires_at else None,
        "premium_active": premium_active,
        "created_at": u.created_at.isoformat() if u.created_at else None,
    }


def _actor_label(actor: User | None) -> str:
    if actor and actor.email:
        return actor.email
    return "instance_owner"


def _email_local_part(email: str) -> str:
    return (email or "").split("@", 1)[0].strip().lower()


def _normalize_username(raw: str) -> str:
    return (raw or "").strip().lower()


def _is_reserved_admin_identity(email: str | None, username: str | None) -> bool:
    if _normalize_username(username) == _RESERVED_ADMIN_LOGIN:
        return True
    return _email_local_part(email or "") == _RESERVED_ADMIN_LOGIN


def _default_local_domain() -> str:
    return (os.getenv("MVP_AUTH_LOCAL_EMAIL_DOMAIN") or "mvp.local").strip().lstrip("@") or "mvp.local"


def _resolve_identity(email_raw: str | None, username_raw: str | None) -> tuple[str, str]:
    username = _normalize_username(username_raw or "")
    email = (email_raw or "").strip().lower()
    if not username and not email:
        raise HTTPException(status_code=400, detail="Provide a username or email")
    if username and not _USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="Invalid username (use 3-64 chars: a-z, 0-9, dot, underscore, hyphen)")
    if email:
        if not _EMAIL_RE.match(email):
            raise HTTPException(status_code=400, detail="Invalid email")
        if not username:
            username = _email_local_part(email)
    if username and not _USERNAME_RE.match(username):
        username = re.sub(r"[^a-z0-9._-]", "-", username).strip("._-")
        if len(username) < 3:
            username = "user"
        if len(username) > 64:
            username = username[:64]
        if not _USERNAME_RE.match(username):
            raise HTTPException(status_code=400, detail="Invalid username (use 3-64 chars: a-z, 0-9, dot, underscore, hyphen)")
    if not email:
        email = f"{username}@{_default_local_domain()}"
    return email, username


async def _find_reserved_admin_user(session: AsyncSession, exclude_id: str | None = None) -> User | None:
    rows = (await session.exec(select(User))).all()
    for row in rows:
        if exclude_id and row.id == exclude_id:
            continue
        if _is_reserved_admin_identity(row.email, row.username):
            return row
    return None


async def _username_in_use(session: AsyncSession, username: str, exclude_id: str | None = None) -> bool:
    rows = (await session.exec(select(User))).all()
    target = _normalize_username(username)
    for row in rows:
        if exclude_id and row.id == exclude_id:
            continue
        row_username = _normalize_username(row.username or "")
        row_fallback = _email_local_part(row.email)
        if target and (row_username == target or row_fallback == target):
            return True
    return False


async def _email_in_use(session: AsyncSession, email: str, exclude_id: str | None = None) -> bool:
    rows = (await session.exec(select(User))).all()
    target = (email or "").strip().lower()
    for row in rows:
        if exclude_id and row.id == exclude_id:
            continue
        if (row.email or "").strip().lower() == target:
            return True
    return False


async def _other_active_admin_count(session: AsyncSession, exclude_id: str) -> int:
    rows = (
        await session.exec(
            select(User).where(
                User.is_admin.is_(True),
                User.is_active.is_(True),
                col(User.id) != exclude_id,
            )
        )
    ).all()
    return len(rows)


@router.get("")
async def list_users(
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User accounts are not enabled")
    rows = (await session.exec(select(User).order_by(User.created_at.desc()))).all()
    return [_serialize_user(r) for r in rows]


@router.post("")
async def create_premium_user(
    payload: CreatePremiumUserIn,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
    actor: User | None = Depends(get_optional_user),
):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User accounts are not enabled")
    email, username = _resolve_identity(payload.email, payload.username)
    first_name = (payload.first_name or "").strip()
    last_name = (payload.last_name or "").strip()
    organization = (payload.organization or "").strip()
    if payload.premium_days not in _ALLOWED_PREMIUM_DAYS:
        raise HTTPException(status_code=400, detail="premium_days must be one of: 30, 60, 90, 365")
    is_reserved_admin = _is_reserved_admin_identity(email, username)
    if is_reserved_admin and not payload.is_admin:
        raise HTTPException(status_code=400, detail="The reserved admin account must keep administrator role")
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if existing:
        raise HTTPException(status_code=409, detail="An account already exists for this email")
    if await _username_in_use(session, username):
        raise HTTPException(status_code=409, detail="That username is already in use")
    if is_reserved_admin:
        reserved = await _find_reserved_admin_user(session)
        if reserved and reserved.email.strip().lower() != email:
            raise HTTPException(status_code=409, detail="Only one reserved admin account is allowed")
    user = User(
        email=email,
        username=username,
        first_name=first_name,
        last_name=last_name,
        organization=organization,
        password_hash=hash_password(payload.password),
        is_admin=payload.is_admin,
        is_active=True,
        subscription_tier="premium",
        premium_expires_at=(
            None if is_reserved_admin and payload.is_admin else datetime.utcnow() + timedelta(days=payload.premium_days)
        ),
    )
    session.add(user)
    audit_event(
        session,
        entity_type="user",
        entity_id=user.id,
        action="create",
        message=f"Created user {user.email}",
        metadata={
            "actor": _actor_label(actor),
            "target_username": user.username,
            "target_email": user.email,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "organization": user.organization,
            "is_admin": user.is_admin,
            "subscription_tier": user.subscription_tier,
            "premium_expires_at": user.premium_expires_at.isoformat() if user.premium_expires_at else None,
        },
    )
    await session.commit()
    await session.refresh(user)
    return {"ok": True, "user": _serialize_user(user)}


@router.patch("/{user_id}")
async def patch_user(
    user_id: str,
    payload: PatchUserIn,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
    actor: User | None = Depends(get_optional_user),
):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User accounts are not enabled")
    if (
        payload.email is None
        and payload.username is None
        and payload.first_name is None
        and payload.last_name is None
        and payload.organization is None
        and payload.password is None
        and payload.is_admin is None
        and payload.is_active is None
        and payload.subscription_tier is None
        and payload.premium_days is None
    ):
        raise HTTPException(status_code=400, detail="No fields to update")
    target = await session.get(User, user_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    is_reserved_admin = _is_reserved_admin_identity(target.email, target.username)
    if actor and actor.id == target.id and payload.is_admin is False:
        raise HTTPException(status_code=400, detail="You cannot remove your own administrator role here")
    if actor and actor.id == target.id and payload.is_active is False:
        raise HTTPException(status_code=400, detail="You cannot deactivate your own account")

    if payload.premium_days is not None and payload.premium_days not in _ALLOWED_PREMIUM_DAYS:
        raise HTTPException(status_code=400, detail="premium_days must be one of: 30, 60, 90, 365")

    profile_updated = False
    requested_email = target.email
    requested_username = target.username or _email_local_part(target.email)
    if payload.email is not None:
        requested_email = payload.email.strip().lower()
        if not _EMAIL_RE.match(requested_email):
            raise HTTPException(status_code=400, detail="Invalid email")
    if payload.username is not None:
        requested_username = _normalize_username(payload.username)
        if not _USERNAME_RE.match(requested_username):
            raise HTTPException(status_code=400, detail="Invalid username (use 3-64 chars: a-z, 0-9, dot, underscore, hyphen)")
    requested_reserved_admin = _is_reserved_admin_identity(requested_email, requested_username)
    if requested_reserved_admin and not (payload.is_admin if payload.is_admin is not None else target.is_admin):
        raise HTTPException(status_code=400, detail="The reserved admin account must keep administrator role")
    if requested_reserved_admin and (
        (payload.subscription_tier or target.subscription_tier or "").strip().lower() != "premium"
    ):
        raise HTTPException(status_code=400, detail="The reserved admin account must remain premium")
    if payload.email is not None and requested_email != (target.email or "").strip().lower():
        if await _email_in_use(session, requested_email, exclude_id=target.id):
            raise HTTPException(status_code=409, detail="An account already exists for this email")
        target.email = requested_email
        profile_updated = True
    if payload.username is not None and requested_username != _normalize_username(target.username or _email_local_part(target.email)):
        if await _username_in_use(session, requested_username, exclude_id=target.id):
            raise HTTPException(status_code=409, detail="That username is already in use")
        target.username = requested_username
        profile_updated = True
    if payload.first_name is not None:
        target.first_name = payload.first_name.strip()
        profile_updated = True
    if payload.last_name is not None:
        target.last_name = payload.last_name.strip()
        profile_updated = True
    if payload.organization is not None:
        target.organization = payload.organization.strip()
        profile_updated = True
    if profile_updated:
        if not (target.first_name or "").strip():
            raise HTTPException(status_code=400, detail="First name is required")
        if not (target.last_name or "").strip():
            raise HTTPException(status_code=400, detail="Last name is required")
        audit_event(
            session,
            entity_type="user",
            entity_id=target.id,
            action="profile_update",
            message=f"Updated profile for {target.email}",
            metadata={
                "actor": _actor_label(actor),
                "target_email": target.email,
                "target_username": target.username,
                "first_name": target.first_name,
                "last_name": target.last_name,
                "organization": target.organization,
            },
        )
    is_reserved_admin = requested_reserved_admin

    if payload.subscription_tier is not None:
        tier = payload.subscription_tier.strip().lower()
        if tier not in _ALLOWED_TIERS:
            raise HTTPException(status_code=400, detail="subscription_tier must be one of: free, premium")
        if is_reserved_admin and tier != "premium":
            raise HTTPException(status_code=400, detail="The reserved admin account must remain premium")
        if tier == "premium":
            premium_days = payload.premium_days
            if premium_days is None and (target.subscription_tier or "").strip().lower() != "premium":
                raise HTTPException(status_code=400, detail="Setting premium tier requires premium_days (30, 60, 90, 365)")
            if is_reserved_admin:
                target.premium_expires_at = None
            elif premium_days is not None:
                target.premium_expires_at = datetime.utcnow() + timedelta(days=premium_days)
        else:
            target.premium_expires_at = None
        target.subscription_tier = tier
        audit_event(
            session,
            entity_type="user",
            entity_id=target.id,
            action="tier_update",
            message=f"Changed tier for {target.email} to {tier}",
            metadata={
                "actor": _actor_label(actor),
                "target_email": target.email,
                "subscription_tier": tier,
                "premium_expires_at": target.premium_expires_at.isoformat() if target.premium_expires_at else None,
            },
        )

    elif payload.premium_days is not None:
        target.subscription_tier = "premium"
        target.premium_expires_at = None if is_reserved_admin else datetime.utcnow() + timedelta(days=payload.premium_days)
        audit_event(
            session,
            entity_type="user",
            entity_id=target.id,
            action="premium_renew",
            message=f"Renewed premium for {target.email} ({payload.premium_days} days)",
            metadata={
                "actor": _actor_label(actor),
                "target_email": target.email,
                "subscription_tier": "premium",
                "premium_days": payload.premium_days,
                "premium_expires_at": target.premium_expires_at.isoformat() if target.premium_expires_at else None,
            },
        )

    if payload.password is not None:
        target.password_hash = hash_password(payload.password)
        audit_event(
            session,
            entity_type="user",
            entity_id=target.id,
            action="password_reset",
            message=f"Reset password for {target.email}",
            metadata={"actor": _actor_label(actor), "target_email": target.email},
        )

    if payload.is_admin is not None:
        if is_reserved_admin and not payload.is_admin:
            raise HTTPException(status_code=400, detail="The reserved admin account must keep administrator role")
        if target.is_admin and not payload.is_admin:
            if await _other_active_admin_count(session, target.id) < 1:
                raise HTTPException(status_code=400, detail="Cannot remove admin role from the last active administrator")
        target.is_admin = payload.is_admin
        audit_event(
            session,
            entity_type="user",
            entity_id=target.id,
            action="admin_role_update",
            message=f"{'Granted' if payload.is_admin else 'Removed'} admin role for {target.email}",
            metadata={"actor": _actor_label(actor), "target_email": target.email, "is_admin": target.is_admin},
        )

    if payload.is_active is not None:
        if target.is_active and not payload.is_active and target.is_admin:
            if await _other_active_admin_count(session, target.id) < 1:
                raise HTTPException(status_code=400, detail="Cannot deactivate the last active administrator")
        target.is_active = payload.is_active
        audit_event(
            session,
            entity_type="user",
            entity_id=target.id,
            action="active_state_update",
            message=f"{'Reactivated' if payload.is_active else 'Deactivated'} user {target.email}",
            metadata={"actor": _actor_label(actor), "target_email": target.email, "is_active": target.is_active},
        )

    session.add(target)
    await session.commit()
    await session.refresh(target)
    return {"ok": True, "user": _serialize_user(target)}


@router.delete("/{user_id}")
async def delete_user(
    user_id: str,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
    actor: User | None = Depends(get_optional_user),
):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User accounts are not enabled")
    target = await session.get(User, user_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if actor and actor.id == target.id:
        raise HTTPException(status_code=400, detail="You cannot delete your own account from this screen")

    if target.is_admin and target.is_active:
        if await _other_active_admin_count(session, target.id) < 1:
            raise HTTPException(status_code=400, detail="Cannot delete the last active administrator")

    await session.delete(target)
    audit_event(
        session,
        entity_type="user",
        entity_id=target.id,
        action="delete",
        message=f"Deleted user {target.email}",
        metadata={"actor": _actor_label(actor), "target_email": target.email},
    )
    await session.commit()
    return {"ok": True}
