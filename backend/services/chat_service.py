from __future__ import annotations

import asyncio
import json
import re
import time
from datetime import date
from typing import Any

from sqlalchemy import or_
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from models import ChatMessage, Keyword, Signal
from services.embeddings import get_embedding
from services.llm.base import LLMProvider
from services.market_analysis_run import run_trading_agents_job
from services.market_chat import enqueue_market_analysis, first_market_connector_id, recent_market_analysis_signal
from services.market_intent import detect_market_intent
from services.vector_store import qdrant_url, search_vectors


def estimate_tokens(text: str) -> int:
    return max(1, len(text) // 4)


def _norm_signal_id(value: object | None) -> str:
    """Normalize vector/DB ids so SQL `IN` and JSON round-trips stay consistent."""
    if value is None:
        return ""
    return str(value).strip()


def _normalize_research_topic_terms(terms: list[str] | None) -> list[str] | None:
    """None = caller did not specify (use DB connector keywords). Empty list = explicit no session filters."""
    if terms is None:
        return None
    out: list[str] = []
    seen: set[str] = set()
    for t in terms:
        raw = (t or "").strip()
        if len(raw) < 2:
            continue
        k = raw.lower()
        if k in seen:
            continue
        seen.add(k)
        out.append(raw)
    return out[:40]


async def _retrieval_query_enriched(
    session: AsyncSession,
    user_query: str,
    connector_ids: list[str],
    *,
    research_topic_terms: list[str] | None = None,
) -> str:
    """Append topic tags so vector + keyword retrieval align with the user's filters."""
    q = user_query.strip()
    if not connector_ids:
        return q
    norm = _normalize_research_topic_terms(research_topic_terms)
    if norm is not None:
        terms = sorted(norm, key=str.lower)
    else:
        rows = (await session.exec(select(Keyword).where(col(Keyword.connector_id).in_(connector_ids)))).all()
        terms = sorted({(r.term or "").strip() for r in rows if (r.term or "").strip()}, key=str.lower)
    if not terms:
        return q
    tail = ", ".join(terms[:36])
    return f"{q}\n\n(Topic tags in scope for retrieval: {tail})"


async def _scope_keyword_terms_list(
    session: AsyncSession,
    connector_ids: list[str],
    *,
    research_topic_terms: list[str] | None = None,
) -> list[str]:
    """Distinct topic tags: session filters when provided, else connector ingest keywords."""
    if not connector_ids:
        return []
    norm = _normalize_research_topic_terms(research_topic_terms)
    if norm is not None:
        return norm
    rows = (await session.exec(select(Keyword).where(col(Keyword.connector_id).in_(connector_ids)))).all()
    out: list[str] = []
    seen: set[str] = set()
    for r in rows:
        t = (r.term or "").strip()
        if len(t) < 2:
            continue
        k = t.lower()
        if k in seen:
            continue
        seen.add(k)
        out.append(t)
    return out[:40]


async def _keyword_term_union_search(
    session: AsyncSession,
    terms: list[str],
    connector_ids: list[str] | None,
    limit: int,
) -> list[dict[str, Any]]:
    """SQL OR across terms on title/body when vector hits ignore the user's topic tags."""
    or_clauses: list = []
    for t in terms:
        raw = (t or "").strip()
        if len(raw) < 2:
            continue
        p = f"%{raw}%"
        or_clauses.append(or_(Signal.title.ilike(p), Signal.body.ilike(p)))
    if not or_clauses:
        return []
    stmt = (
        select(Signal)
        .where(or_(*or_clauses))
        .order_by(col(Signal.fetched_at).desc())
        .limit(limit)
    )
    if connector_ids:
        stmt = stmt.where(col(Signal.connector_id).in_(connector_ids))
    rows = (await session.exec(stmt)).all()
    return [
        {
            "signal_id": r.id,
            "connector_id": r.connector_id,
            "score": 1.0,
            "title": r.title,
            "body": (r.body or "")[:1500],
        }
        for r in rows
    ]


_KW_STOP = frozenset(
    """
    the and for you are was has have had from with that this your what when where which who
    how why can could would should will may might about into just than then there here some any
    all each other more most use let its our out also not but using based give summary summarize
    briefly cite citations please tell describe list show only just summarise summarize
    today yesterday tomorrow now latest news story stories week month year time new update updates
    talking talks talk said says say report reports according sources source
    pull pulls push pushes run runs make makes get gets see data
    match matches matched keyword keywords interests interest
    my me we corpus ingested below numbered passages passage blocks block
    key headline headlines day days seven six five four three two eight nine
    selected select highlights digest roundup overview across versus prior
    substantive strongest visible retrieved articles article ingested ingests
    whole word words token tokens parsed parse comparing compare overlap
    important importantly development developments roughly past
    sentence sentences paragraph paragraphs bullet bullets
    they them their theirs matter matters implies imply
    one
    """.split()
)

# Short tokens that are still discriminative when bounded as whole words.
_QUERY_SHORT_TOKENS = frozenset({"us", "uk", "eu", "un", "ai", "dc", "im", "hr"})


def _significant_query_tokens(q: str) -> list[str]:
    """Tokens from the user's question for lexical grounding (no connector tag merge)."""
    raw = [t.lower() for t in re.findall(r"[A-Za-z][A-Za-z0-9\-]{1,}", q)]
    out: list[str] = []
    seen: set[str] = set()
    for t in raw:
        if len(t) < 2 or t in _KW_STOP:
            continue
        if len(t) == 2 and t not in _QUERY_SHORT_TOKENS:
            continue
        if len(t) == 2 and t in _QUERY_SHORT_TOKENS:
            pass
        elif len(t) < 3:
            continue
        if t in seen:
            continue
        seen.add(t)
        out.append(t)
    return out[:20]


def _token_matches_blob(blob_lower: str, token: str) -> bool:
    """Whole-token / word-boundary match so e.g. query 'pull' does not match 'pulls' in a headline."""
    tok = (token or "").strip().lower()
    if not tok:
        return False
    if len(tok) <= 2:
        return bool(re.search(rf"(?<![a-z0-9]){re.escape(tok)}(?![a-z0-9])", blob_lower, re.I))
    return bool(re.search(rf"(?<![a-z0-9]){re.escape(tok)}(?![a-z0-9])", blob_lower, re.I))


def _overlap_count(blob_lower: str, tokens: list[str]) -> int:
    return sum(1 for t in tokens if _token_matches_blob(blob_lower, t))


def _parse_matched_keywords_json(raw: str | None) -> list[str]:
    if not raw or not str(raw).strip():
        return []
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(parsed, list):
        return []
    return [str(x).strip() for x in parsed if str(x).strip()]


async def _enrich_hits_matched_keywords(session: AsyncSession, hits: list[dict[str, Any]]) -> None:
    """Attach connector ingest `matched_keywords` (preview/ingest keyword gate)."""
    ids = [_norm_signal_id(h.get("signal_id")) for h in hits if _norm_signal_id(h.get("signal_id"))]
    if not ids:
        return
    rows = list((await session.exec(select(Signal).where(col(Signal.id).in_(ids)))).all())
    by_id = {_norm_signal_id(r.id).lower(): r for r in rows}
    for h in hits:
        sid = _norm_signal_id(h.get("signal_id"))
        row = by_id.get(sid.lower()) if sid else None
        if not row:
            h.setdefault("matched_keywords", [])
            continue
        h["matched_keywords"] = _parse_matched_keywords_json(row.matched_keywords)


def _clamp_bracket_citations(text: str, max_k: int) -> str:
    """Strip hallucinated source markers like [9] when only 8 blocks exist; keep [2016] etc."""
    if max_k <= 0 or not text:
        return text

    def repl(m: re.Match) -> str:
        k = int(m.group(1))
        if k <= max_k:
            return m.group(0)
        # Citation-like indices only (avoid eating four-digit years).
        if max_k < k <= 64:
            return ""
        return m.group(0)

    return re.sub(r"\[(\d+)\]", repl, text)


_PROMO_SHELL_PHRASES = (
    "top stories",
    "breaking news",
    "live reporting",
    "follow news topics",
    "match your interests",
    "news app",
    "download the app",
    "get the app",
    "breaking news, live",
)


def _drop_promotional_app_shell_hits(
    hits: list[dict[str, Any]],
    pin_id_set: set[str],
) -> list[dict[str, Any]]:
    """Remove feed/app landing rows (e.g. 'BBC News app' + marketing blurb) mistaken for articles."""
    out: list[dict[str, Any]] = []
    for h in hits:
        sid = _norm_signal_id(h.get("signal_id")).lower()
        if sid and sid in pin_id_set:
            out.append(h)
            continue
        title = (h.get("title") or "").strip()
        body = ((h.get("body") or "")[:1500]).lower()
        tl = title.lower()
        if "news app" in tl or (tl.endswith(" app") and "news" in tl):
            continue
        phrase_hits = sum(1 for p in _PROMO_SHELL_PHRASES if p in body or p in tl)
        if phrase_hits >= 2 and len(title) < 72:
            continue
        if phrase_hits >= 3:
            continue
        out.append(h)
    return out


def _narrow_scope_terms_with_user_focus(user_query: str, terms_scope: list[str]) -> list[str]:
    """When the question names topics that overlap saved tags, OR/union only those tags — not every tag on every feed."""
    base = [(x or "").strip() for x in terms_scope if (x or "").strip()]
    if not base:
        return []
    utoks = set(_significant_query_tokens(user_query))
    if not utoks:
        return list(dict.fromkeys(base))
    narrowed: list[str] = []
    seen_sl: set[str] = set()
    for t in base:
        sl = t.lower()
        if sl in seen_sl:
            continue
        hit = False
        for u in utoks:
            if len(u) < 3 and u not in _QUERY_SHORT_TOKENS:
                continue
            if u == sl or (len(u) >= 4 and u in sl) or (len(sl) >= 4 and sl in u):
                hit = True
                break
        if hit:
            narrowed.append(t)
            seen_sl.add(sl)
    return narrowed if narrowed else list(dict.fromkeys(base))


def _filter_and_rank_hits_by_user_query(
    user_query: str,
    hits: list[dict[str, Any]],
    pin_id_set: set[str],
    limit: int,
) -> list[dict[str, Any]]:
    """Drop vector noise: require token overlap with the actual question (pins always kept)."""
    tokens = _significant_query_tokens(user_query)
    if not tokens:
        return hits[:limit]
    norm_pins = {p.strip().lower() for p in pin_id_set if p and str(p).strip()}

    scored: list[tuple[float, int, dict[str, Any]]] = []
    for h in hits:
        sid = _norm_signal_id(h.get("signal_id"))
        blob = f"{h.get('title') or ''} {(h.get('body') or '')}"
        bl = blob.lower()
        ov = _overlap_count(bl, tokens)
        h["query_overlap"] = int(ov)
        mk_list = h.get("matched_keywords") if isinstance(h.get("matched_keywords"), list) else []
        mk_blob = " ".join(str(x).strip().lower() for x in mk_list if str(x).strip())
        mk_ov = _overlap_count(mk_blob, tokens) if mk_blob else 0
        h["ingest_tag_overlap"] = int(mk_ov)
        pinned = bool(sid and sid.lower() in norm_pins)
        if pinned:
            scored.append((10_000.0 + float(ov) + float(mk_ov) * 40.0, ov, h))
            continue
        vs = float(h.get("score") or 0.0)
        scored.append((float(ov) * 50.0 + float(mk_ov) * 42.0 + vs, ov, h))

    scored.sort(key=lambda x: -x[0])
    max_tok_len = max((len(t) for t in tokens), default=0)
    required = 1 if max_tok_len >= 5 else (2 if len(tokens) >= 3 else 1)

    out: list[dict[str, Any]] = []
    for _prio, ov, h in scored:
        sid = _norm_signal_id(h.get("signal_id"))
        pinned = bool(sid and sid.lower() in norm_pins)
        mk_ov = int(h.get("ingest_tag_overlap") or 0)
        if not pinned and ov < required and mk_ov < 1:
            continue
        out.append(h)
        if len(out) >= limit:
            break

    if not out:
        for _prio, ov, h in scored:
            sid = _norm_signal_id(h.get("signal_id"))
            pinned = bool(sid and sid.lower() in norm_pins)
            mk_ov = int(h.get("ingest_tag_overlap") or 0)
            if pinned or ov >= 1 or mk_ov >= 1:
                out.append(h)
                if len(out) >= limit:
                    break

    return out[:limit]


async def _fallback_keyword_search(
    session: AsyncSession,
    query: str,
    connector_ids: list[str],
    limit: int,
) -> list[dict[str, Any]]:
    q = query.strip()[:200]
    if not q:
        return []

    async def _run_stmt(where_clause):
        stmt = (
            select(Signal)
            .where(where_clause)
            .order_by(col(Signal.fetched_at).desc())
            .limit(limit)
        )
        if connector_ids:
            stmt = stmt.where(col(Signal.connector_id).in_(connector_ids))
        rows = (await session.exec(stmt)).all()
        return [
            {
                "signal_id": r.id,
                "connector_id": r.connector_id,
                "score": 1.0,
                "title": r.title,
                "body": (r.body or "")[:1500],
            }
            for r in rows
        ]

    pat = f"%{q}%"
    hits = await _run_stmt(or_(Signal.title.ilike(pat), Signal.body.ilike(pat)))
    if hits:
        return hits

    raw_tokens = [t.lower() for t in re.findall(r"[A-Za-z][A-Za-z0-9\-]{2,}", q)]
    tokens = [t for t in raw_tokens if t not in _KW_STOP and len(t) >= 3][:12]
    if not tokens:
        tokens = [t for t in raw_tokens if len(t) >= 4][:8]
    if not tokens:
        return []
    or_clauses = []
    for t in tokens:
        p = f"%{t}%"
        or_clauses.append(or_(Signal.title.ilike(p), Signal.body.ilike(p)))
    return await _run_stmt(or_(*or_clauses))


async def _hits_from_pinned_previews(
    session: AsyncSession,
    pinned: list[dict[str, Any]],
    connector_ids: list[str],
    limit: int,
) -> list[dict[str, Any]]:
    """Prefer stored Signals that match rows the user checked in the live preview (url or title per connector)."""
    hits: list[dict[str, Any]] = []
    seen: set[str] = set()
    for p in pinned:
        if len(hits) >= limit:
            break
        cid = (p.get("connector_id") or "").strip()
        if not cid:
            continue
        if connector_ids and cid not in connector_ids:
            continue
        url = (p.get("url") or "").strip() or None
        title = (p.get("title") or "").strip()
        if not title and not url:
            continue
        stmt = select(Signal).where(Signal.connector_id == cid)
        if url and title:
            stmt = stmt.where(or_(Signal.url == url, Signal.title == title))
        elif url:
            stmt = stmt.where(Signal.url == url)
        else:
            stmt = stmt.where(Signal.title == title)
        stmt = stmt.order_by(col(Signal.fetched_at).desc()).limit(1)
        row = (await session.exec(stmt)).first()
        if row and row.id not in seen:
            hits.append(
                {
                    "signal_id": row.id,
                    "connector_id": row.connector_id,
                    "score": 2.0,
                    "title": row.title,
                    "body": (row.body or "")[:1500],
                }
            )
            seen.add(row.id)
    return hits


_RETRIEVAL_BOILERPLATE_PREFIXES = (
    "from my corpus only:",
    "from my corpus only",
    "using only the sources below:",
    "using only the numbered sources:",
    "using only the sources provided:",
    "answer using only the sources",
    "strictly from ingested sources",
)


def _user_question_for_retrieval(q: str) -> str:
    """Strip analyst template noise so embeddings + lexical filters track the user's real topic."""
    s = (q or "").strip()
    if not s:
        return ""
    low = s.lower()
    for p in _RETRIEVAL_BOILERPLATE_PREFIXES:
        if low.startswith(p):
            s = s[len(p) :].lstrip(" :;\n\t").strip()
            low = s.lower()
    line = s.split("\n", 1)[0].strip()
    if len(line) > 240:
        cut = line[:240]
        dot = cut.rfind(". ")
        line = (cut[: dot + 1] if dot > 30 else cut).strip()
    return line or (q or "").strip()[:320]


def _dedupe_hits_by_signal_id(hits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep one row per signal (best vector/keyword score wins)."""
    order: list[str] = []
    by_sid: dict[str, dict[str, Any]] = {}
    for h in hits:
        sid = _norm_signal_id(h.get("signal_id")).lower()
        if not sid:
            continue
        prev = by_sid.get(sid)
        if prev is None:
            by_sid[sid] = h
            order.append(sid)
            continue
        if float(h.get("score") or 0.0) > float(prev.get("score") or 0.0):
            by_sid[sid] = h
    return [by_sid[s] for s in order]


def _merge_hits(pin_hits: list[dict[str, Any]], normal_hits: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    out = list(pin_hits)
    seen = {h["signal_id"] for h in out if h.get("signal_id")}
    for h in normal_hits:
        if len(out) >= limit:
            break
        sid = h.get("signal_id")
        if not sid or sid in seen:
            continue
        out.append(h)
        seen.add(sid)
    return out[:limit]


async def respond_with_signals(
    session: AsyncSession,
    provider: LLMProvider | None,
    model: str | None,
    query: str,
    connector_ids: list[str],
    pinned_articles: list[dict[str, Any]] | None = None,
    research_topic_terms: list[str] | None = None,
) -> tuple[str, list[str], str | None, int, int, list[dict[str, Any]]]:
    """Returns (assistant_text, signal_ids, model, token_usage, latency_ms, context_hits).

    ``context_hits`` is the ordered list actually sent to the LLM (same length/order as [1]…[n]).
    """
    started = time.perf_counter()
    ticker, _ = detect_market_intent(query)
    pins: list[dict[str, Any]] = list(pinned_articles or [])
    if ticker and connector_ids:
        mc = await first_market_connector_id(session, connector_ids)
        if mc:
            recent = await recent_market_analysis_signal(
                session, ticker=ticker, connector_ids=connector_ids, days=1
            )
            if recent is None:
                job_id, mode = await enqueue_market_analysis(
                    session,
                    connector_id=mc,
                    ticker=ticker,
                    analysis_date=date.today().isoformat(),
                )
                if mode == "queued":
                    msg = (
                        f"Running market analysis on **{ticker}**. This can take 30–90 seconds. "
                        f"Job ID: `{job_id}`.\n\nAsk again in a little while to ground answers in the saved report, "
                        "or use **Analyse** on the market source card."
                    )
                    usage = estimate_tokens(query) + estimate_tokens(msg)
                    return msg, [], model, usage, int((time.perf_counter() - started) * 1000), []
                try:
                    await asyncio.to_thread(
                        run_trading_agents_job,
                        mc,
                        ticker,
                        date.today().isoformat(),
                    )
                except Exception as exc:
                    msg = f"Market analysis could not complete: {exc}"
                    usage = estimate_tokens(query) + estimate_tokens(msg)
                    return msg, [], model, usage, int((time.perf_counter() - started) * 1000), []
                recent = await recent_market_analysis_signal(
                    session, ticker=ticker, connector_ids=connector_ids, days=1
                )
            if recent:
                pins.append(
                    {
                        "connector_id": recent.connector_id,
                        "url": recent.url,
                        "title": recent.title,
                    }
                )

    if not provider or not model:
        msg = '{"error": "No LLM provider configured. Go to Admin → Models to set one up."}'
        usage = estimate_tokens(query) + estimate_tokens(msg)
        return msg, [], None, usage, int((time.perf_counter() - started) * 1000), []

    hits: list[dict[str, Any]] = []
    pin_hits = await _hits_from_pinned_previews(session, pins, connector_ids, 8) if pins else []
    retrieval_query = await _retrieval_query_enriched(
        session, query, connector_ids, research_topic_terms=research_topic_terms
    )
    query_focus = _user_question_for_retrieval(query)
    q_lex = (query_focus or query).strip()
    vec_query = query_focus or query.strip()
    try:
        if qdrant_url():
            qvec = await get_embedding(vec_query or retrieval_query)
            hits = await search_vectors(qvec, connector_ids or None, limit=24)
        if not hits:
            # Never pass enriched query here — synthetic words like "topic"/"tags" false-match rows.
            hits = await _fallback_keyword_search(session, vec_query, connector_ids, limit=24)
    except Exception as exc:
        msg = f"No retrieval available ({exc}). Configure Qdrant and Ollama embeddings, or ensure signals exist for keyword fallback."
        usage = estimate_tokens(query) + estimate_tokens(msg)
        return msg, [], model, usage, int((time.perf_counter() - started) * 1000), []

    if pin_hits:
        hits = _merge_hits(pin_hits, hits, 24)
    else:
        hits = hits[:24]

    pin_id_set = {_norm_signal_id(h.get("signal_id")).lower() for h in pin_hits if h.get("signal_id")}
    hits = _drop_promotional_app_shell_hits(hits, pin_id_set)

    terms_scope = await _scope_keyword_terms_list(
        session, connector_ids, research_topic_terms=research_topic_terms
    )
    terms_effective = _narrow_scope_terms_with_user_focus(query_focus or query, terms_scope) if terms_scope else []
    if terms_effective:
        tlow = [t.strip().lower() for t in terms_effective if len(t.strip()) >= 2]

        def _hit_matches_scope_terms(hit: dict[str, Any]) -> bool:
            sid = _norm_signal_id(hit.get("signal_id"))
            if sid and sid.lower() in pin_id_set:
                return True
            blob = f"{hit.get('title') or ''} {(hit.get('body') or '')}".lower()
            return any(_token_matches_blob(blob, tok) for tok in tlow)

        filtered = [h for h in hits if _hit_matches_scope_terms(h)]
        if filtered:
            hits = filtered[:24]
        elif tlow:
            union_hits = await _keyword_term_union_search(session, terms_effective, connector_ids, 24)
            hits = _merge_hits(pin_hits, union_hits, 24) if pin_hits else union_hits[:24]

    await _enrich_hits_matched_keywords(session, hits)
    hits = _dedupe_hits_by_signal_id(hits)
    hits = _filter_and_rank_hits_by_user_query(q_lex, hits, pin_id_set, limit=8)
    hits = _dedupe_hits_by_signal_id(hits)
    for h in hits:
        if "query_overlap" not in h:
            toks = _significant_query_tokens(q_lex)
            bl = f"{h.get('title') or ''} {(h.get('body') or '')}".lower()
            h["query_overlap"] = int(_overlap_count(bl, toks)) if toks else 0
        if "ingest_tag_overlap" not in h:
            mk_list = h.get("matched_keywords") if isinstance(h.get("matched_keywords"), list) else []
            mk_blob = " ".join(str(x).strip().lower() for x in mk_list if str(x).strip())
            toks2 = _significant_query_tokens(q_lex)
            h["ingest_tag_overlap"] = int(_overlap_count(mk_blob, toks2)) if mk_blob and toks2 else 0

    if not hits:
        msg = (
            "No relevant signals found in your selected sources. "
            "Try polling your sources, ingesting via n8n, or adjusting keywords."
        )
        usage = estimate_tokens(query) + estimate_tokens(msg)
        return msg, [], model, usage, int((time.perf_counter() - started) * 1000), []

    for h in hits:
        raw = h.get("signal_id")
        if raw is not None:
            h["signal_id"] = _norm_signal_id(raw)

    ids = [h["signal_id"] for h in hits if h.get("signal_id")]
    chunks: list[str] = []
    for i, h in enumerate(hits):
        sid = h.get("signal_id")
        title = h.get("title") or ""
        body = h.get("body") or ""
        mk = h.get("matched_keywords") if isinstance(h.get("matched_keywords"), list) else []
        mk_line = ""
        if mk:
            tail = ", ".join(str(x) for x in mk[:10] if str(x).strip())
            if tail:
                mk_line = f"\n[ingest-matched connector tags: {tail}]"
        chunks.append(f"[{i + 1}] ({sid}) {title}\n{body}{mk_line}")

    context = "\n\n".join(chunks)
    n_src = len(hits)
    tag_discipline = ""
    if terms_scope:
        tag_discipline = (
            " The user has active topic tags on the selected feeds: every factual claim must be directly supported by the "
            "quoted sources. If the sources do not discuss the topic or time window asked about, say that explicitly and "
            "do not substitute unrelated general news or product updates."
        )
    grounding = (
        f" Grounding rules: There are exactly {n_src} numbered source block(s) above ([1] through [{n_src}]). "
        f"You must NEVER write a citation like [k] for any k greater than {n_src}; such indices are invalid and indicate hallucination. "
        "Do not invent a long numbered list of headlines; only discuss content that appears inside the blocks. "
        "Each [k] refers only to that block. You must NOT name, quote, paraphrase, or imply any other outlet, headline, "
        "URL, or story that does not appear inside those blocks. If only one source is listed, you must not fabricate "
        "additional publications (e.g. do not mention BBC, Guardian, or Sky unless that exact name appears in the "
        "text of a listed source). If the sources are insufficient, say so in one sentence. "
        "Do not fabricate a generic world-news roundup or a list of outlets; only summarise text that appears in the blocks. "
        "If a block is only generic app/marketing or feed-shell copy (download prompts, 'top stories', 'match your interests') "
        "with no substantive reporting on the user's topic, say the retrieved items are not on-topic—do not treat that as news. "
        "When several numbered blocks are shown, each index refers to a distinct article—do not repeat the same paragraph for multiple indices."
    )
    system = (
        "You are an intelligence research assistant. "
        "Answer using ONLY the sources provided. "
        "Cite with bracket indices [1], [2], … only where a claim comes from a block—usually at the end of the sentence or bullet. "
        "Do not add a second ordinal list (avoid '1.' / '2.' lines) alongside [n]; that duplicates numbering and confuses readers. "
        "Prefer '-' bullets or short paragraphs. Do not echo source UUIDs or paste block headers into the answer. "
        "If the sources don't contain the answer, say so clearly. "
        "Never invent facts or sources."
        + tag_discipline
        + grounding
    )
    tag_hint = ""
    if terms_scope:
        tag_hint = (
            "\n\n(In-scope topic tags on these feeds include: "
            + ", ".join(terms_scope[:16])
            + ". The answer must stay grounded in the sources above.)"
        )
    user = (
        f"Sources:\n{context}\n\nQuestion: {query}{tag_hint}\n\n"
        f"Reminder: You have exactly {n_src} source(s); valid citation indices are only integers 1 through {n_src}.\n\n"
        "Output shape: Several sentences or '-' bullets (not a single vague sentence). "
        "When multiple sources cover different stories, separate them clearly; each substantive claim ends with the right [n]. "
        "If the blocks are thin or off-topic, say that plainly instead of inventing a generic news roundup."
    )
    response = await provider.complete(system, user)
    response = _clamp_bracket_citations(response, n_src)
    usage = estimate_tokens(query) + estimate_tokens(response)
    return response, ids, model, usage, int((time.perf_counter() - started) * 1000), hits


def build_message(
    session_id: str,
    role: str,
    content: str,
    signal_ids: list[str] | None = None,
    connector_ids: list[str] | None = None,
    model: str | None = None,
    token_usage: int = 0,
    latency_ms: int = 0,
) -> ChatMessage:
    return ChatMessage(
        session_id=session_id,
        role=role,
        content=content,
        signal_ids_used=json.dumps(signal_ids or []),
        connector_ids_used=json.dumps(connector_ids or []),
        model_used=model,
        token_usage=token_usage,
        latency_ms=latency_ms,
    )
