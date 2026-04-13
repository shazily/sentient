from __future__ import annotations

import json
import os
from typing import Any

import httpx

from crypto import decrypt_secret
from models import Connector

WEBHOOK_MAP: dict[str, str | None] = {
    "rss": os.getenv("N8N_WEBHOOK_RSS"),
    "rest_api": os.getenv("N8N_WEBHOOK_REST"),
    "open_data": os.getenv("N8N_WEBHOOK_OPENDATA"),
    "scraper": os.getenv("N8N_WEBHOOK_SCRAPER"),
    "upload": os.getenv("N8N_WEBHOOK_UPLOAD"),
}


def _connector_payload(connector: Connector) -> dict[str, Any]:
    auth: dict[str, Any] | None = None
    if connector.auth_config_encrypted:
        try:
            auth = json.loads(decrypt_secret(connector.auth_config_encrypted))
        except Exception:
            auth = None
    return {
        "id": connector.id,
        "name": connector.name,
        "connector_type": connector.connector_type,
        "endpoint": connector.endpoint,
        "auth_type": connector.auth_type,
        "auth_config": auth,
        "poll_interval_minutes": connector.poll_interval_minutes,
        "scraper_config": json.loads(connector.scraper_config or "{}"),
        "output_mapping": json.loads(connector.output_mapping or "{}"),
        "enabled": connector.enabled,
    }


def trigger_workflow_sync(connector: Connector, timeout: float = 120.0) -> dict[str, Any]:
    """POST connector JSON to the n8n webhook for this connector type (sync, for RQ worker)."""
    url = WEBHOOK_MAP.get(connector.connector_type)
    if not url:
        raise RuntimeError(f"No N8N_WEBHOOK_* configured for connector_type={connector.connector_type}")
    payload = _connector_payload(connector)
    with httpx.Client(timeout=timeout) as client:
        r = client.post(url, json=payload)
        r.raise_for_status()
        try:
            return r.json()
        except Exception:
            return {"raw": r.text[:500]}
