from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import col, or_, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import Signal
from security.setup_rbac import require_setup_models_tier
from services.admin_audit import audit_event
from services.classification import classify_signal
from services.llm.factory import load_active_provider

router = APIRouter(prefix="/api/signals", tags=["signals"])


class ClassifyBatchIn(BaseModel):
    signal_ids: list[str]


@router.get("")
async def list_signals(
    session: AsyncSession = Depends(get_session),
    connector_id: str | None = None,
    classified: str | None = None,
    limit: int = 100,
    offset: int = 0,
):
    stmt = select(Signal).order_by(col(Signal.fetched_at).desc())
    if connector_id:
        stmt = stmt.where(Signal.connector_id == connector_id)
    if classified == "true":
        stmt = stmt.where(Signal.classified == True)
    elif classified == "false":
        stmt = stmt.where(Signal.classified == False)
    stmt = stmt.offset(max(0, offset)).limit(max(1, min(limit, 500)))
    rows = (await session.exec(stmt)).all()
    return [r.model_dump() for r in rows]


@router.get("/{signal_id}")
async def get_signal(signal_id: str, session: AsyncSession = Depends(get_session)):
    row = await session.get(Signal, signal_id)
    if not row:
        raise HTTPException(status_code=404, detail="Not found")
    out = row.model_dump()
    raw_meta = getattr(row, "analysis_metadata", None) or "{}"
    try:
        meta = json.loads(raw_meta) if isinstance(raw_meta, str) else {}
    except Exception:
        meta = {}
    out["metadata"] = meta if isinstance(meta, dict) else {}
    return out


@router.post("/{signal_id}/classify")
async def classify_one(signal_id: str, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    row = await session.get(Signal, signal_id)
    if not row:
        raise HTTPException(status_code=404, detail="Not found")
    provider, model = await load_active_provider(session)
    if not provider or not model:
        raise HTTPException(status_code=400, detail="No active LLM provider configured")
    out = await classify_signal(session, provider, model, row)
    audit_event(session, "signal", "classify", f"Classified signal {out.id}", entity_id=out.id, metadata={"code": out.classification_code})
    await session.commit()
    return out.model_dump()


@router.post("/classify-batch")
async def classify_batch(
    payload: ClassifyBatchIn,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_setup_models_tier),
):
    provider, model = await load_active_provider(session)
    if not provider or not model:
        raise HTTPException(status_code=400, detail="No active LLM provider configured")
    done = 0
    for sid in payload.signal_ids[:200]:
        row = await session.get(Signal, sid)
        if not row or row.classified:
            continue
        await classify_signal(session, provider, model, row)
        done += 1
    audit_event(session, "signal", "classify_batch", f"Batch classified {done} signals", metadata={"count": done})
    await session.commit()
    return {"ok": True, "classified": done}


@router.post("/search-text")
async def search_text(q: str, session: AsyncSession = Depends(get_session), limit: int = 50):
    """Lightweight text search without vectors (for diagnostics)."""
    if not q.strip():
        return []
    pat = f"%{q.strip()[:200]}%"
    stmt = (
        select(Signal)
        .where(or_(Signal.title.ilike(pat), Signal.body.ilike(pat)))
        .order_by(col(Signal.fetched_at).desc())
        .limit(max(1, min(limit, 200)))
    )
    rows = (await session.exec(stmt)).all()
    return [r.model_dump() for r in rows]
