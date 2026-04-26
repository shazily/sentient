from __future__ import annotations

import asyncio
import logging

from sqlmodel.ext.asyncio.session import AsyncSession

from database import engine
from models import Connector
from workers.db_sync import sync_session

logger = logging.getLogger(__name__)


def run_poll(connector_id: str) -> dict:
    """
    RQ worker entrypoint: trigger n8n ingest for connector (sync context),
    or run in-process poll for types that do not use n8n (e.g. market_analysis).
    """
    # WARNING so default RQ/worker log level shows receipt (QA: poll job reached worker).
    logger.warning("Received poll job for connector: %s", connector_id)
    with sync_session() as session:
        row = session.get(Connector, connector_id)
        if not row:
            logger.warning("Connector not found: %s", connector_id)
            return {"ok": False, "error": "connector_not_found"}
        if row.connector_type == "market_analysis":
            from services.ingestion import poll_connector

            async def _run() -> dict:
                async with AsyncSession(engine) as async_session:
                    c = await async_session.get(Connector, connector_id)
                    if not c:
                        return {"ok": False, "error": "connector_not_found"}
                    return await poll_connector(async_session, c)

            out = asyncio.run(_run())
            logger.info("sync poll result for market_analysis %s: %s", connector_id, out)
            return {"ok": True, "poll": out}
        try:
            from services.connectors.n8n_client import trigger_workflow_sync

            out = trigger_workflow_sync(row)
            logger.info("n8n trigger result for %s: %s", connector_id, out)
            return {"ok": True, "n8n": out}
        except Exception as exc:
            logger.exception("n8n trigger failed for %s", connector_id)
            raise RuntimeError(f"n8n_trigger_failed:{connector_id}") from exc
