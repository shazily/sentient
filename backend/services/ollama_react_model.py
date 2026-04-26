"""
Pick an Ollama model id that works with LangGraph ReAct + tools.

Ollama can list Google/Gemini names; those routes often proxy Google’s function-calling
API and return 400 (e.g. thought_signature). Embedding-only models are also wrong for chat.

We query GET {base_url}/api/tags (same as the Ollama UI) and choose a tool-friendly tag.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# Comma-separated substrings — first match present in /api/tags wins (first in list = highest priority).
_DEFAULT_PREFERENCE = (
    "llama3.2,llama3.1,llama3,mistral,qwen2.5,qwen2,phi3,deepseek-r1,codellama,deepseek-coder"
)

# Never use these for ReAct+tools (chat/embed; not suitable or known-bad for tools here).
_EXCLUDE_NAME = re.compile(
    r"(embed|nomic-embed|minilm|gemini|text-embedding|bert\b)",
    re.I,
)


def _families(m: dict[str, Any]) -> str:
    d = m.get("details") or {}
    fam = d.get("family") or ""
    fams = d.get("families") or []
    parts = [str(fam)]
    if isinstance(fams, list):
        parts.extend(str(x) for x in fams)
    return " ".join(parts).lower()


def _is_excluded_name(name: str) -> bool:
    if not name:
        return True
    if _EXCLUDE_NAME.search(name):
        return True
    if name.lower() in ("nomic-embed-text:latest", "all-minilm:latest"):
        return True
    return False


def _is_excluded_record(m: dict[str, Any]) -> bool:
    n = (m.get("name") or m.get("model") or "").strip()
    if _is_excluded_name(n):
        return True
    fams = _families(m)
    if "nomic" in fams and "bert" in fams:
        return True
    if "bert" in fams and "all-minilm" in (n or "").lower():
        return True
    return False


def pick_ollama_react_model(
    base_url: str,
    wanted: str,
    *,
    api_key: str | None = None,
) -> tuple[str, str | None]:
    """
    Returns (model_name_to_use, log_note or None). On failure, returns `wanted` and a note.
    """
    w = (wanted or "").strip()
    if not w:
        return w, "empty_want"

    headers: dict[str, str] = {}
    if (api_key or "").strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"

    raw_pref = (os.getenv("MARKET_ANALYSIS_OLLAMA_REACT_PREFERENCE") or _DEFAULT_PREFERENCE).strip()
    tokens = [x.strip() for x in raw_pref.split(",") if x.strip()]

    url = f"{base_url.rstrip('/')}/api/tags"
    try:
        with httpx.Client(timeout=20.0) as client:
            r = client.get(url, headers=headers)
            r.raise_for_status()
        data = r.json() if r.content else {}
    except Exception as e:
        logger.warning("Ollama /api/tags request failed %s: %s", url, e)
        return w, f"tags_request_failed: {e!s}"

    models: list[dict[str, Any]] = list(data.get("models") or [])
    if not models:
        return w, "no_models_in_response"

    names: list[str] = []
    for m in models:
        n = (m.get("name") or m.get("model") or "").strip()
        if n and not _is_excluded_record(m):
            names.append(n)

    if not names:
        return w, "all_models_excluded"

    wlow = w.lower()
    if "gemini" not in wlow and w in names:
        return w, None
    for n in names:
        if n == w or n.endswith(f"/{w}") or n.lower() == wlow:
            if "gemini" not in n.lower():
                return n, None

    if "gemini" not in wlow and not _is_excluded_name(w):
        for n in names:
            if wlow in n.lower() or n.lower() in wlow:
                return n, f"resolved_alias {w!r} -> {n!r}"

    for tok in tokens:
        tlow = tok.lower()
        for n in names:
            if tlow in n.lower() and "gemini" not in n.lower():
                if n != w:
                    return n, f"react_tools_safe: {w!r} -> {n!r} ( preference={tok!r} )"
                return n, None

    for n in names:
        if "gemini" not in n.lower():
            if n != w:
                return n, f"react_tools_safe: {w!r} -> {n!r} ( first_non_gemini )"
            return n, None

    return w, "only_gemini_or_excluded_in_catalog"
