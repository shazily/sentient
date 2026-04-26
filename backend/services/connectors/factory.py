from __future__ import annotations

import json
from typing import Callable, Awaitable

from crypto import decrypt_secret
from models import Connector
from services.connectors.rest_api_connector import fetch_rest_api
from services.connectors.rss_connector import fetch_rss
from services.connectors.scraper_connector import fetch_scraper


def _auth_headers_and_query(connector: Connector) -> tuple[dict[str, str], dict[str, str]]:
    if connector.auth_type == "none" or not connector.auth_config_encrypted:
        return {}, {}
    cfg = json.loads(decrypt_secret(connector.auth_config_encrypted))
    if connector.auth_type == "api_key":
        # Alpha Vantage style: { "param": "apikey", "value": "..." }
        if cfg.get("param") and cfg.get("value") is not None:
            return {}, {str(cfg["param"]): str(cfg["value"])}
        if cfg.get("key") and cfg.get("value") is not None:
            return {str(cfg["key"]): str(cfg["value"])}, {}
        return {}, {}
    if connector.auth_type == "bearer":
        return {"Authorization": f"Bearer {cfg['token']}"}, {}
    if connector.auth_type == "basic":
        import base64

        token = base64.b64encode(f"{cfg['username']}:{cfg['password']}".encode()).decode()
        return {"Authorization": f"Basic {token}"}, {}
    return {}, {}


def _rss_runner(
    connector: Connector,
    output_mapping: dict,
    scraper_config: dict,
    headers: dict[str, str],
    query: dict[str, str],
) -> Callable[[], Awaitable[list[dict]]]:
    return lambda: fetch_rss(connector.endpoint, output_mapping)


def _rest_runner(
    connector: Connector,
    output_mapping: dict,
    scraper_config: dict,
    headers: dict[str, str],
    query: dict[str, str],
) -> Callable[[], Awaitable[list[dict]]]:
    return lambda: fetch_rest_api(connector.endpoint, output_mapping, headers, query)


def _scraper_runner(
    connector: Connector,
    output_mapping: dict,
    scraper_config: dict,
    headers: dict[str, str],
    query: dict[str, str],
) -> Callable[[], Awaitable[list[dict]]]:
    return lambda: fetch_scraper(connector.endpoint, scraper_config)


def _upload_runner(
    connector: Connector,
    output_mapping: dict,
    scraper_config: dict,
    headers: dict[str, str],
    query: dict[str, str],
) -> Callable[[], Awaitable[list[dict]]]:
    return lambda: fetch_rest_api("about:blank", {}, {}, {})


def _market_analysis_runner(
    connector: Connector,
    output_mapping: dict,
    scraper_config: dict,
    headers: dict[str, str],
    query: dict[str, str],
) -> Callable[[], Awaitable[list[dict]]]:
    async def _empty() -> list[dict]:
        return []

    return _empty


CONNECTOR_REGISTRY: dict[
    str,
    Callable[[Connector, dict, dict, dict[str, str], dict[str, str]], Callable[[], Awaitable[list[dict]]]],
] = {
    "rss": _rss_runner,
    "rest_api": _rest_runner,
    "open_data": _rest_runner,
    "scraper": _scraper_runner,
    "upload": _upload_runner,
    "market_analysis": _market_analysis_runner,
}


def connector_for(connector: Connector) -> Callable[[], Awaitable[list[dict]]]:
    output_mapping = json.loads(connector.output_mapping or "{}")
    scraper_config = json.loads(connector.scraper_config or "{}")
    headers, query = _auth_headers_and_query(connector)
    runner = CONNECTOR_REGISTRY.get(connector.connector_type)
    if not runner:
        raise ValueError(f"Unknown connector type: {connector.connector_type}")
    return runner(connector, output_mapping, scraper_config, headers, query)
