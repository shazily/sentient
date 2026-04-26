"""Background connector polling when AUTO_POLL_ENABLED is on.

Uses each connector's ``poll_interval_minutes`` (>0). ``0`` means manual-only (no auto runs).
When REDIS_URL + RQ are configured, enqueues the same worker job as POST /poll; otherwise runs
``poll_connector`` synchronously inside the API process.
"""

from __future__ import annotations

import asyncio
import logging
import os
from datetime import datetime, timedelta

from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import engine
from models import Connector
from services.ingestion import poll_connector
from services.queue import ingest_queue

logger = logging.getLogger(__name__)

_stop = asyncio.Event()


def request_stop() -> None:
    _stop.set()


def tick_seconds() -> int:
    raw = (os.getenv("AUTO_POLL_TICK_SECONDS") or "120").strip()
    try:
        return max(45, min(int(raw), 7200))
    except ValueError:
        return 120


def _uploadish(c: Connector) -> bool:
    if c.connector_type == "upload":
        return True
    ep = (c.endpoint or "").strip()
    return not ep or ep.startswith("upload://")


def _skip_auto_poll(c: Connector) -> bool:
    if _uploadish(c):
        return True
    return c.connector_type == "market_analysis"


async def _due_connector_ids(session: AsyncSession) -> list[str]:
    now = datetime.utcnow()
    rows = list((await session.exec(select(Connector).where(Connector.enabled == True))).all())  # noqa: E712
    due: list[str] = []
    for c in rows:
        if _skip_auto_poll(c):
            continue
        interval = int(c.poll_interval_minutes or 0)
        if interval <= 0:
            continue
        last = c.last_polled_at
        if last is None:
            due.append(c.id)
            continue
        if now - last >= timedelta(minutes=interval):
            due.append(c.id)
    return due


async def _run_one(session: AsyncSession, cid: str) -> None:
    row = await session.get(Connector, cid)
    if not row or not row.enabled or _skip_auto_poll(row):
        return
    try:
        q = ingest_queue()
        if q is not None:
            row_name = row.name
            q.enqueue("workers.ingest.run_poll", cid)
            row.last_polled_at = datetime.utcnow()
            row.last_poll_status = "queued"
            row.last_poll_message = "Auto poll — queued for background worker"
            session.add(row)
            await session.commit()
            logger.info("auto_poll: queued %s (%s)", cid, row_name)
            return
        await poll_connector(session, row)
        logger.info("auto_poll: sync polled %s (%s)", cid, row.name)
    except Exception as e:
        logger.error(f"auto_poll connector {cid} failed: {e}")


async def cycle_once() -> None:
    async with AsyncSession(engine) as session:
        ids = await _due_connector_ids(session)
    for cid in ids:
        if _stop.is_set():
            break
        async with AsyncSession(engine) as session:
            try:
                await _run_one(session, cid)
            except Exception:
                logger.exception("auto_poll: connector %s failed", cid)
                continue


async def run_forever() -> None:
    logger.info("auto_poll loop started (tick=%ss)", tick_seconds())
    while not _stop.is_set():
        try:
            await cycle_once()
        except Exception:
            logger.exception("auto_poll: cycle failed")
        try:
            await asyncio.wait_for(_stop.wait(), timeout=tick_seconds())
        except TimeoutError:
            pass
