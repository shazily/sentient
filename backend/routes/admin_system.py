from __future__ import annotations

import os
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlmodel import func, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import AuditEvent, ChatSession, Connector, LLMProviderConfig, Signal
from security.setup_rbac import require_instance_owner, require_setup_reader
from security.user_auth import (
    access_requests_enabled,
    admin_network_enforced,
    operator_login_configured,
    public_registration_enabled,
    user_auth_enabled,
)
from services.admin_audit import audit_event

router = APIRouter(prefix="/api", tags=["system"])


class ReasonIn(BaseModel):
    reason: str


@router.get("/admin/stats")
async def stats(session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_reader)):
    total_connectors = int((await session.exec(select(func.count(Connector.id)))).one())
    total_sessions = int((await session.exec(select(func.count(ChatSession.id)))).one())
    total_signals = int((await session.exec(select(func.count(Signal.id)))).one())
    return {
        "total_connectors": total_connectors,
        "total_sessions": total_sessions,
        "total_signals": total_signals,
    }


@router.get("/admin/overview")
async def overview(session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_reader)):
    provider = (
        await session.exec(select(LLMProviderConfig).where(LLMProviderConfig.is_active == True))
    ).first()
    connectors = (await session.exec(select(Connector))).all()
    failed_connectors = [c for c in connectors if c.last_poll_status == "error"]
    total_signals = int((await session.exec(select(func.count(Signal.id)))).one())
    since = datetime.utcnow() - timedelta(hours=24)
    signals_24h = int((await session.exec(select(func.count(Signal.id)).where(Signal.fetched_at >= since))).one())
    unclassified = int((await session.exec(select(func.count(Signal.id)).where(Signal.classified == False))).one())
    alerts: list[dict] = []
    if not provider:
        alerts.append({"level": "error", "message": "No active provider configured"})
    if failed_connectors:
        alerts.append(
            {"level": "warn", "message": f"{len(failed_connectors)} connector(s) in error state"}
        )
    if unclassified > 0:
        alerts.append({"level": "warn", "message": f"{unclassified} signal(s) not yet classified"})

    return {
        "kpis": {
            "connectors_total": len(connectors),
            "connectors_error": len(failed_connectors),
            "signals_total": total_signals,
            "signals_last_24h": signals_24h,
            "signals_unclassified": unclassified,
            "active_provider": provider.name if provider else None,
            "active_model": provider.active_model if provider else None,
        },
        "alerts": alerts,
    }


@router.get("/admin/audit")
async def audit_feed(limit: int = 50, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_reader)):
    stmt = select(AuditEvent).order_by(AuditEvent.created_at.desc()).limit(max(1, min(limit, 200)))
    rows = (await session.exec(stmt)).all()
    return [r.model_dump() for r in rows]


def _setup_auth_configured() -> bool:
    """True when at least one Setup gate exists (account, legacy admin token, or operator login)."""

    return user_auth_enabled() or bool(os.getenv("ADMIN_TOKEN", "").strip()) or operator_login_configured()


@router.get("/health")
async def health(session: AsyncSession = Depends(get_session)):
    provider = (
        await session.exec(select(LLMProviderConfig).where(LLMProviderConfig.is_active == True))
    ).first()
    allow_open = (os.getenv("MVP_ALLOW_OPEN_SETUP") or "").strip().lower() in ("1", "true", "yes", "on")
    return {
        "status": "ok",
        "db": "connected",
        "active_provider": provider.name if provider else None,
        "active_model": provider.active_model if provider else None,
        "alpha_vantage_configured": bool((os.getenv("ALPHA_VANTAGE_API_KEY") or "").strip()),
        "admin_auth_required": bool(os.getenv("ADMIN_TOKEN", "").strip()),
        "operator_login_enabled": operator_login_configured(),
        "user_auth_enabled": user_auth_enabled(),
        "public_user_registration": public_registration_enabled(),
        "access_requests_enabled": access_requests_enabled(),
        "admin_private_network_enforced": admin_network_enforced(),
        "setup_auth_configured": _setup_auth_configured(),
        "allow_open_setup": allow_open,
    }


@router.post("/admin/system/clear-signals")
async def clear_signals(payload: ReasonIn, session: AsyncSession = Depends(get_session), _: None = Depends(require_instance_owner)):
    rows = (await session.exec(select(Signal))).all()
    n = len(rows)
    for row in rows:
        await session.delete(row)
    audit_event(
        session,
        "system",
        "clear_signals",
        f"Cleared {n} signals",
        entity_id=None,
        metadata={"reason": payload.reason, "count": n},
    )
    await session.commit()
    return {"ok": True, "deleted": n}


@router.post("/admin/system/reset-polls")
async def reset_polls(payload: ReasonIn, session: AsyncSession = Depends(get_session), _: None = Depends(require_instance_owner)):
    rows = (await session.exec(select(Connector))).all()
    count = len(rows)
    for row in rows:
        row.last_polled_at = None
        row.last_poll_status = None
        row.last_poll_message = None
        session.add(row)
    audit_event(
        session,
        entity_type="system",
        action="reset_polls",
        message=f"Reset poll status for {count} connectors",
        metadata={"reason": payload.reason, "connector_count": count},
    )
    await session.commit()
    return {"ok": True}
