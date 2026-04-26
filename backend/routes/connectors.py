from __future__ import annotations

import asyncio
import json
from datetime import date, datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from rq.job import Job
from sqlalchemy import func
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from crypto import encrypt_secret
from database import get_session
from models import Connector, ConnectorRun, Keyword, Signal, User
from security.admin_auth import assert_setup_authenticated, has_operator_or_legacy_admin_header
from security.setup_rbac import require_setup_models_tier
from security.user_auth import get_optional_user, user_auth_enabled
from services.admin_audit import audit_event
from services.connector_access import (
    admin_from_header,
    assert_user_may_create_connector,
    assert_user_under_rss_cap,
    connector_row_visible,
    user_may_mutate_connector,
)
from services.connector_diagnostics import test_connector_connection
from services.connector_templates import AV_TEMPLATES
from services.ingestion import poll_connector, preview_connector_fetch, preview_connector_fetch_with_terms
from services.market_analysis_run import run_trading_agents_job
from services.queue import ingest_queue

router = APIRouter(prefix="/api/connectors", tags=["connectors"])


def _operator_token(request: Request) -> str | None:
    t = (request.headers.get("x-operator-token") or "").strip()
    return t or None


def _connector_write_auth(request: Request, x_admin_token: str | None, admin: bool, user: User | None) -> None:
    """Enforce legacy operator/admin secret when acting as instance owner; allow premium/admin JWT without it."""
    if not user_auth_enabled():
        assert_setup_authenticated(request, x_admin_token, _operator_token(request))
        return
    if admin:
        if has_operator_or_legacy_admin_header(request, x_admin_token, _operator_token(request)):
            assert_setup_authenticated(request, x_admin_token, _operator_token(request))
        return
    if not user:
        raise HTTPException(status_code=401, detail="Sign in or use an admin token")


def _actor_label(admin: bool, user: User | None) -> str:
    if user and user.email:
        return user.email
    if admin:
        return "instance_owner"
    return "unknown_user"


class ConnectorIn(BaseModel):
    name: str
    connector_type: str
    endpoint: str
    auth_type: str = "none"
    auth_config: dict | None = None
    poll_interval_minutes: int = 60
    scraper_config: dict = {}
    output_mapping: dict = {}
    enabled: bool = True


class ConnectorPreviewDraftIn(BaseModel):
    """Probe fetch + optional keyword filter without persisting a connector."""

    name: str = "Draft"
    connector_type: str
    endpoint: str
    scraper_config: dict = {}
    output_mapping: dict = {}
    draft_keywords: list[str] = []
    limit: int = 40


class ReasonIn(BaseModel):
    reason: str


class ConnectorDeleteIn(BaseModel):
    reason: str | None = None


class AnalysisRequest(BaseModel):
    ticker: str
    date: str = Field(default_factory=lambda: date.today().isoformat())
    depth: str = "medium"
    analysts: list[str] = Field(default_factory=lambda: ["market", "social", "news", "fundamentals"])
    background: bool = False
    quick_model: str | None = None
    deep_model: str | None = None


async def _get_connector(session: AsyncSession, connector_id: str) -> Connector | None:
    return await session.get(Connector, connector_id)


@router.get("/templates")
async def list_connector_templates():
    """Pre-built REST connectors (Alpha Vantage, etc.) for Setup / Research."""
    return {"templates": AV_TEMPLATES}


