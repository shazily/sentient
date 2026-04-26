from __future__ import annotations

import os

from redis import Redis
from rq import Queue

_ingest_queue: Queue | None = None
_market_mcp_queue: Queue | None = None
_shared: Redis | None = None


def redis_url() -> str:
    return (os.getenv("REDIS_URL") or "").strip()


def get_redis_connection() -> Redis | None:
    """Shared Redis client for RQ and explicit job state (e.g. market MCP UI jobs)."""
    global _shared
    url = redis_url()
    if not url:
        return None
    if _shared is None:
        _shared = Redis.from_url(url)
    return _shared


def ingest_queue() -> Queue | None:
    """Returns RQ ingest queue when REDIS_URL is set; otherwise None (sync poll mode)."""
    global _ingest_queue
    c = get_redis_connection()
    if not c:
        return None
    if _ingest_queue is None:
        _ingest_queue = Queue("ingest", connection=c)
    return _ingest_queue


def market_mcp_queue() -> Queue | None:
    """RQ queue for /api/market/analyse (MCP + Alpha Vantage) — do not run heavy work in the API process."""
    global _market_mcp_queue
    c = get_redis_connection()
    if not c:
        return None
    if _market_mcp_queue is None:
        _market_mcp_queue = Queue("market_mcp", connection=c)
    return _market_mcp_queue
