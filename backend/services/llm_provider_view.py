"""LLM provider config → safe API payloads (no raw secrets). Shared by routes and tests."""

from __future__ import annotations

import os

from crypto import decrypt_secret, preview_secret, encrypt_secret
from models import LLMProviderConfig

LOCAL_OLLAMA_DEFAULT = "http://host.docker.internal:11434"
CLOUD_OLLAMA_DEFAULT = "https://ollama.com"


def resolved_base_url(provider_type: str, base_url: str | None) -> str | None:
    """Explicit UI base_url wins, then OLLAMA_URL (Docker), then host default for native Ollama."""
    pt = (provider_type or "").strip()
    raw = (base_url or "").strip()
    if pt in ("ollama", "local_ollama"):
        if raw:
            return raw.rstrip("/")
        env = (os.getenv("OLLAMA_URL") or "").strip().rstrip("/")
        if env:
            return env
        return LOCAL_OLLAMA_DEFAULT
    if pt == "cloud_ollama":
        return CLOUD_OLLAMA_DEFAULT
    return base_url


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


def encrypt_api_key_if_present(raw: str | None) -> str | None:
    s = (raw or "").strip()
    return encrypt_secret(s) if s else None
