"""Research chat helpers: market_analysis connectors and job enqueue."""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import or_
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from models import Connector, Signal
from services.queue import ingest_queue


async def first_market_connector_id(session: AsyncSession, connector_ids: list[str]) -> str | None:
    if not connector_ids:
        return None
    rows = (
        await session.exec(
            select(Connector.id).where(
                col(Connector.id).in_(connector_ids),
                Connector.connector_type == "market_analysis",
            )
        )
    ).all()
    return str(rows[0]) if rows else None


async def recent_market_analysis_signal(
    session: AsyncSession,
    *,
    ticker: str,
    connector_ids: list[str],
    days: int = 1,
) -> Signal | None:
    """Latest saved market_analysis signal for ticker within connector scope."""
    if not connector_ids:
        return None
    t = ticker.strip().upper()
    if not t:
        return None
    since = datetime.utcnow() - timedelta(days=max(1, min(days, 30)))
    stmt = (
        select(Signal)
        .where(
            col(Signal.connector_id).in_(connector_ids),
            Signal.classification_framework == "market_analysis",
            Signal.fetched_at >= since,
            or_(Signal.title.ilike(f"%{t}%"), Signal.body.ilike(f"%{t}%")),
        )
        .order_by(col(Signal.fetched_at).desc())
        .limit(1)
    )
    return (await session.exec(stmt)).first()


async def enqueue_market_analysis(
    session: AsyncSession,
    *,
    connector_id: str,
    ticker: str,
    analysis_date: str,
    depth: str = "medium",
    analysts: list[str] | None = None,
) -> tuple[str | None, str]:
    """
    Returns (job_id_or_none, mode) where mode is 'queued' | 'sync' | 'unavailable'.
    When Redis queue is off, caller should run sync in a worker thread.
    """
    q = ingest_queue()
    if q is not None:
        job = q.enqueue(
            "workers.market.run_trading_agents",
            connector_id,
            ticker,
            analysis_date,
            depth,
            analysts,
            job_timeout=600,
        )
        row = await session.get(Connector, connector_id)
        if row:
            row.last_poll_status = "queued"
            row.last_poll_message = f"Market analysis queued for {ticker.upper()}"
            session.add(row)
            await session.commit()
        return job.id, "queued"
    return None, "sync"
