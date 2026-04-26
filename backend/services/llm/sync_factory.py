"""Sync LLM provider lookup for RQ workers (no asyncio event loop)."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from sqlmodel import Session, select

from crypto import decrypt_secret
from models import LLMProviderConfig
from workers.db_sync import sync_engine


def load_active_provider_sync() -> Any | None:
    """
    Returns a SimpleNamespace with: provider_type, active_model, api_key (decrypted or None),
    base_url — or None if not configured.
    """
    with Session(sync_engine()) as session:
        cfg = session.exec(select(LLMProviderConfig).where(LLMProviderConfig.is_active == True)).first()
        if not cfg or not cfg.active_model:
            return None
        api_key: str | None = None
        if cfg.api_key_encrypted:
            try:
                api_key = decrypt_secret(cfg.api_key_encrypted)
            except Exception:
                api_key = None
        return SimpleNamespace(
            provider_type=cfg.provider_type,
            active_model=cfg.active_model,
            api_key=api_key,
            base_url=cfg.base_url,
        )
