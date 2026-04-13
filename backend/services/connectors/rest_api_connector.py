from __future__ import annotations

from typing import Any
import httpx


def _extract(record: dict[str, Any], mapping: dict[str, str], key: str, default: str = "") -> Any:
    field = mapping.get(key, key)
    return record.get(field, default)


async def fetch_rest_api(endpoint: str, output_mapping: dict, headers: dict[str, str]) -> list[dict]:
    async with httpx.AsyncClient(timeout=35) as client:
        resp = await client.get(endpoint, headers=headers)
        resp.raise_for_status()
        payload = resp.json()

    rows = payload if isinstance(payload, list) else payload.get(output_mapping.get("items_path", "items"), [])
    items: list[dict] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        items.append(
            {
                "title": _extract(row, output_mapping, "title"),
                "body": _extract(row, output_mapping, "body"),
                "url": _extract(row, output_mapping, "url", None),
                "author": _extract(row, output_mapping, "author", None),
                "published_at": _extract(row, output_mapping, "published_at", None),
            }
        )
    return items
