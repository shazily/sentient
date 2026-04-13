from __future__ import annotations

from datetime import datetime

from models import Connector
from services.connectors.factory import connector_for


async def test_connector_connection(connector: Connector) -> dict:
    started = datetime.utcnow()
    try:
        strategy = connector_for(connector)
        rows = await strategy()
        sample = rows[:3]
        return {
            "ok": True,
            "status": "ok",
            "message": f"Connection succeeded. Retrieved {len(rows)} item(s).",
            "sample_count": len(sample),
            "sample": sample,
            "started_at": started.isoformat(),
            "finished_at": datetime.utcnow().isoformat(),
        }
    except Exception as exc:
        return {
            "ok": False,
            "status": "error",
            "message": f"Connection failed. {exc}",
            "sample_count": 0,
            "sample": [],
            "started_at": started.isoformat(),
            "finished_at": datetime.utcnow().isoformat(),
        }
