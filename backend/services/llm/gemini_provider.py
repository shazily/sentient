from __future__ import annotations

from typing import Any
import httpx

from services.llm.base import LLMProvider


class GeminiProvider(LLMProvider):
    def __init__(self, api_key: str, model: str):
        self.api_key = api_key
        self.model = model

    async def complete(self, system: str, user: str) -> str:
        async with httpx.AsyncClient(timeout=45) as client:
            resp = await client.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent?key={self.api_key}",
                json={
                    "system_instruction": {"parts": [{"text": system}]},
                    "contents": [{"parts": [{"text": user}]}],
                },
            )
            resp.raise_for_status()
            payload: dict[str, Any] = resp.json()
            return payload["candidates"][0]["content"]["parts"][0]["text"]

    async def list_models(self) -> list[str]:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(
                f"https://generativelanguage.googleapis.com/v1/models?key={self.api_key}"
            )
            resp.raise_for_status()
            models = [m.get("name", "").split("/")[-1] for m in resp.json().get("models", [])]
            return sorted([m for m in models if "gemini" in m.lower()])
