from __future__ import annotations

from datetime import datetime
from email.utils import parsedate_to_datetime
import feedparser


async def fetch_rss(endpoint: str, output_mapping: dict) -> list[dict]:
    parsed = feedparser.parse(endpoint)
    items: list[dict] = []
    for entry in parsed.entries:
        published = None
        if entry.get("published"):
            try:
                published = parsedate_to_datetime(entry["published"])
            except Exception:
                published = datetime.utcnow()
        items.append(
            {
                "title": entry.get("title", ""),
                "body": entry.get("summary", "") or entry.get("description", ""),
                "url": entry.get("link"),
                "author": entry.get("author"),
                "published_at": published,
            }
        )
    return items
