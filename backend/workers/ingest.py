from __future__ import annotations

import logging
import os

from sqlmodel import select

from models import Connector
from workers.db_sync import sync_session

logger = logging.getLogger(__name__)


def run_poll(connector_id: str) -> dict:
    """
    RQ worker entrypoint: trigger n8n ingest for connector (sync context).
    """
    logger.info("Received poll job for connector: %s", connector_id)
    with sync_session() as session:
        row = session.get(Connector, connector_id)
        if not row:
            logger.warning("Connector not found: %s", connector_id)
            return {"ok": False, "error": "connector_not_found"}
        try:
            from services.connectors.n8n_client import trigger_workflow_sync

            out = trigger_workflow_sync(row)
            logger.info("n8n trigger result for %s: %s", connector_id, out)
            return {"ok": True, "n8n": out}
        except Exception as exc:
            logger.exception("n8n trigger failed for %s", connector_id)
            raise RuntimeError(f"n8n_trigger_failed:{connector_id}") from exc
