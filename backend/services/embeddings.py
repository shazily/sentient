from __future__ import annotations

import os

import httpx

OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434").rstrip("/")
EMBED_MODEL = os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text")


async def get_embedding(text: str) -> list[float]:
    """Embedding via Ollama /api/embeddings (768-dim for nomic-embed-text)."""
    payload = {"model": EMBED_MODEL, "prompt": text[:8000]}
    async with httpx.AsyncClient(timeout=90.0) as client:
        r = await client.post(f"{OLLAMA_URL}/api/embeddings", json=payload)
        r.raise_for_status()
        data = r.json()
        emb = data.get("embedding")
        if not isinstance(emb, list):
            raise RuntimeError("Ollama returned no embedding vector")
        return emb
