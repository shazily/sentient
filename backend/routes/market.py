from __future__ import annotations

import asyncio
import json
import os
import uuid
from datetime import date, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response
import httpx
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import Connector, Signal
from security.user_auth import get_optional_user, user_auth_enabled
from services.market_mcp_jobs import (
    mcp_job_create,
    mcp_job_set_failed,
    mcp_job_sync_fetch,
)
from services.queue import get_redis_connection, market_mcp_queue

router = APIRouter(prefix="/api/market", tags=["market"])


def _job_event_payload(job_id: str, job: dict[str, Any]) -> dict[str, Any]:
    return {
        "job_id": job_id,
        "status": str(job.get("status") or "unknown"),
        "decision": job.get("decision"),
        "error": job.get("error"),
        "rev": int(job.get("_rev", 0)),
        "updated_at": (job.get("updated_at") or job.get("created_at") or datetime.utcnow().isoformat()),
    }


class AnalysisRequest(BaseModel):
    ticker: str
    analysis_date: str = ""
    llm_provider: str = "openai"
    deep_think_llm: str = "gpt-4o"
    quick_think_llm: str = "gpt-4o-mini"
    debate_rounds: int = Field(default=2, ge=1, le=3)
    analysts: list[str] = Field(default_factory=lambda: ["market", "social", "news", "fundamentals"])


class AnalysisStatus(BaseModel):
    job_id: str
    status: str
    decision: dict[str, Any] | None = None
    error: str | None = None


class SaveDecisionRequest(BaseModel):
    ticker: str
    analysis_date: str = ""
    decision: dict[str, Any]


class PricePoint(BaseModel):
    date: str
    close: float
    volume: int


async def _require_auth_if_enabled(user=Depends(get_optional_user)):
    if user_auth_enabled() and not user:
        raise HTTPException(status_code=401, detail="Sign in required")
    return user


@router.post("/analyse", response_model=AnalysisStatus, status_code=202)
async def run_analysis(
    req: AnalysisRequest,
    response: Response,
    _=Depends(_require_auth_if_enabled),
):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    r = get_redis_connection()
    if not r:
        raise HTTPException(
            status_code=503,
            detail="[MA-API-02] Market analysis is unavailable: configure REDIS_URL (durable job state and worker queue).",
        )
    job_id = str(uuid.uuid4())
    mcp_job_create(r, job_id)
    q = market_mcp_queue()
    if not q:
        mcp_job_set_failed(r, job_id, "[MA-API-02] Market analysis job queue is not available")
        raise HTTPException(
            status_code=503,
            detail="[MA-API-02] Market analysis job queue is unavailable (check REDIS_URL and worker process).",
        )
    timeout = int((os.getenv("MARKET_ANALYSIS_TIMEOUT_SECONDS") or "600").strip() or "600")
    try:
        q.enqueue(
            "workers.market_mcp.run_mcp_ui_job",
            job_id,
            req.model_dump(),
            job_id=job_id,
            job_timeout=timeout,
        )
    except Exception as exc:  # noqa: BLE001
        mcp_job_set_failed(r, job_id, f"[MA-API-01] enqueue failed: {exc!s}")
        raise HTTPException(
            status_code=500,
            detail=f"[MA-API-01] Could not queue market analysis: {exc!s}",
        ) from exc
    return AnalysisStatus(job_id=job_id, status="queued")


