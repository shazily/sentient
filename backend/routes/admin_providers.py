from __future__ import annotations

from datetime import datetime
import json
import time
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from crypto import decrypt_secret, encrypt_secret, preview_secret
from database import get_session
from models import AuditEvent, LLMProviderConfig
from security.setup_rbac import require_setup_models_tier
from services.admin_audit import audit_event
from services.llm.anthropic_provider import AnthropicProvider
from services.llm.gemini_provider import GeminiProvider
from services.llm.ollama_provider import OllamaProvider
from services.llm.openai_provider import OpenAIProvider

router = APIRouter(prefix="/api/admin/providers", tags=["providers"])


class ProviderIn(BaseModel):
    name: str
    provider_type: str
    base_url: str | None = None
    api_key: str | None = None
    active_model: str | None = None


class ReasonIn(BaseModel):
    reason: str | None = None


LOCAL_OLLAMA_DEFAULT = "http://host.docker.internal:11434"
CLOUD_OLLAMA_DEFAULT = "https://ollama.com"


def _resolved_base_url(provider_type: str, base_url: str | None) -> str | None:
    if provider_type in ("ollama", "local_ollama"):
        return base_url or LOCAL_OLLAMA_DEFAULT
    if provider_type == "cloud_ollama":
        return base_url or CLOUD_OLLAMA_DEFAULT
    return base_url


def _provider_instance(cfg: LLMProviderConfig):
    if cfg.provider_type in ("openai", "openai_compatible"):
        return OpenAIProvider(
            api_key=decrypt_secret(cfg.api_key_encrypted or ""),
            model=cfg.active_model or "gpt-4o-mini",
            base_url=cfg.base_url if cfg.provider_type == "openai_compatible" else None,
        )
    if cfg.provider_type == "anthropic":
        return AnthropicProvider(
            api_key=decrypt_secret(cfg.api_key_encrypted or ""), model=cfg.active_model or "claude-3-5-sonnet-latest"
        )
    if cfg.provider_type == "gemini":
        return GeminiProvider(
            api_key=decrypt_secret(cfg.api_key_encrypted or ""), model=cfg.active_model or "gemini-1.5-flash"
        )
    if cfg.provider_type in ("ollama", "local_ollama"):
        return OllamaProvider(_resolved_base_url(cfg.provider_type, cfg.base_url) or LOCAL_OLLAMA_DEFAULT, cfg.active_model or "llama3.1")
    if cfg.provider_type == "cloud_ollama":
        return OllamaProvider(
            _resolved_base_url(cfg.provider_type, cfg.base_url) or CLOUD_OLLAMA_DEFAULT,
            cfg.active_model or "llama3.1",
            decrypt_secret(cfg.api_key_encrypted or "") if cfg.api_key_encrypted else None,
        )
    return None


def serialize_provider(p: LLMProviderConfig) -> dict:
    preview = None
    if p.api_key_encrypted:
        try:
            preview = preview_secret(decrypt_secret(p.api_key_encrypted))
        except Exception:
            preview = "****"
    return {
        "id": p.id,
        "name": p.name,
        "provider_type": p.provider_type,
        "base_url": p.base_url,
        "active_model": p.active_model,
        "is_active": p.is_active,
        "created_at": p.created_at,
        "updated_at": p.updated_at,
        "last_model_sync_at": p.last_model_sync_at,
        "api_key_preview": preview,
    }


