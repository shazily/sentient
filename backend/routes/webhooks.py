from __future__ import annotations

import os
from datetime import datetime

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import Connector, Keyword
from services.signal_ingest import insert_signal_from_ingest, touch_connector_poll_ok

router = APIRouter(prefix="/api/webhooks", tags=["webhooks"])


class IngestPayload(BaseModel):
    connector_id: str
    title: str
    body: str = ""
    url: str | None = None
    author: str | None = None
    published_at: datetime | None = None


@router.post("/ingest-complete")
async def ingest_complete(
    payload: IngestPayload,
    session: AsyncSession = Depends(get_session),
    x_ingest_secret: str | None = Header(None, alias="X-Ingest-Secret"),
):
    expected = (os.getenv("INGEST_WEBHOOK_SECRET") or "").strip()
    if not expected or (x_ingest_secret or "").strip() != expected:
        raise HTTPException(status_code=403, detail="Invalid ingest secret")

    conn = await session.get(Connector, payload.connector_id)
    if not conn:
        return {"status": "error", "detail": "unknown_connector"}

    keywords = (await session.exec(select(Keyword).where(Keyword.connector_id == payload.connector_id))).all()
    terms = [k.term for k in keywords]
    text_lower = f"{payload.title} {payload.body}".lower()
    matched = [t for t in terms if t.lower() in text_lower]
    if terms and not matched:
        return {"status": "no_keyword_match"}

    status, signal_id = await insert_signal_from_ingest(
        session,
        connector_id=payload.connector_id,
        title=payload.title,
        body=payload.body,
        url=payload.url,
        author=payload.author,
        published_at=payload.published_at,
        matched_keywords=matched,
    )
    if status == "duplicate":
        return {"status": "duplicate", "signal_id": signal_id}

    await touch_connector_poll_ok(session, payload.connector_id, f"Ingested signal {signal_id}")
    return {"status": "ok", "signal_id": signal_id}
