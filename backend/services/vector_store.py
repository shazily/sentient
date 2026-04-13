from __future__ import annotations

import asyncio
import os
import uuid as uuid_mod
from typing import Any

from qdrant_client import QdrantClient
from qdrant_client.http import models as qm

COLLECTION = os.getenv("QDRANT_COLLECTION", "signals")
# nomic-embed-text
VECTOR_SIZE = int(os.getenv("QDRANT_VECTOR_SIZE", "768"))
# Cosine similarity floor (0–1). Empty env = no threshold (legacy behaviour).
_qst_raw = (os.getenv("QDRANT_SCORE_THRESHOLD") or "").strip()
QDRANT_SCORE_THRESHOLD: float | None = float(_qst_raw) if _qst_raw else None
_qdrant: QdrantClient | None = None


def qdrant_url() -> str:
    return (os.getenv("QDRANT_URL") or "").strip()


def client() -> QdrantClient | None:
    global _qdrant
    url = qdrant_url()
    if not url:
        return None
    if _qdrant is None:
        _qdrant = QdrantClient(url=url)
    return _qdrant


def ensure_collection_sync() -> None:
    qc = client()
    if not qc:
        return
    names = {c.name for c in qc.get_collections().collections}
    if COLLECTION not in names:
        qc.create_collection(
            collection_name=COLLECTION,
            vectors_config=qm.VectorParams(size=VECTOR_SIZE, distance=qm.Distance.COSINE),
        )


async def ensure_collection() -> None:
    await asyncio.to_thread(ensure_collection_sync)


def upsert_signal_sync(
    signal_id: str,
    connector_id: str,
    title: str,
    body_excerpt: str,
    vector: list[float],
) -> None:
    qc = client()
    if not qc:
        return
    ensure_collection_sync()
    pid = str(uuid_mod.uuid5(uuid_mod.NAMESPACE_URL, signal_id))
    qc.upsert(
        collection_name=COLLECTION,
        points=[
            qm.PointStruct(
                id=pid,
                vector=vector,
                payload={
                    "signal_id": signal_id,
                    "connector_id": connector_id,
                    "title": title[:500],
                    "body": body_excerpt[:1500],
                },
            )
        ],
    )


async def upsert_signal(
    signal_id: str,
    connector_id: str,
    title: str,
    body_excerpt: str,
    vector: list[float],
) -> None:
    await asyncio.to_thread(upsert_signal_sync, signal_id, connector_id, title, body_excerpt, vector)


def search_sync(
    vector: list[float],
    connector_ids: list[str] | None,
    limit: int = 8,
) -> list[dict[str, Any]]:
    qc = client()
    if not qc:
        return []
    ensure_collection_sync()
    flt: qm.Filter | None = None
    if connector_ids:
        flt = qm.Filter(must=[qm.FieldCondition(key="connector_id", match=qm.MatchAny(any=connector_ids))])
    search_kwargs: dict[str, Any] = {
        "collection_name": COLLECTION,
        "query_vector": vector,
        "query_filter": flt,
        "limit": limit,
        "with_payload": True,
    }
    if QDRANT_SCORE_THRESHOLD is not None:
        search_kwargs["score_threshold"] = QDRANT_SCORE_THRESHOLD
    hits = qc.search(**search_kwargs)
    out: list[dict[str, Any]] = []
    for h in hits:
        pl = h.payload or {}
        out.append(
            {
                "signal_id": pl.get("signal_id"),
                "connector_id": pl.get("connector_id"),
                "score": h.score,
                "title": pl.get("title", ""),
                "body": pl.get("body", ""),
            }
        )
    return out


async def search_vectors(
    vector: list[float],
    connector_ids: list[str] | None,
    limit: int = 8,
) -> list[dict[str, Any]]:
    return await asyncio.to_thread(search_sync, vector, connector_ids, limit)
