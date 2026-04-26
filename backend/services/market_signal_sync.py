"""Persist TradingAgents output as a Signal + optional Qdrant upsert (sync, for RQ workers)."""

from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime
from typing import Any

import httpx
from sqlmodel import Session, select

from models import Connector, Signal
from services.embeddings import EMBED_MODEL, OLLAMA_URL
from services.vector_store import upsert_signal_sync
from workers.db_sync import sync_engine


def _embedding_sync(text: str) -> list[float] | None:
    payload = {"model": EMBED_MODEL, "prompt": (text or "")[:8000]}
    try:
        with httpx.Client(timeout=120.0) as client:
            r = client.post(f"{OLLAMA_URL.rstrip('/')}/api/embeddings", json=payload)
            r.raise_for_status()
            data = r.json()
            emb = data.get("embedding")
            if isinstance(emb, list):
                return emb
    except Exception:
        return None
    return None


def _state_as_dict(state: Any) -> dict[str, Any]:
    if state is None:
        return {}
    if isinstance(state, dict):
        return state
    md = getattr(state, "model_dump", None)
    if callable(md):
        try:
            return md()
        except Exception:
            pass
    try:
        return dict(state)
    except Exception:
        return {}


def _decision_as_dict(decision: Any) -> dict[str, Any]:
    if decision is None:
        return {}
    if isinstance(decision, dict):
        return decision
    md = getattr(decision, "model_dump", None)
    if callable(md):
        try:
            return md()
        except Exception:
            pass
    return {"raw": str(decision)}


def _extract_action(decision: dict[str, Any]) -> str:
    for k in ("action", "decision", "final_action", "signal"):
        v = decision.get(k)
        if isinstance(v, str) and v.strip().upper() in ("BUY", "SELL", "HOLD"):
            return v.strip().upper()
    raw = str(decision.get("final_trade_decision") or decision.get("message") or "").upper()
    for tok in ("BUY", "SELL", "HOLD"):
        if tok in raw:
            return tok
    return "HOLD"


def _map_confidence(raw: Any) -> str | None:
    if raw is None:
        return None
    s = str(raw).strip().lower()
    if s in ("high", "medium", "low"):
        return s
    try:
        v = float(raw)
        if v >= 0.7:
            return "high"
        if v >= 0.4:
            return "medium"
        return "low"
    except (TypeError, ValueError):
        return None


def fetch_alpha_daily_series_sync(ticker: str, days: int = 30) -> list[dict[str, Any]]:
    """Last ``days`` daily closes from Alpha Vantage (best-effort; empty if no key or API error)."""
    key = (os.getenv("ALPHA_VANTAGE_API_KEY") or "").strip()
    if not key:
        return []
    sym = (ticker or "").strip().upper()
    if not sym:
        return []
    try:
        with httpx.Client(timeout=45.0) as client:
            r = client.get(
                "https://www.alphavantage.co/query",
                params={"function": "TIME_SERIES_DAILY", "symbol": sym, "apikey": key},
            )
            r.raise_for_status()
            data = r.json()
    except Exception:
        return []
    series = data.get("Time Series (Daily)")
    if not isinstance(series, dict):
        return []
    rows: list[tuple[str, float]] = []
    for d_str, day in series.items():
        if not isinstance(day, dict):
            continue
        close_raw = day.get("4. close") or day.get("close")
        if close_raw is None:
            continue
        try:
            rows.append((str(d_str), float(close_raw)))
        except (TypeError, ValueError):
            continue
    rows.sort(key=lambda x: x[0])
    tail = rows[-days:] if len(rows) > days else rows
    return [{"date": d, "close": c} for d, c in tail]


def save_market_analysis_signal_sync(
    *,
    connector_id: str,
    ticker: str,
    analysis_date: str,
    state: Any,
    decision: Any,
    model_label: str,
) -> str:
    st = _state_as_dict(state)
    dec = _decision_as_dict(decision)
    body_parts: list[str] = []
    for key, label in (
        ("fundamentals_report", "FUNDAMENTALS"),
        ("sentiment_report", "SENTIMENT"),
        ("market_report", "MARKET"),
        ("news_report", "NEWS ANALYSIS"),
        ("technical_report", "TECHNICAL ANALYSIS"),
        ("investment_debate_state", "BULL/BEAR DEBATE"),
    ):
        val = st.get(key)
        if val:
            body_parts.append(f"{label}:\n{val}")
    body = "\n\n---\n\n".join(body_parts) if body_parts else json.dumps(st, indent=2, default=str)[:49000]

    action = _extract_action(dec)
    reasoning = str(dec.get("reasoning") or dec.get("analysis") or "")[:500]
    fp_src = f"{connector_id}|market_analysis|{ticker.strip().upper()}|{analysis_date.strip()}"
    fingerprint = hashlib.sha256(fp_src.encode("utf-8")).hexdigest()
    price_series = fetch_alpha_daily_series_sync(ticker.strip().upper(), days=30)
    analysis_meta = json.dumps({"price_series": price_series, "ticker": ticker.strip().upper()})

    with Session(sync_engine()) as session:
        dup = session.exec(select(Signal).where(Signal.fingerprint == fingerprint)).first()
        if dup:
            return dup.id

        title = f"{ticker.upper()} Market Analysis — {analysis_date} — Decision: {action}"
        sig = Signal(
            connector_id=connector_id,
            title=title[:2000],
            body=body[:50000],
            url=None,
            author=None,
            published_at=datetime.utcnow(),
            matched_keywords=json.dumps([ticker.upper(), "market_analysis"]),
            fingerprint=fingerprint,
            classification_code=action,
            classification_label=reasoning or None,
            classification_framework="market_analysis",
            confidence=_map_confidence(dec.get("confidence")),
            reasoning=reasoning or None,
            classified=True,
            classified_at=datetime.utcnow(),
            classified_by_model=model_label[:200],
            analysis_metadata=analysis_meta[:100000],
        )
        session.add(sig)
        session.commit()
        session.refresh(sig)
        sid = sig.id

        if os.getenv("QDRANT_URL"):
            vec = _embedding_sync(f"{sig.title}\n{body[:500]}")
            if vec:
                try:
                    upsert_signal_sync(sid, connector_id, sig.title, (sig.body or "")[:1500], vec)
                    row = session.get(Signal, sid)
                    if row:
                        row.qdrant_synced = True
                        session.add(row)
                        session.commit()
                except Exception:
                    pass

        conn = session.get(Connector, connector_id)
        if conn:
            conn.last_polled_at = datetime.utcnow()
            conn.last_poll_status = "ok"
            conn.last_poll_message = f"{ticker.upper()} analysis complete ({action})"
            session.add(conn)
            session.commit()

        return sid
