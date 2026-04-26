from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import exists
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import ChatMessage, ChatSession, Connector, Signal, User
from security.user_auth import get_optional_user, user_auth_enabled, user_has_active_premium
from services.chat_service import build_message, respond_with_signals, _norm_signal_id, _parse_matched_keywords_json
from services.llm.factory import load_active_provider

router = APIRouter(prefix="/api/chat", tags=["chat"])


class SessionIn(BaseModel):
    title: str = "New session"


def _anon_scope_from_request(request: Request) -> str:
    return (request.headers.get("x-sentient-anon-scope") or "").strip()[:80]


def _assert_session_access(chat: ChatSession, user: User | None, request: Request) -> None:
    if not user_auth_enabled():
        return
    if user:
        if chat.owner_user_id != user.id:
            raise HTTPException(status_code=404, detail="Session not found")
        return
    an = _anon_scope_from_request(request)
    if len(an) < 8:
        raise HTTPException(status_code=404, detail="Session not found")
    if chat.owner_user_id is not None or (chat.anon_scope or "") != an:
        raise HTTPException(status_code=404, detail="Session not found")


@router.post("/sessions")
async def create_session(
    payload: SessionIn,
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User | None = Depends(get_optional_user),
):
    row = ChatSession(title=payload.title)
    if user_auth_enabled():
        if user:
            row.owner_user_id = user.id
        else:
            an = _anon_scope_from_request(request)
            if len(an) < 8:
                raise HTTPException(
                    status_code=400,
                    detail="Missing or invalid X-Sentient-Anon-Scope header for anonymous research (refresh the page).",
                )
            row.anon_scope = an
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


@router.get("/sessions")
async def list_sessions(
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User | None = Depends(get_optional_user),
):
    # Only list threads where the user actually sent a message — not empty shells
    # created on each Research page load for the live composer session.
    has_user_turn = exists(
        select(ChatMessage.id).where(
            ChatMessage.session_id == ChatSession.id,
            col(ChatMessage.role) == "user",
        )
    )
    stmt = select(ChatSession).where(has_user_turn).order_by(col(ChatSession.updated_at).desc())
    if user_auth_enabled():
        if user:
            stmt = stmt.where(col(ChatSession.owner_user_id) == user.id)
        else:
            an = _anon_scope_from_request(request)
            if len(an) < 8:
                return []
            stmt = stmt.where(col(ChatSession.owner_user_id).is_(None), col(ChatSession.anon_scope) == an)
    rows = (await session.exec(stmt)).all()
    return rows


@router.get("/sessions/{session_id}")
async def get_session_by_id(
    session_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User | None = Depends(get_optional_user),
):
    chat = await session.get(ChatSession, session_id)
    if not chat:
        return {"error": "Session not found"}
    try:
        _assert_session_access(chat, user, request)
    except HTTPException:
        return {"error": "Session not found"}
    messages = (await session.exec(select(ChatMessage).where(ChatMessage.session_id == session_id))).all()
    return {"session": chat, "messages": messages}


@router.delete("/sessions/{session_id}")
async def delete_session(
    session_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User | None = Depends(get_optional_user),
):
    row = await session.get(ChatSession, session_id)
    if not row:
        return {"error": "Session not found"}
    _assert_session_access(row, user, request)
    await session.delete(row)
    await session.commit()
    return {"ok": True}


class PinnedArticleIn(BaseModel):
    """Live-preview rows the user marked; merged into retrieval when matching Signals exist."""

    connector_id: str
    url: str | None = None
    title: str = ""


class ChatIn(BaseModel):
    content: str
    connector_ids: list[str] = []
    pinned_articles: list[PinnedArticleIn] = []
    # When set (including []), retrieval scope filtering uses this list instead of connector ingest keywords.
    research_topic_terms: list[str] | None = None
    # Optional composer modes (UI may send; retrieval path unchanged until wired).
    use_signals: bool = True
    fetch_live: bool = False
    report_format: bool = True


