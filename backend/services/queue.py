from __future__ import annotations

import os

from redis import Redis
from rq import Queue

_redis: Redis | None = None
_ingest_queue: Queue | None = None


def redis_url() -> str:
    return (os.getenv("REDIS_URL") or "").strip()


def ingest_queue() -> Queue | None:
    """Returns RQ ingest queue when REDIS_URL is set; otherwise None (sync poll mode)."""
    global _redis, _ingest_queue
    url = redis_url()
    if not url:
        return None
    if _ingest_queue is None:
        _redis = Redis.from_url(url)
        _ingest_queue = Queue("ingest", connection=_redis)
    return _ingest_queue
