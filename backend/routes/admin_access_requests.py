"""Owner-only: access requests and invite links (invitation-only signup)."""

from __future__ import annotations

import hashlib
import os
import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import AccessRequest, SignupInvite, User, now_utc
from security.setup_rbac import require_instance_owner
from security.user_auth import get_optional_user
from services.admin_audit import audit_event

router = APIRouter(prefix="/api/admin", tags=["access-requests"])


def _token_hash(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _public_app_base(request: Request) -> str:
    env = (os.getenv("PUBLIC_APP_URL") or os.getenv("FRONTEND_URL") or "").rstrip("/")
    if env:
        return env
    origin = (request.headers.get("origin") or "").rstrip("/")
    return origin


def _actor_label(actor: User | None) -> str:
    if actor and actor.email:
        return actor.email
    return "instance_owner"


class DirectInviteIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)


@router.get("/access-requests")
async def list_access_requests(session: AsyncSession = Depends(get_session), _: None = Depends(require_instance_owner)):
    rows = (await session.exec(select(AccessRequest).where(AccessRequest.status == "pending").order_by(desc(AccessRequest.created_at)))).all()
    return [
        {
            "id": r.id,
            "email": r.email,
            "display_name": r.display_name,
            "message": r.message,
            "first_name": r.first_name or "",
            "last_name": r.last_name or "",
            "organization": r.organization or "",
            "hear_about_us": r.hear_about_us or "",
            "use_case": r.use_case or "",
            "created_at": r.created_at.isoformat() + "Z",
        }
        for r in rows
    ]


@router.post("/access-requests/{request_id}/invite")
async def approve_access_request(
    request_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
    actor: User | None = Depends(get_optional_user),
):
    row = await session.get(AccessRequest, request_id)
    if not row or row.status != "pending":
        raise HTTPException(status_code=404, detail="Request not found or already handled")
    email = row.email.strip().lower()
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if existing:
        raise HTTPException(status_code=409, detail="User already exists for this email")
    plain = secrets.token_urlsafe(32)
    inv = SignupInvite(
        email=email,
        token_hash=_token_hash(plain),
        expires_at=now_utc() + timedelta(days=14),
        access_request_id=row.id,
    )
    session.add(inv)
    row.status = "invited"
    audit_event(
        session,
        entity_type="access_request",
        entity_id=row.id,
        action="invite",
        message=f"Approved access request for {email}",
        metadata={"actor": _actor_label(actor), "email": email},
    )
    await session.commit()
    base = _public_app_base(request)
    path = f"/register?invite={plain}"
    invite_url = f"{base}{path}" if base else path
    return {"invite_url": invite_url, "email": email}


@router.post("/access-requests/{request_id}/reject")
async def reject_access_request(
    request_id: str,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
    actor: User | None = Depends(get_optional_user),
):
    row = await session.get(AccessRequest, request_id)
    if not row or row.status != "pending":
        raise HTTPException(status_code=404, detail="Request not found or already handled")
    row.status = "rejected"
    audit_event(
        session,
        entity_type="access_request",
        entity_id=row.id,
        action="reject",
        message=f"Rejected access request for {row.email}",
        metadata={"actor": _actor_label(actor), "email": row.email},
    )
    await session.commit()
    return {"ok": True}


@router.post("/signup-invites")
async def create_direct_invite(
    payload: DirectInviteIn,
    request: Request,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
    actor: User | None = Depends(get_optional_user),
):
    """Create an invite for an email without a prior access request."""
    email = payload.email.strip().lower()
    import re

    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(status_code=400, detail="Invalid email")
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if existing:
        raise HTTPException(status_code=409, detail="User already exists")
    plain = secrets.token_urlsafe(32)
    inv = SignupInvite(
        email=email,
        token_hash=_token_hash(plain),
        expires_at=now_utc() + timedelta(days=14),
        access_request_id=None,
    )
    session.add(inv)
    audit_event(
        session,
        entity_type="signup_invite",
        entity_id=inv.id,
        action="create",
        message=f"Created direct signup invite for {email}",
        metadata={"actor": _actor_label(actor), "email": email},
    )
    await session.commit()
    base = _public_app_base(request)
    path = f"/register?invite={plain}"
    invite_url = f"{base}{path}" if base else path
    return {"invite_url": invite_url, "email": email}
