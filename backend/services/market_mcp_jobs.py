"""
Durable state for /api/market/analyse (Research → Market Analysis UI).
Stored in Redis (not API process memory) so jobs survive restarts and scale with workers.
"""
from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from services.queue import get_redis_connection

# Keep SSE/poll keys bounded (2 days)
_JOB_TTL_SECONDS = 2 * 24 * 60 * 60
_KEY = "sentient:market_mcp:job:{job_id}"


def _hkey(job_id: str) -> str:
    return _KEY.format(job_id=job_id)


def mcp_job_create(redis, job_id: str) -> None:
    now = datetime.utcnow().isoformat() + "Z"
    d = {
        "status": "queued",
        "decision": json.dumps({"_partial": True, "_stage": "queued"}),
        "error": "",
        "_rev": "0",
        "created_at": now,
        "updated_at": now,
    }
    k = _hkey(job_id)
    redis.hset(k, mapping=d)  # type: ignore[union-attr]
    redis.expire(k, _JOB_TTL_SECONDS)  # type: ignore[union-attr]


def mcp_job_touch(redis, job_id: str, **fields: Any) -> int:
    """Update hash fields, increment _rev, refresh TTL. Returns new rev as int."""
    k = _hkey(job_id)
    out = {**fields}
    if "decision" in out and isinstance(out["decision"], (dict, list)):
        out["decision"] = json.dumps(out["decision"], ensure_ascii=True)
    out["updated_at"] = datetime.utcnow().isoformat() + "Z"
    new_rev = int(redis.hincrby(k, "_rev", 1))  # type: ignore[union-attr]
    redis.hset(k, mapping={kk: (vv if isinstance(vv, str) else str(vv)) for kk, vv in out.items()})  # type: ignore[union-attr]
    redis.expire(k, _JOB_TTL_SECONDS)  # type: ignore[union-attr]
    return new_rev


def mcp_job_get(redis, job_id: str) -> dict[str, Any] | None:
    if not redis.exists(_hkey(job_id)):  # type: ignore[union-attr]
        return None
    raw = redis.hgetall(_hkey(job_id))  # type: ignore[union-attr]
    if not raw:
        return None
    # redis returns bytes if decode_responses is False
    def dec(x: bytes | str) -> str:
        return x.decode("utf-8", errors="replace") if isinstance(x, (bytes, bytearray)) else str(x)

    d = {dec(kk): dec(vv) for kk, vv in raw.items()}
    st = d.get("status", "unknown")
    err = d.get("error") or None
    if err == "":
        err = None
    rev = int(d.get("_rev", "0") or 0)
    dec_raw = d.get("decision") or "null"
    try:
        decision = json.loads(dec_raw)
    except json.JSONDecodeError:
        decision = {"_raw": dec_raw}
    return {
        "status": st,
        "decision": decision,
        "error": err,
        "_rev": rev,
        "created_at": d.get("created_at"),
        "updated_at": d.get("updated_at"),
    }


def mcp_job_sync_fetch(job_id: str) -> dict[str, Any] | None:
    r = get_redis_connection()
    if not r:
        return None
    return mcp_job_get(r, job_id)


def mcp_job_set_running(redis, job_id: str) -> None:
    mcp_job_touch(
        redis,
        job_id,
        status="running",
        decision={"_partial": True, "_stage": "mcp market analysis starting"},
    )


def mcp_job_set_complete(redis, job_id: str, decision: dict[str, Any]) -> None:
    mcp_job_touch(redis, job_id, status="complete", error="", decision=decision)


def mcp_job_set_failed(redis, job_id: str, message: str) -> None:
    mcp_job_touch(redis, job_id, status="failed", error=message, decision={"_partial": False, "_stage": "failed"})


def mcp_job_apply_partial(redis, job_id: str, partial: dict[str, Any]) -> None:
    mcp_job_touch(redis, job_id, decision=partial)