@router.get("")
async def list_providers(session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    rows = (await session.exec(select(LLMProviderConfig))).all()
    return [serialize_provider(r) for r in rows]


@router.post("")
async def create_provider(payload: ProviderIn, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    if payload.provider_type == "cloud_ollama" and not payload.api_key:
        return {"error": "API key is required for cloud_ollama"}
    cfg = LLMProviderConfig(
        name=payload.name,
        provider_type=payload.provider_type,
        base_url=_resolved_base_url(payload.provider_type, payload.base_url),
        api_key_encrypted=encrypt_secret(payload.api_key) if payload.api_key else None,
        active_model=payload.active_model,
    )
    session.add(cfg)
    audit_event(
        session,
        entity_type="provider",
        entity_id=cfg.id,
        action="create",
        message=f"Created provider {cfg.name}",
        metadata={"provider_type": cfg.provider_type},
    )
    await session.commit()
    await session.refresh(cfg)
    return serialize_provider(cfg)


@router.patch("/{provider_id}")
async def update_provider(provider_id: str, payload: ProviderIn, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    cfg = await session.get(LLMProviderConfig, provider_id)
    if not cfg:
        return {"error": "Provider not found"}
    cfg.name = payload.name or cfg.name
    cfg.provider_type = payload.provider_type or cfg.provider_type
    cfg.base_url = _resolved_base_url(cfg.provider_type, payload.base_url)
    cfg.active_model = payload.active_model or cfg.active_model
    if cfg.provider_type == "cloud_ollama" and not (payload.api_key or cfg.api_key_encrypted):
        return {"error": "API key is required for cloud_ollama"}
    if payload.api_key:
        cfg.api_key_encrypted = encrypt_secret(payload.api_key)
    cfg.updated_at = datetime.utcnow()
    session.add(cfg)
    audit_event(
        session,
        entity_type="provider",
        entity_id=cfg.id,
        action="update",
        message=f"Updated provider {cfg.name}",
        metadata={"provider_type": cfg.provider_type, "active_model": cfg.active_model},
    )
    await session.commit()
    await session.refresh(cfg)
    return serialize_provider(cfg)


@router.delete("/{provider_id}")
async def delete_provider(
    provider_id: str,
    payload: ReasonIn | None = None,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_setup_models_tier),
):
    cfg = await session.get(LLMProviderConfig, provider_id)
    if not cfg:
        return {"error": "Provider not found"}
    audit_event(
        session,
        entity_type="provider",
        entity_id=cfg.id,
        action="delete",
        message=f"Deleted provider {cfg.name}",
        metadata={"provider_type": cfg.provider_type, "reason": (payload.reason if payload else "confirmed_delete")},
    )
    await session.delete(cfg)
    await session.commit()
    return {"ok": True}


@router.post("/{provider_id}/activate")
async def activate_provider(provider_id: str, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    rows = (await session.exec(select(LLMProviderConfig))).all()
    for row in rows:
        row.is_active = row.id == provider_id
        session.add(row)
    active = next((r for r in rows if r.id == provider_id), None)
    if active:
        audit_event(
            session,
            entity_type="provider",
            entity_id=active.id,
            action="activate",
            message=f"Activated provider {active.name}",
            metadata={"provider_type": active.provider_type, "active_model": active.active_model},
        )
    await session.commit()
    return {"ok": True}


@router.get("/{provider_id}/models")
async def provider_models(
    provider_id: str, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)
):
    cfg = await session.get(LLMProviderConfig, provider_id)
    if not cfg:
        return {"models": [], "error": "Provider not found"}
    try:
        provider = _provider_instance(cfg)
        if not provider:
            return {"models": [], "error": f"Unsupported provider type {cfg.provider_type}"}
        models = await provider.list_models()
        cfg.last_model_sync_at = datetime.utcnow()
        session.add(cfg)
        await session.commit()
        return {"models": models}
    except Exception as exc:
        return {"models": [], "error": f"Could not reach provider: {exc}"}


@router.post("/{provider_id}/test")
async def test_provider(provider_id: str, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    cfg = await session.get(LLMProviderConfig, provider_id)
    if not cfg:
        return {"ok": False, "error": "Provider not found"}
    started = time.perf_counter()
    result = await provider_models(provider_id, session)
    latency_ms = int((time.perf_counter() - started) * 1000)
    if result.get("error"):
        audit_event(
            session,
            entity_type="provider",
            entity_id=cfg.id,
            action="diagnostic",
            message=f"Provider test failed for {cfg.name}",
            metadata={"ok": False, "latency_ms": latency_ms, "models_count": 0, "error": result["error"]},
        )
        await session.commit()
        return {"ok": False, "latency_ms": latency_ms, "error": result["error"], "models_count": 0}
    audit_event(
        session,
        entity_type="provider",
        entity_id=cfg.id,
        action="diagnostic",
        message=f"Provider test passed for {cfg.name}",
        metadata={"ok": True, "latency_ms": latency_ms, "models_count": len(result.get("models", []))},
    )
    await session.commit()
    return {"ok": True, "latency_ms": latency_ms, "models_count": len(result.get("models", []))}


@router.get("/{provider_id}/diagnostics")
async def provider_diagnostics(provider_id: str, limit: int = 20, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    cfg = await session.get(LLMProviderConfig, provider_id)
    if not cfg:
        return {"rows": [], "error": "Provider not found"}
    stmt = (
        select(AuditEvent)
        .where(
            AuditEvent.entity_type == "provider",
            AuditEvent.entity_id == provider_id,
            AuditEvent.action == "diagnostic",
        )
        .order_by(AuditEvent.created_at.desc())
        .limit(max(1, min(limit, 200)))
    )
    rows = (await session.exec(stmt)).all()
    out = []
    for row in rows:
        parsed = {}
        try:
            parsed = json.loads(row.metadata_json or "{}")
        except Exception:
            parsed = {}
        out.append(
            {
                "id": row.id,
                "created_at": row.created_at,
                "message": row.message,
                "ok": bool(parsed.get("ok", False)),
                "latency_ms": int(parsed.get("latency_ms", 0)),
                "models_count": int(parsed.get("models_count", 0)),
                "error": parsed.get("error"),
            }
        )
    return {"rows": out}
