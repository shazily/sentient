"""
RQ entrypoint: Research UI → /api/market/analyse (MCP + Alpha Vantage).
Runs the async `run_market_analysis` in a fresh event loop — not in the API process.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date

import services.market_analysis_codes as _ma_codes
from typing import Any

logger = logging.getLogger(__name__)


def run_mcp_ui_job(job_id: str, payload: dict[str, Any]) -> None:
    from services.llm.sync_factory import load_active_provider_sync
    from services.market_mcp_jobs import mcp_job_apply_partial, mcp_job_set_complete, mcp_job_set_failed, mcp_job_set_running
    from services.market_agent import run_market_analysis
    from services.queue import get_redis_connection

    active = load_active_provider_sync()
    active_desc = (
        f"{active.provider_type}/{active.active_model}" if active and active.active_model else "(none)"
    )
    logger.warning("Starting MCP market analysis job %s (active_provider=%s)", job_id, active_desc)

    async def _go() -> None:
        r = get_redis_connection()
        if not r:
            _ma_codes.log_event(
                "MA-W01",
                "get_redis_connection returned None; worker cannot run job",
                level=logging.ERROR,
                job_id=job_id,
            )
            return
        mcp_job_set_running(r, job_id)

        async def on_partial(p: dict[str, Any]) -> None:
            r2 = get_redis_connection()
            if r2:
                await asyncio.to_thread(mcp_job_apply_partial, r2, job_id, p)

        ad = (payload.get("analysis_date") or "").strip() or date.today().isoformat()
        try:
            decision = await run_market_analysis(
                ticker=(payload.get("ticker") or "").strip().upper(),
                analysis_date=ad,
                llm_provider=str(payload.get("llm_provider") or "openai"),
                deep_model=str(payload.get("deep_think_llm") or ""),
                quick_model=str(payload.get("quick_think_llm") or ""),
                debate_rounds=int(payload.get("debate_rounds") or 2),
                selected_analysts=list(payload.get("analysts") or []),
                on_partial=on_partial,
                job_id=job_id,
            )
            r3 = get_redis_connection()
            if r3:
                mcp_job_set_complete(r3, job_id, decision)
            logger.warning("MCP market analysis %s complete: %s", job_id, decision.get("action"))
        except Exception as e:  # noqa: BLE001
            import traceback

            _ma_codes.log_event("MA-W02", "unhandled exception in run_market_analysis", level=logging.ERROR, job_id=job_id, exc=e)
            logger.error("MCP market analysis %s failed: %s\n%s", job_id, e, traceback.format_exc())
            r4 = get_redis_connection()
            if r4:
                mcp_job_set_failed(r4, job_id, _ma_codes.format_worker_failure("MA-W02", e))
            raise

    asyncio.run(_go())
