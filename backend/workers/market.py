from __future__ import annotations

import logging

from services.market_analysis_run import run_trading_agents_job, update_connector_poll_error_sync

logger = logging.getLogger(__name__)


def run_trading_agents(
    connector_id: str,
    ticker: str,
    date: str,
    depth: str = "medium",
    analysts: list | None = None,
    quick_model: str | None = None,
    deep_model: str | None = None,
) -> dict:
    """RQ worker entrypoint for POST /api/connectors/{id}/analyse."""
    logger.info("market job start connector=%s ticker=%s date=%s", connector_id, ticker, date)
    try:
        out = run_trading_agents_job(
            connector_id,
            ticker,
            date,
            depth=depth or "medium",
            analysts=list(analysts) if analysts else None,
            quick_model=quick_model,
            deep_model=deep_model,
        )
        logger.info("market job done connector=%s signal=%s", connector_id, out.get("signal_id"))
        return out
    except Exception as exc:
        logger.exception("market job failed connector=%s", connector_id)
        try:
            update_connector_poll_error_sync(connector_id, str(exc))
        except Exception:
            logger.exception("failed to persist connector error status")
        raise
