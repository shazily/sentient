from __future__ import annotations

import os
import time
from datetime import datetime

from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from models import Connector, Keyword
from services.connectors.factory import connector_for
from services.signal_ingest import insert_signal_from_ingest


def _match_keywords(title: str, body: str, terms: list[str]) -> list[str]:
    text = f"{title} {body}".lower()
    return [t for t in terms if t.lower() in text]


def _row_text(row: dict) -> tuple[str, str]:
    title = (row.get("title") or "").strip()
    body = (row.get("body") or "").strip()
    return title, body


async def _fetch_rows(connector: Connector) -> tuple[list[dict], str | None]:
    """Step 1: pull raw rows from the connector strategy. Returns (rows, error)."""
    try:
        strategy = connector_for(connector)
        rows = await strategy()
        return rows, None
    except Exception as exc:
        return [], str(exc)


async def preview_connector_fetch(session: AsyncSession, connector: Connector, *, item_limit: int = 50) -> dict:
    """
    Step 2: show what was fetched and which rows match this source's keywords (no DB persistence).
    """
    keywords = (await session.exec(select(Keyword).where(Keyword.connector_id == connector.id))).all()
    terms = [k.term for k in keywords]
    rows, err = await _fetch_rows(connector)
    if err:
        return {
            "ok": False,
            "error": err,
            "keyword_terms": terms,
            "fetched_total": 0,
            "matched_count": 0,
            "no_match_count": 0,
            "items": [],
        }

    matched_items: list[dict] = []
    no_match_count = 0
    matched_count = 0
    fetched_total = 0
    for row in rows:
        title, body = _row_text(row)
        if not title and not body:
            continue
        fetched_total += 1
        matches = _match_keywords(title, body, terms)
        keyword_ok = (not terms) or bool(matches)
        entry = {
            "title": title or "(untitled)",
            "body": body[:2000] if body else "",
            "url": row.get("url"),
            "matched_keywords": matches,
            "matches_keywords": keyword_ok,
        }
        if keyword_ok:
            matched_count += 1
            if len(matched_items) < item_limit:
                matched_items.append(entry)
        else:
            no_match_count += 1

    return {
        "ok": True,
        "keyword_terms": terms,
        "fetched_total": fetched_total,
        "matched_count": matched_count,
        "no_match_count": no_match_count,
        "items": matched_items,
    }


async def preview_connector_fetch_with_terms(
    connector: Connector,
    terms: list[str],
    *,
    item_limit: int = 50,
) -> dict:
    """
    Like preview_connector_fetch, but uses provided keyword terms (no DB / no connector id required).
    Used for wizard dry-runs before a connector row exists.
    """
    rows, err = await _fetch_rows(connector)
    if err:
        return {
            "ok": False,
            "error": err,
            "keyword_terms": terms,
            "fetched_total": 0,
            "matched_count": 0,
            "no_match_count": 0,
            "items": [],
        }

    matched_items: list[dict] = []
    no_match_count = 0
    matched_count = 0
    fetched_total = 0
    for row in rows:
        title, body = _row_text(row)
        if not title and not body:
            continue
        fetched_total += 1
        matches = _match_keywords(title, body, terms)
        keyword_ok = (not terms) or bool(matches)
        entry = {
            "title": title or "(untitled)",
            "body": body[:2000] if body else "",
            "url": row.get("url"),
            "matched_keywords": matches,
            "matches_keywords": keyword_ok,
        }
        if keyword_ok:
            matched_count += 1
            if len(matched_items) < item_limit:
                matched_items.append(entry)
        else:
            no_match_count += 1

    return {
        "ok": True,
        "keyword_terms": terms,
        "fetched_total": fetched_total,
        "matched_count": matched_count,
        "no_match_count": no_match_count,
        "items": matched_items,
    }


async def poll_connector(session: AsyncSession, connector: Connector) -> dict:
    """
    Run fetch + keyword filter; persist new Signal rows (sync path when Redis queue is off).
    """
    if connector.connector_type == "upload":
        return {"ingested": 0, "skipped_duplicate": 0, "skipped_no_match": 0, "fetched_total": 0, "errors": []}

    cid = connector.id
    keywords = (await session.exec(select(Keyword).where(Keyword.connector_id == cid))).all()
    terms = [k.term for k in keywords]
    stats = {"ingested": 0, "skipped_duplicate": 0, "skipped_no_match": 0, "fetched_total": 0, "errors": []}
    fetch_started = time.perf_counter()
    rows, err = await _fetch_rows(connector)
    if err:
        connector.last_polled_at = datetime.utcnow()
        connector.last_poll_status = "error"
        connector.last_poll_message = err
        session.add(connector)
        await session.commit()
        return {**stats, "errors": [err]}

    matched_rows: list[tuple[dict, list[str]]] = []
    skipped_nm = 0
    eligible: list[dict] = []
    for row in rows:
        title, body = _row_text(row)
        if not title and not body:
            continue
        eligible.append(row)
        stats["fetched_total"] += 1
        matches = _match_keywords(title, body, terms)
        if terms and not matches:
            skipped_nm += 1
            continue
        matched_rows.append((row, matches))

    keyword_fallback = False
    fallback_n = 0
    if terms and not matched_rows and eligible:
        # Topic tags are a gate: if every headline misses, nothing would persist and the connector stays at 0 signals.
        # Ingest a capped slice anyway so retrieval/chat can use the feed (matched_keywords empty).
        raw_fb = (os.getenv("POLL_FALLBACK_WHEN_NO_KEYWORD_MATCH") or "30").strip()
        try:
            fb_cap = max(0, min(int(raw_fb), 100))
        except ValueError:
            fb_cap = 30
        if fb_cap > 0:
            keyword_fallback = True
            fallback_n = min(fb_cap, len(eligible))
            for row in eligible[:fallback_n]:
                matched_rows.append((row, []))

    stats["skipped_no_match"] = skipped_nm
    cap = max(1, min(int(os.getenv("MAX_SIGNALS_PER_SYNC_POLL", "80")), 500))
    capped = 0
    for i, (row, matches) in enumerate(matched_rows):
        if i >= cap:
            capped = len(matched_rows) - cap
            break
        title, body = _row_text(row)
        st, _ = await insert_signal_from_ingest(
            session,
            connector_id=cid,
            title=title or "(untitled)",
            body=body,
            url=row.get("url"),
            author=row.get("author"),
            published_at=row.get("published_at"),
            matched_keywords=matches,
        )
        if st == "duplicate":
            stats["skipped_duplicate"] += 1
        elif st == "ok":
            stats["ingested"] += 1

    conn_row = await session.get(Connector, cid)
    if conn_row:
        conn_row.last_polled_at = datetime.utcnow()
        conn_row.last_poll_status = "ok"
        ms = int((time.perf_counter() - fetch_started) * 1000)
        fb_note = (
            f" — tag gate 0 matches; ingested {fallback_n} headline(s) without tag overlap (fallback)"
            if keyword_fallback
            else ""
        )
        msg = (
            f"{stats['fetched_total']} fetched, {stats['ingested']} ingested, "
            f"{stats['skipped_duplicate']} dupes, {skipped_nm} no keyword match"
            + (f", capped {capped}" if capped else "")
            + fb_note
            + f" ({ms}ms)"
        )
        conn_row.last_poll_message = msg
        session.add(conn_row)
        await session.commit()

    return stats
