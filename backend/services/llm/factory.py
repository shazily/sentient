from __future__ import annotations

"""
Active LLM wiring. Routing is by **provider_type** (DB), not by model name string.

- ollama / local_ollama / cloud_ollama: Ollama HTTP API (local or ollama.com). `active_model`
  is any tag that server returns (e.g. Llama, Qwen, or vendor bundles such as Google Gemini
  on Ollama Cloud). Still `OllamaProvider` + ChatOllama, not the Google Generative Language API.
- gemini: Google AI (GeminiProvider + API key) — this is the only path that uses google-genai.
"""
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from crypto import decrypt_secret
from models import LLMProviderConfig
from services.llm.anthropic_provider import AnthropicProvider
from services.llm.base import LLMProvider
from services.llm.gemini_provider import GeminiProvider
from services.llm.ollama_provider import OllamaProvider
from services.llm.openai_provider import OpenAIProvider


async def load_active_provider(session: AsyncSession) -> tuple[LLMProvider | None, str | None]:
    result = await session.exec(select(LLMProviderConfig).where(LLMProviderConfig.is_active == True))
    cfg = result.first()
    if not cfg or not cfg.active_model:
        return None, None

    ptype = cfg.provider_type
    if ptype in ("openai", "openai_compatible"):
        if not cfg.api_key_encrypted:
            return None, None
        return (
            OpenAIProvider(
                api_key=decrypt_secret(cfg.api_key_encrypted),
                model=cfg.active_model,
                base_url=cfg.base_url if ptype == "openai_compatible" else None,
            ),
            cfg.active_model,
        )
    if ptype == "anthropic" and cfg.api_key_encrypted:
        return AnthropicProvider(decrypt_secret(cfg.api_key_encrypted), cfg.active_model), cfg.active_model
    if ptype == "gemini" and cfg.api_key_encrypted:
        return GeminiProvider(decrypt_secret(cfg.api_key_encrypted), cfg.active_model), cfg.active_model
    if ptype in ("ollama", "local_ollama") and cfg.base_url:
        return OllamaProvider(cfg.base_url, cfg.active_model), cfg.active_model
    if ptype == "cloud_ollama" and cfg.base_url and cfg.api_key_encrypted:
        return OllamaProvider(cfg.base_url, cfg.active_model, decrypt_secret(cfg.api_key_encrypted)), cfg.active_model
    return None, None
