from __future__ import annotations

from datetime import datetime
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx


def _extract(record: dict[str, Any], mapping: dict[str, str], key: str, default: str = "") -> Any:
    field = mapping.get(key, key)
    if not field:
        return default
    return record.get(field, default)


def _merge_query(url: str, extra: dict[str, str]) -> str:
    if not extra:
        return url
    parts = urlsplit(url)
    q = dict(parse_qsl(parts.query, keep_blank_values=True))
    for k, v in extra.items():
        if k:
            q[k] = v
    new_query = urlencode(q)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, new_query, parts.fragment))


def _format_template(tpl: str, row: dict[str, Any]) -> str:
    try:
        return tpl.format(**{k: (v if v is not None else "") for k, v in row.items()})
    except Exception:
        return tpl


def _parse_published(val: Any) -> Any:
    """Return datetime or raw string for downstream naive_utc handling."""
    if val is None:
        return None
    if isinstance(val, datetime):
        return val
    s = str(val).strip()
    if not s:
        return None
    # Alpha Vantage NEWS_SENTIMENT: 20230415T123456
    if "T" in s and len(s) >= 15 and s[8] == "T":
        try:
            return datetime.strptime(s, "%Y%m%dT%H%M%S")
        except ValueError:
            pass
    for fmt in ("%Y-%m-%d", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(s[:19], fmt)
        except ValueError:
            continue
    return s


async def fetch_rest_api(
    endpoint: str,
    output_mapping: dict[str, Any],
    headers: dict[str, str],
    query_params: dict[str, str] | None = None,
) -> list[dict]:
    url = _merge_query(endpoint, query_params or {})
    async with httpx.AsyncClient(timeout=45) as client:
        resp = await client.get(url, headers=headers)
        resp.raise_for_status()
        payload = resp.json()

    items_path = str(output_mapping.get("items_path", "items") or "items")
    rows = payload if isinstance(payload, list) else payload.get(items_path, [])
    if not isinstance(rows, list):
        rows = []

    fw = str(output_mapping.get("classification_framework") or "").strip() or None
    code_default = str(output_mapping.get("classification_code") or "").strip() or None

    title_t = output_mapping.get("title_template")
    body_t = output_mapping.get("body_template")

    out: list[dict] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        if title_t:
            title = _format_template(str(title_t), row)
        else:
            title = str(_extract(row, output_mapping, "title", "") or "").strip()
        if body_t:
            body = _format_template(str(body_t), row)
        else:
            body = str(_extract(row, output_mapping, "body", "") or "").strip()
        pub_raw = _extract(row, output_mapping, "published_at", None)
        pub = _parse_published(pub_raw)
        item = {
            "title": title,
            "body": body,
            "url": _extract(row, output_mapping, "url", None),
            "author": _extract(row, output_mapping, "author", None),
            "published_at": pub,
        }
        if fw:
            item["_classification_framework"] = fw
        cc = str(_extract(row, output_mapping, "classification_code", "") or "").strip() or code_default
        if cc:
            item["_classification_code"] = cc
        out.append(item)
    return out
