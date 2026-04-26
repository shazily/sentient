from __future__ import annotations

import json
import os
from typing import Any

import httpx

from crypto import decrypt_secret
from models import Connector

# connector_type → env var for n8n webhook URL (read at call time so workers pick up compose env).
_CONNECTOR_TO_ENV: dict[str, str] = {
    "rss": "N8N_WEBHOOK_RSS",
    "n8n_rss": "N8N_WEBHOOK_RSS",
    "rest_api": "N8N_WEBHOOK_REST",
    "n8n_rest": "N8N_WEBHOOK_REST",
    "open_data": "N8N_WEBHOOK_OPENDATA",
    "n8n_opendata": "N8N_WEBHOOK_OPENDATA",
    "scraper": "N8N_WEBHOOK_SCRAPER",
    "n8n_scraper": "N8N_WEBHOOK_SCRAPER",
    "upload": "N8N_WEBHOOK_UPLOAD",
    "n8n_upload": "N8N_WEBHOOK_UPLOAD",
}


def _webhook_url_for_connector_type(connector_type: str) -> str | None:
    ct = (connector_type or "").strip().lower()
    env_name = _CONNECTOR_TO_ENV.get(ct)
    if not env_name:
        return None
    return (os.getenv(env_name) or "").strip() or None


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
    url = _webhook_url_for_connector_type(connector.connector_type)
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