@router.get("/analyse/{job_id}", response_model=AnalysisStatus)
async def get_analysis_status(job_id: str, response: Response, _=Depends(_require_auth_if_enabled)):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    job = mcp_job_sync_fetch(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return AnalysisStatus(
        job_id=job_id,
        status=str(job.get("status")),
        decision=job.get("decision") if isinstance(job.get("decision"), dict) else None,
        error=job.get("error"),
    )


@router.get("/analyse/{job_id}/events")
async def stream_analysis_status(job_id: str, _=Depends(_require_auth_if_enabled)):
    if not mcp_job_sync_fetch(job_id):
        raise HTTPException(status_code=404, detail="Job not found")

    async def _event_stream():
        last_rev = -1
        while True:
            curr = mcp_job_sync_fetch(job_id)
            if not curr:
                payload = {"job_id": job_id, "status": "missing", "error": "Job not found", "rev": -1}
                yield f"event: status\ndata: {json.dumps(payload, ensure_ascii=True)}\n\n"
                break
            rev = int(curr.get("_rev", 0))
            if rev != last_rev:
                last_rev = rev
                payload = _job_event_payload(job_id, curr)
                yield f"event: status\ndata: {json.dumps(payload, ensure_ascii=True)}\n\n"
                if payload["status"] in ("complete", "failed"):
                    break
            await asyncio.sleep(0.8)

    return StreamingResponse(
        _event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "Pragma": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _manual_market_connector(session: AsyncSession) -> Connector:
    row = await session.get(Connector, "manual-market-analysis")
    if row:
        if row.connector_type != "capability_market":
            row.connector_type = "capability_market"
            session.add(row)
            await session.commit()
            await session.refresh(row)
        return row
    row = Connector(
        id="manual-market-analysis",
        name="Market Analysis (Manual)",
        connector_type="capability_market",
        endpoint="MANUAL",
        enabled=True,
        poll_interval_minutes=0,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


@router.post("/save-signal")
async def save_decision_signal(
    payload: SaveDecisionRequest,
    session: AsyncSession = Depends(get_session),
    _=Depends(_require_auth_if_enabled),
):
    ticker = payload.ticker.strip().upper()
    if not ticker:
        raise HTTPException(status_code=400, detail="ticker is required")
    analysis_date = payload.analysis_date.strip() or date.today().isoformat()
    connector = await _manual_market_connector(session)
    decision = payload.decision
    action = str((decision.get("action") or decision.get("decision") or "HOLD")).upper()
    confidence = str((decision.get("confidence") or "medium")).lower()
    reasoning = str((decision.get("reasoning") or decision.get("summary") or "")).strip()
    now = datetime.utcnow()
    sig = Signal(
        connector_id=connector.id,
        title=f"{ticker} MCP Market Decision ({analysis_date})",
        body=json.dumps(decision, ensure_ascii=True, indent=2)[:50000],
        matched_keywords=json.dumps([ticker, "market_analysis"]),
        classification_framework="market_analysis",
        classification_code=action[:32],
        confidence=confidence[:32],
        reasoning=reasoning[:500],
        classified=True,
        classified_at=now,
        published_at=now,
        classified_by_model="sentient_mcp",
        fingerprint=f"market-ui-{ticker}-{analysis_date}-{uuid.uuid4().hex}",
    )
    session.add(sig)
    await session.commit()
    await session.refresh(sig)
    return {"ok": True, "signal_id": sig.id}


@router.get("/history/{ticker}")
async def get_price_history(ticker: str, _=Depends(_require_auth_if_enabled)):
    """Historical closes + volume for charts in the market analysis UI."""
    key = (os.getenv("ALPHA_VANTAGE_API_KEY") or "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="ALPHA_VANTAGE_API_KEY is not configured")
    t = ticker.strip().upper()
    if not t:
        raise HTTPException(status_code=400, detail="ticker is required")
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            r = await client.get(
                "https://www.alphavantage.co/query",
                params={"function": "TIME_SERIES_DAILY", "symbol": t, "apikey": key, "outputsize": "compact"},
            )
            r.raise_for_status()
            data = r.json()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to fetch market data: {exc}") from exc
    series = data.get("Time Series (Daily)")
    if not isinstance(series, dict):
        note = data.get("Note") or data.get("Information") or data.get("Error Message") or "No price series returned"
        raise HTTPException(status_code=400, detail=str(note))
    rows: list[PricePoint] = []
    for d, payload in series.items():
        if not isinstance(payload, dict):
            continue
        try:
            close = float(payload.get("4. close"))
            volume = int(float(payload.get("5. volume", "0")))
            rows.append(PricePoint(date=str(d), close=close, volume=volume))
        except (TypeError, ValueError):
            continue
    rows.sort(key=lambda x: x.date)
    tail = rows[-90:] if len(rows) > 90 else rows
    return {"ticker": t, "points": [r.model_dump() for r in tail]}