@router.post("/sessions/{session_id}/messages")
async def send_message(
    session_id: str,
    payload: ChatIn,
    request: Request,
    session: AsyncSession = Depends(get_session),
    user: User | None = Depends(get_optional_user),
):
    row = await session.get(ChatSession, session_id)
    if not row:
        return {"error": "Session not found"}
    _assert_session_access(row, user, request)
    provider, model = await load_active_provider(session)
    if user and user_has_active_premium(user) and provider and model and (user.preferred_chat_model or "").strip():
        pref = (user.preferred_chat_model or "").strip()
        provider.model = pref
        model = pref
    pins = [p.model_dump() for p in payload.pinned_articles]
    response, signal_ids, model_used, token_usage, latency_ms, context_hits = await respond_with_signals(
        session=session,
        provider=provider,
        model=model,
        query=payload.content,
        connector_ids=payload.connector_ids,
        pinned_articles=pins or None,
        research_topic_terms=payload.research_topic_terms,
    )

    hit_by_sid: dict[str, dict] = {}
    for h in context_hits or []:
        sid_k = _norm_signal_id(h.get("signal_id"))
        if sid_k:
            hit_by_sid[sid_k.lower()] = h

    retrieval: list[dict] = []
    if signal_ids:
        norm_ids = [_norm_signal_id(s) for s in signal_ids if _norm_signal_id(s)]
        sigs: list[Signal] = []
        if norm_ids:
            sigs = list((await session.exec(select(Signal).where(col(Signal.id).in_(norm_ids)))).all())
        sig_map = {_norm_signal_id(s.id).lower(): s for s in sigs}
        cids: set[str] = set()
        for s in sigs:
            cids.add(s.connector_id)
        for h in context_hits or []:
            cid = _norm_signal_id(h.get("connector_id"))
            if cid:
                cids.add(cid)
        names: dict[str, str] = {}
        if cids:
            crows = (await session.exec(select(Connector).where(col(Connector.id).in_(list(cids))))).all()
            names = {c.id: c.name for c in crows}
        for sid in signal_ids:
            sid_s = _norm_signal_id(sid)
            if not sid_s:
                continue
            s = sig_map.get(sid_s.lower())
            hb = hit_by_sid.get(sid_s.lower(), {})
            cid = s.connector_id if s else _norm_signal_id(hb.get("connector_id"))
            title = (s.title if s else hb.get("title")) or ""
            url = (s.url if s else None) or hb.get("url")
            mk = hb.get("matched_keywords")
            if not isinstance(mk, list) and s:
                mk = _parse_matched_keywords_json(s.matched_keywords)
            if not isinstance(mk, list):
                mk = []
            retrieval.append(
                {
                    "signal_id": sid_s,
                    "connector_id": cid,
                    "connector_name": names.get(cid, ""),
                    "title": title,
                    "url": url,
                    "query_overlap": int(hb.get("query_overlap") or 0),
                    "vector_score": hb.get("score"),
                    "ingest_tag_overlap": int(hb.get("ingest_tag_overlap") or 0),
                    "matched_keywords": mk,
                }
            )

    user_msg = build_message(
        session_id=session_id,
        role="user",
        content=payload.content,
        connector_ids=payload.connector_ids,
        model=model_used,
        token_usage=0,
        latency_ms=0,
    )
    assistant_msg = build_message(
        session_id=session_id,
        role="assistant",
        content=response,
        signal_ids=signal_ids,
        connector_ids=payload.connector_ids,
        model=model_used,
        token_usage=token_usage,
        latency_ms=latency_ms,
    )
    session.add(user_msg)
    session.add(assistant_msg)
    row.updated_at = datetime.utcnow()
    session.add(row)
    await session.commit()

    return {
        "content": response,
        "signal_ids_used": signal_ids,
        "model_used": model_used,
        "retrieval": retrieval,
        "retrieval_top_k": 8,
    }
