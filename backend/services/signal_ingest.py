"""Shared ingest path for persisting Signal rows (webhook + sync RSS poll)."""

from __future__ import annotations

import hashlib
import json
import os
from datetime import UTC, datetime

from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from models import Connector, Signal
from services.embeddings import get_embedding
from services.vector_store import upsert_signal


def naive_utc(dt: datetime | str | None) -> datetime | None:
    """Postgres TIMESTAMP WITHOUT TIME ZONE; align with webhook behavior."""
    if dt is None or dt == "":
        return None
    if isinstance(dt, str):
        s = dt.strip()
        if not s:
            return None
        trials = (
            ("%Y%m%dT%H%M%S", min(15, len(s))),
            ("%Y-%m-%d %H:%M:%S", min(19, len(s))),
            ("%Y-%m-%d", min(10, len(s))),
        )
        for fmt, n in trials:
            try:
                return datetime.strptime(s[:n], fmt)
            except ValueError:
                continue
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(UTC).replace(tzinfo=None)
    return dt


def fingerprint_for_signal(connector_id: str, url: str | None, title: str) -> str:
    key = f"{connector_id}|{(url or '').strip()}|{(title or '').strip().lower()}"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


async def insert_signal_from_ingest(
    session: AsyncSession,
    *,
    connector_id: str,
    title: str,
    body: str,
    url: str | None,
    author: str | None,
    published_at: datetime | str | None,
    matched_keywords: list[str],
    classification_framework: str | None = None,
    classification_code: str | None = None,
    classification_label: str | None = None,
    confidence: str | None = None,
    reasoning: str | None = None,
    classified: bool = False,
    classified_by_model: str | None = None,
) -> tuple[str, str | None]:
    """
    Insert one signal if fingerprint is new.
    Returns (status, signal_id) where status is 'ok', 'duplicate', or 'error'.
    On 'ok', runs optional Qdrant upsert (errors swallowed like webhook).
    """
    fp = fingerprint_for_signal(connector_id, url, title)
    dup = (await session.exec(select(Signal).where(Signal.fingerprint == fp))).first()
    if dup:
        return "duplicate", dup.id

    sig = Signal(
        connector_id=connector_id,
        title=(title or "(untitled)")[:2000],
        body=(body or "")[:50000],
        url=url,
        author=author,
        published_at=naive_utc(published_at),
        matched_keywords=json.dumps(matched_keywords),
        fingerprint=fp,
        classification_framework=(classification_framework or "general")[:120],
        classification_code=(classification_code or None),
        classification_label=(classification_label or None),
        confidence=confidence,
        reasoning=reasoning,
        classified=classified,
        classified_by_model=classified_by_model,
    )
    session.add(sig)
    await session.commit()
    await session.refresh(sig)
    signal_id = sig.id
    title_s = sig.title
    body_s = sig.body or ""

    try:
        if os.getenv("QDRANT_URL"):
            vec_text = f"{title_s}\n{body_s[:500]}"
            vec = await get_embedding(vec_text)
            await upsert_signal(signal_id, connector_id, title_s, body_s[:1500], vec)
            row = await session.get(Signal, signal_id)
            if row:
                row.qdrant_synced = True
                session.add(row)
                await session.commit()
    except Exception:
        pass

    return "ok", signal_id


async def touch_connector_poll_ok(session: AsyncSession, connector_id: str, message: str) -> None:
    conn = await session.get(Connector, connector_id)
    if not conn:
        return
    conn.last_polled_at = datetime.utcnow()
    conn.last_poll_status = "ok"
    conn.last_poll_message = message
    session.add(conn)
    await session.commit()
