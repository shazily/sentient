from __future__ import annotations

"""Ollama-compatible servers: local, Docker, or Ollama Cloud. Model id is server-defined; do not infer transport from the string (e.g. a Gemini name here is still Ollama, not `provider_type=gemini`)."""

import os
from typing import Any
import httpx

from services.llm.base import LLMProvider


def _ollama_num_predict() -> int:
    raw = os.getenv("OLLAMA_NUM_PREDICT", "2048").strip()
    try:
        n = int(raw)
    except ValueError:
        return 2048
    return max(256, min(8192, n))


def _ollama_temperature() -> float:
    raw = os.getenv("OLLAMA_TEMPERATURE", "0.25").strip()
    try:
        t = float(raw)
    except ValueError:
        return 0.25
    return max(0.0, min(1.5, t))


class OllamaProvider(LLMProvider):
    def __init__(self, base_url: str, model: str, api_key: str | None = None):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key = api_key

    def _headers(self) -> dict[str, str]:
        if self.api_key:
            return {"Authorization": f"Bearer {self.api_key}"}
        return {}

    async def complete(self, system: str, user: str) -> str:
        async with httpx.AsyncClient(timeout=120) as client:
            resp = await client.post(
                f"{self.base_url}/api/chat",
                headers=self._headers(),
                json={
                    "model": self.model,
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                    "stream": False,
                    "options": {
                        "num_predict": _ollama_num_predict(),
                        "temperature": _ollama_temperature(),
                    },
                },
            )
            resp.raise_for_status()
            payload: dict[str, Any] = resp.json()
            return payload.get("message", {}).get("content", "")

    async def list_models(self) -> list[str]:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(f"{self.base_url}/api/tags", headers=self._headers())
            resp.raise_for_status()
            return [m.get("name", "") for m in resp.json().get("models", [])]
