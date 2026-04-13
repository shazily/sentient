"""Administrator-only user provisioning (premium accounts)."""

from __future__ import annotations

import re
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import User
from security.setup_rbac import require_instance_owner
from security.user_auth import get_optional_user, hash_password, user_auth_enabled

router = APIRouter(prefix="/api/admin/users", tags=["admin-users"])

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_ALLOWED_TIERS = frozenset({"free", "paid", "premium"})


class CreatePremiumUserIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=8, max_length=256)
    is_admin: bool = False


class PatchUserIn(BaseModel):
    password: str | None = Field(default=None, min_length=8, max_length=256)
    is_admin: bool | None = None
    is_active: bool | None = None
    subscription_tier: str | None = Field(default=None, max_length=32)


def _serialize_user(u: User) -> dict:
    return {
        "id": u.id,
        "email": u.email,
        "is_admin": u.is_admin,
        "is_active": u.is_active,
        "subscription_tier": u.subscription_tier,
        "created_at": u.created_at.isoformat() if u.created_at else None,
    }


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
):
    if not user_auth_enabled():
        raise HTTPException(status_code=404, detail="User accounts are not enabled")
    email = payload.email.strip().lower()
    if not _EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email")
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if existing:
        raise HTTPException(status_code=409, detail="An account already exists for this email")
    user = User(
        email=email,
        password_hash=hash_password(payload.password),
        is_admin=payload.is_admin,
        is_active=True,
        subscription_tier="paid",
    )
    session.add(user)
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
        payload.password is None
        and payload.is_admin is None
        and payload.is_active is None
        and payload.subscription_tier is None
    ):
        raise HTTPException(status_code=400, detail="No fields to update")
    target = await session.get(User, user_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if actor and actor.id == target.id and payload.is_admin is False:
        raise HTTPException(status_code=400, detail="You cannot remove your own administrator role here")
    if actor and actor.id == target.id and payload.is_active is False:
        raise HTTPException(status_code=400, detail="You cannot deactivate your own account")

    if payload.subscription_tier is not None:
        tier = payload.subscription_tier.strip().lower()
        if tier not in _ALLOWED_TIERS:
            raise HTTPException(status_code=400, detail="subscription_tier must be one of: free, paid, premium")
        target.subscription_tier = tier

    if payload.password is not None:
        target.password_hash = hash_password(payload.password)

    if payload.is_admin is not None:
        if target.is_admin and not payload.is_admin:
            if await _other_active_admin_count(session, target.id) < 1:
                raise HTTPException(status_code=400, detail="Cannot remove admin role from the last active administrator")
        target.is_admin = payload.is_admin

    if payload.is_active is not None:
        if target.is_active and not payload.is_active and target.is_admin:
            if await _other_active_admin_count(session, target.id) < 1:
                raise HTTPException(status_code=400, detail="Cannot deactivate the last active administrator")
        target.is_active = payload.is_active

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
    await session.commit()
    return {"ok": True}