@router.get("")
async def list_connectors(
    request: Request,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    stmt = select(Connector).order_by(Connector.created_at.desc())
    rows = list((await session.exec(stmt)).all())
    if user_auth_enabled():
        rows = [r for r in rows if connector_row_visible(r, admin, user)]
    if not rows:
        return []
    count_stmt = select(Signal.connector_id, func.count(Signal.id)).group_by(Signal.connector_id)
    count_rows = (await session.exec(count_stmt)).all()
    counts = {str(cid): int(n) for cid, n in count_rows}
    out: list[dict] = []
    for r in rows:
        d = r.model_dump()
        d["signal_count"] = counts.get(r.id, 0)
        out.append(d)
    return out


@router.get("/{connector_id}")
async def get_connector_detail(
    request: Request,
    connector_id: str,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    """Return one connector (same shape as list rows, including signal_count)."""
    connector = await _get_connector(session, connector_id)
    if not connector:
        raise HTTPException(status_code=404, detail="Connector not found")
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not connector_row_visible(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to view this connector")
    signal_count = int(
        (await session.exec(select(func.count(Signal.id)).where(Signal.connector_id == connector_id))).one()
    )
    out = connector.model_dump()
    out["signal_count"] = signal_count
    return out


@router.post("")
async def create_connector(
    request: Request,
    payload: ConnectorIn,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    owner_id: str | None = None
    if user_auth_enabled():
        if admin:
            _connector_write_auth(request, x_admin_token, admin, user)
        elif user:
            assert_user_may_create_connector(user, payload.connector_type)
            await assert_user_under_rss_cap(session, user)
            owner_id = user.id
        else:
            raise HTTPException(status_code=401, detail="Sign in or use an admin token to add sources")
    else:
        assert_setup_authenticated(request, x_admin_token, _operator_token(request))

    connector = Connector(
        name=payload.name,
        connector_type=payload.connector_type,
        endpoint=payload.endpoint,
        auth_type=payload.auth_type,
        auth_config_encrypted=encrypt_secret(json.dumps(payload.auth_config)) if payload.auth_config else None,
        poll_interval_minutes=payload.poll_interval_minutes,
        scraper_config=json.dumps(payload.scraper_config),
        output_mapping=json.dumps(payload.output_mapping),
        enabled=payload.enabled,
        owner_user_id=owner_id,
    )
    session.add(connector)
    audit_event(
        session,
        entity_type="connector",
        entity_id=connector.id,
        action="create",
        message=f"Created connector {connector.name}",
        metadata={
            "connector_type": connector.connector_type,
            "endpoint": connector.endpoint,
            "owner_user_id": owner_id,
            "actor": _actor_label(admin, user),
            "created_by_premium_user": bool(user and not admin),
        },
    )
    await session.commit()
    await session.refresh(connector)
    initial_poll: dict | None = None
    if (
        connector.enabled
        and connector.connector_type != "upload"
        and connector.endpoint
        and connector.endpoint != "upload://manual"
    ):
        initial_poll = await poll_connector(session, connector)
        await session.refresh(connector)
    out = connector.model_dump()
    out["initial_poll"] = initial_poll
    return out


@router.post("/preview-draft")
async def preview_connector_draft(
    request: Request,
    payload: ConnectorPreviewDraftIn,
    _: None = Depends(require_setup_models_tier),
):
    """Live fetch using draft settings (operator, legacy admin, app admin, or premium)."""
    if payload.connector_type == "upload":
        return {
            "ok": False,
            "error": "Upload sources cannot be probed until file ingestion is available.",
            "keyword_terms": payload.draft_keywords,
            "fetched_total": 0,
            "matched_count": 0,
            "no_match_count": 0,
            "items": [],
        }
    if payload.connector_type == "market_analysis":
        return {
            "ok": False,
            "error": "Market analysis connectors have no HTTP preview — configure tickers in the endpoint field and use Analyse in Research.",
            "keyword_terms": payload.draft_keywords,
            "fetched_total": 0,
            "matched_count": 0,
            "no_match_count": 0,
            "items": [],
        }
    cap = max(1, min(payload.limit, 100))
    terms = [t.strip() for t in payload.draft_keywords if t and str(t).strip()]
    draft = Connector(
        name=payload.name or "Draft",
        connector_type=payload.connector_type,
        endpoint=payload.endpoint,
        scraper_config=json.dumps(payload.scraper_config or {}),
        output_mapping=json.dumps(payload.output_mapping or {}),
        enabled=True,
    )
    return await preview_connector_fetch_with_terms(draft, terms, item_limit=cap)


@router.patch("/{connector_id}")
async def update_connector(
    request: Request,
    connector_id: str,
    payload: ConnectorIn,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to edit this connector")
    _connector_write_auth(request, x_admin_token, admin, user)

    connector.name = payload.name
    connector.connector_type = payload.connector_type
    connector.endpoint = payload.endpoint
    connector.auth_type = payload.auth_type
    connector.auth_config_encrypted = encrypt_secret(json.dumps(payload.auth_config)) if payload.auth_config else None
    connector.poll_interval_minutes = payload.poll_interval_minutes
    connector.scraper_config = json.dumps(payload.scraper_config)
    connector.output_mapping = json.dumps(payload.output_mapping)
    connector.enabled = payload.enabled
    session.add(connector)
    audit_event(
        session,
        entity_type="connector",
        entity_id=connector.id,
        action="update",
        message=f"Updated connector {connector.name}",
        metadata={"connector_type": connector.connector_type, "enabled": connector.enabled},
    )
    await session.commit()
    await session.refresh(connector)
    return connector


@router.delete("/{connector_id}")
async def delete_connector(
    request: Request,
    connector_id: str,
    payload: ConnectorDeleteIn | None = None,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to delete this connector")
    _connector_write_auth(request, x_admin_token, admin, user)

    del_reason = (payload.reason if payload and payload.reason else None) or "confirmed_delete"
    audit_event(
        session,
        entity_type="connector",
        entity_id=connector.id,
        action="delete",
        message=f"Deleted connector {connector.name}",
        metadata={"connector_type": connector.connector_type, "reason": del_reason},
    )
    await session.delete(connector)
    await session.commit()
    return {"ok": True}


class KeywordIn(BaseModel):
    term: str


@router.post("/{connector_id}/keywords")
async def add_keyword(
    request: Request,
    connector_id: str,
    payload: KeywordIn,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to modify keywords on this connector")
    _connector_write_auth(request, x_admin_token, admin, user)

    kw = Keyword(connector_id=connector_id, term=payload.term)
    session.add(kw)
    await session.commit()
    await session.refresh(kw)
    return kw


@router.get("/{connector_id}/keywords")
async def list_keywords(
    request: Request,
    connector_id: str,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not connector_row_visible(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to view this connector")
    return (await session.exec(select(Keyword).where(Keyword.connector_id == connector_id))).all()


@router.delete("/{connector_id}/keywords/{kw_id}")
async def delete_keyword(
    request: Request,
    connector_id: str,
    kw_id: str,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to modify keywords on this connector")
    _connector_write_auth(request, x_admin_token, admin, user)

    kw = await session.get(Keyword, kw_id)
    if not kw or kw.connector_id != connector_id:
        return {"error": "Keyword not found"}
    await session.delete(kw)
    await session.commit()
    return {"ok": True}


@router.post("/{connector_id}/poll")
async def poll(
    request: Request,
    connector_id: str,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to poll this connector")
    _connector_write_auth(request, x_admin_token, admin, user)

    connector_name = connector.name
    connector_pk = connector.id
    q = ingest_queue()
    if q is not None:
        job = q.enqueue("workers.ingest.run_poll", connector_id)
        connector.last_polled_at = datetime.utcnow()
        connector.last_poll_status = "queued"
        connector.last_poll_message = "Poll queued — background worker / n8n"
        session.add(connector)
        audit_event(
            session,
            "connector",
            "poll_queued",
            f"Queued poll for connector {connector_name}",
            entity_id=connector_pk,
            metadata={"job_id": job.id, "connector_id": connector_pk},
        )
        await session.commit()
        return JSONResponse(
            {"job_id": job.id, "status": "queued", "connector_id": connector_pk},
            status_code=202,
        )

    result = await poll_connector(session, connector)
    run = ConnectorRun(
        connector_id=connector_pk,
        run_type="manual_poll",
        status="error" if result.get("errors") else "ok",
        ingested=int(result.get("ingested", 0)),
        skipped_duplicate=int(result.get("skipped_duplicate", 0)),
        skipped_no_match=int(result.get("skipped_no_match", 0)),
        error_count=len(result.get("errors", [])),
        message=(
            result.get("errors", [""])[0]
            if result.get("errors")
            else f"{result.get('fetched_total', 0)} fetched, {result.get('ingested', 0)} keyword matches"
        ),
    )
    session.add(run)
    audit_event(
        session,
        entity_type="connector",
        entity_id=connector_pk,
        action="poll",
        message=f"Polled connector {connector_name}",
        metadata=result,
    )
    await session.commit()
    return result


@router.post("/{connector_id}/analyse", status_code=202)
async def run_market_analysis(
    request: Request,
    connector_id: str,
    body: AnalysisRequest,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        raise HTTPException(status_code=404, detail="Connector not found")
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to run analysis on this connector")
    _connector_write_auth(request, x_admin_token, admin, user)

    if connector.connector_type != "market_analysis":
        raise HTTPException(
            status_code=400,
            detail="This endpoint requires a market_analysis connector",
        )

    q = ingest_queue()
    if q is not None:
        job = q.enqueue(
            "workers.market.run_trading_agents",
            connector.id,
            body.ticker.strip().upper(),
            body.date.strip(),
            body.depth,
            body.analysts,
            (body.quick_model or "").strip() or None,
            (body.deep_model or "").strip() or None,
            job_timeout=600,
        )
        connector.last_polled_at = datetime.utcnow()
        connector.last_poll_status = "queued"
        connector.last_poll_message = f"Market analysis queued for {body.ticker.strip().upper()}"
        session.add(connector)
        audit_event(
            session,
            "connector",
            "analyse_queued",
            f"Queued market analysis for {connector.name}",
            entity_id=connector.id,
            metadata={"job_id": job.id, "ticker": body.ticker, "date": body.date},
        )
        await session.commit()
        return JSONResponse(
            {"job_id": job.id, "status": "queued", "ticker": body.ticker.strip().upper()},
            status_code=202,
        )

    try:
        out = await asyncio.to_thread(
            run_trading_agents_job,
            connector.id,
            body.ticker.strip().upper(),
            body.date.strip(),
            body.depth,
            body.analysts,
            (body.quick_model or "").strip() or None,
            (body.deep_model or "").strip() or None,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    audit_event(
        session,
        "connector",
        "analyse_sync",
        f"Completed market analysis for {connector.name}",
        entity_id=connector.id,
        metadata=out,
    )
    await session.commit()
    return {
        "job_id": None,
        "status": "completed",
        "ticker": body.ticker.strip().upper(),
        **out,
    }


@router.get("/{connector_id}/analyse/status")
async def market_analysis_job_status(
    request: Request,
    connector_id: str,
    job_id: str = Query(..., min_length=1),
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    """Poll RQ job for POST /api/connectors/{id}/analyse (202)."""
    connector = await _get_connector(session, connector_id)
    if not connector:
        raise HTTPException(status_code=404, detail="Connector not found")
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed")
    _connector_write_auth(request, x_admin_token, admin, user)
    if connector.connector_type != "market_analysis":
        raise HTTPException(status_code=400, detail="This endpoint requires a market_analysis connector")

    q = ingest_queue()
    if q is None:
        raise HTTPException(status_code=503, detail="Queue not available")

    def _fetch() -> Job:
        return Job.fetch(job_id, connection=q.connection)

    try:
        job = await asyncio.to_thread(_fetch)
    except Exception:
        raise HTTPException(status_code=404, detail="Unknown job_id") from None

    if job.args and len(job.args) > 0 and str(job.args[0]) != str(connector.id):
        raise HTTPException(status_code=400, detail="job_id does not belong to this connector")

    if job.is_finished:
        sig_id: str | None = None
        try:
            rv = job.return_value()
            if isinstance(rv, dict) and rv.get("signal_id"):
                sig_id = str(rv["signal_id"])
        except Exception:
            pass
        if not sig_id:
            stmt = (
                select(Signal)
                .where(Signal.connector_id == connector.id)
                .where(Signal.classification_framework == "market_analysis")
                .order_by(Signal.fetched_at.desc())
            )
            row = (await session.exec(stmt)).first()
            sig_id = row.id if row else None
        return {"status": "complete", "signal_id": sig_id}
    if job.is_failed:
        err = job.exc_info
        if isinstance(err, (list, tuple)) and err:
            err = err[-1]
        return {"status": "failed", "error": str(err or "job failed")}
    return {"status": "running"}


@router.post("/{connector_id}/test")
async def test_connector(
    request: Request,
    connector_id: str,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"ok": False, "error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not user_may_mutate_connector(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to test this connector")
    _connector_write_auth(request, x_admin_token, admin, user)

    result = await test_connector_connection(connector)
    run = ConnectorRun(
        connector_id=connector.id,
        run_type="test",
        status=result.get("status", "error"),
        ingested=0,
        skipped_duplicate=0,
        skipped_no_match=0,
        error_count=0 if result.get("ok") else 1,
        message=result.get("message", ""),
    )
    session.add(run)
    audit_event(
        session,
        entity_type="connector",
        entity_id=connector.id,
        action="test",
        message=f"Tested connector {connector.name}",
        metadata={"ok": result.get("ok"), "status": result.get("status")},
    )
    await session.commit()
    return result


@router.get("/{connector_id}/runs")
async def list_runs(
    request: Request,
    connector_id: str,
    limit: int = 20,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not connector_row_visible(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to view this connector")
    stmt = (
        select(ConnectorRun)
        .where(ConnectorRun.connector_id == connector_id)
        .order_by(ConnectorRun.finished_at.desc())
        .limit(max(1, min(limit, 200)))
    )
    rows = (await session.exec(stmt)).all()
    return [r.model_dump() for r in rows]


@router.get("/{connector_id}/status")
async def status(
    request: Request,
    connector_id: str,
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not connector_row_visible(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to view this connector")
    return {
        "last_polled_at": connector.last_polled_at,
        "last_poll_status": connector.last_poll_status,
        "last_poll_message": connector.last_poll_message,
    }


@router.get("/{connector_id}/preview")
async def fetch_preview(
    request: Request,
    connector_id: str,
    limit: int = 50,
    include_all: bool = False,
    raw_fetch: bool = False,
    match_terms: list[str] = Query(default=[]),
    session: AsyncSession = Depends(get_session),
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    user: User | None = Depends(get_optional_user),
):
    """Live fetch + optional keyword filter for UI (nothing persisted).

    Default: match against **connector ingest keywords** in the DB.

    - ``raw_fetch=1``: ignore DB keywords; show all rows (Feed Sources raw preview).
    - ``match_terms=...`` (repeatable): match against these strings only (Topic Rules session filters).
    """
    connector = await _get_connector(session, connector_id)
    if not connector:
        return {"error": "Connector not found"}
    admin = admin_from_header(x_admin_token, _operator_token(request), user)
    if user_auth_enabled() and not connector_row_visible(connector, admin, user):
        raise HTTPException(status_code=403, detail="Not allowed to view this connector")
    cap = max(1, min(limit, 100))
    if raw_fetch:
        payload = await preview_connector_fetch_with_terms(
            connector, [], item_limit=cap, include_unmatched=include_all
        )
    elif match_terms:
        cleaned = [t.strip() for t in match_terms if t and str(t).strip()]
        payload = await preview_connector_fetch_with_terms(
            connector, cleaned, item_limit=cap, include_unmatched=include_all
        )
    else:
        payload = await preview_connector_fetch(session, connector, item_limit=cap, include_unmatched=include_all)
    return JSONResponse(
        payload,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )
