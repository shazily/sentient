from __future__ import annotations

from datetime import datetime
from email.utils import parsedate_to_datetime
import os
import re

import feedparser
import httpx


def _env_flag(name: str, default: bool) -> bool:
    raw = (os.getenv(name) or "").strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


def _strip_html_to_text(html: str) -> str:
    if not html:
        return ""
    cleaned = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", html)
    m_article = re.search(r"(?is)<article[^>]*>(.*?)</article>", cleaned)
    if m_article:
        cleaned = m_article.group(1)
    m_body = re.search(r"(?is)<body[^>]*>(.*?)</body>", cleaned)
    if m_body:
        cleaned = m_body.group(1)
    cleaned = re.sub(r"(?is)<[^>]+>", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


async def _fetch_fulltext(url: str, timeout_s: float, max_chars: int) -> str:
    if not url:
        return ""
    try:
        async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            text = _strip_html_to_text(resp.text)
            return text[:max_chars]
    except Exception:
        return ""


async def fetch_rss(endpoint: str, output_mapping: dict) -> list[dict]:
    parsed = feedparser.parse(endpoint)
    fulltext_enabled = _env_flag("RSS_FETCH_FULLTEXT_ENABLED", True)
    try:
        fulltext_max_articles = max(0, min(int(os.getenv("RSS_FETCH_FULLTEXT_MAX_ARTICLES", "12")), 60))
    except ValueError:
        fulltext_max_articles = 12
    try:
        fulltext_max_chars = max(500, min(int(os.getenv("RSS_FETCH_FULLTEXT_MAX_CHARS", "16000")), 200000))
    except ValueError:
        fulltext_max_chars = 16000
    try:
        fulltext_timeout = max(1.0, min(float(os.getenv("RSS_FETCH_FULLTEXT_TIMEOUT_SECONDS", "8")), 60.0))
    except ValueError:
        fulltext_timeout = 8.0

    items: list[dict] = []
    for idx, entry in enumerate(parsed.entries):
        published = None
        if entry.get("published"):
            try:
                published = parsedate_to_datetime(entry["published"])
            except Exception:
                published = datetime.utcnow()
        link = entry.get("link")
        body = entry.get("summary", "") or entry.get("description", "")
        if fulltext_enabled and idx < fulltext_max_articles and link:
            full_text = await _fetch_fulltext(link, timeout_s=fulltext_timeout, max_chars=fulltext_max_chars)
            if len(full_text) > len(body or ""):
                body = full_text
        items.append(
            {
                "title": entry.get("title", ""),
                "body": body,
                "url": link,
                "author": entry.get("author"),
                "published_at": published,
            }
        )
    return items
