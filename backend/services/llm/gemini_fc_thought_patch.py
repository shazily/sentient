"""
Google Gemini (langchain_google_genai) with tools: the API can require
`thought_signature` on `functionCall` parts. Only used when
`load_active_provider` returns `GeminiProvider` + `ChatGoogleGenerativeAI`
(Admin provider_type=gemini). Ollama / ChatOllama never imports this.

See: https://ai.google.dev/gemini-api/docs/thought-signatures
"""
from __future__ import annotations

from typing import Any

_applied: bool = False

# Client-injected / replayed functionCall parts (not model-originated)
_SKIP: bytes = b"skip_thought_signature_validator"


def _fix_part(part: Any, *, lc_dummy: bytes) -> None:
    if not getattr(part, "function_call", None):
        return
    ts = getattr(part, "thought_signature", None)
    if not ts or ts == lc_dummy:
        part.thought_signature = _SKIP


def _fix_contents(contents: Any, *, lc_dummy: bytes) -> None:
    for c in contents or []:
        if getattr(c, "role", None) != "model":
            continue
        for p in getattr(c, "parts", None) or []:
            _fix_part(p, lc_dummy=lc_dummy)


def apply() -> None:
    global _applied
    if _applied:
        return
    try:
        import langchain_google_genai.chat_models as cm
    except ImportError:
        return
    if getattr(cm, "_SENTIENT_GEMINI_FC_PATCH", False):
        _applied = True
        return

    lc_dummy = cm.DUMMY_THOUGHT_SIGNATURE

    _v0 = cm._is_gemini_3_or_later

    def _v1(name: str) -> bool:
        if _v0(name):
            return True
        n = (name or "").lower().replace("models/", "")
        # Google’s “needs thought signatures on tool turns” behavior extends beyond gemini-3 in LangChain.
        for marker in ("gemini-2.5", "gemini-2.0", "gemini-3"):
            if marker in n:
                return True
        return False

    cm._is_gemini_3_or_later = _v1  # type: ignore[assignment]

    _p0 = cm._parse_chat_history

    def _p1(*args: Any, **kwargs: Any) -> Any:
        out = _p0(*args, **kwargs)
        if not isinstance(out, tuple) or len(out) != 2:
            return out
        sys_i, history = out
        for c in history:
            if getattr(c, "role", None) != "model":
                continue
            for p in getattr(c, "parts", None) or []:
                _fix_part(p, lc_dummy=lc_dummy)
        return (sys_i, history)

    cm._parse_chat_history = _p1  # type: ignore[assignment]

    try:
        import langchain_google_genai.utils as gu  # type: ignore[import-untyped]

        gu._parse_chat_history = cm._parse_chat_history  # type: ignore[assignment]
    except (ImportError, AttributeError):
        pass

    if not getattr(cm.ChatGoogleGenerativeAI, "_SENTIENT_PREP", False):
        _r0 = cm.ChatGoogleGenerativeAI._prepare_request

        def _r1(self: Any, *a: Any, **kw: Any) -> Any:
            req = _r0(self, *a, **kw)
            _fix_contents(req.get("contents"), lc_dummy=lc_dummy)
            return req

        cm.ChatGoogleGenerativeAI._prepare_request = _r1  # type: ignore[assignment]
        cm.ChatGoogleGenerativeAI._SENTIENT_PREP = True  # type: ignore[attr-defined]

    cm._SENTIENT_GEMINI_FC_PATCH = True
    _applied = True


def wire_genai_client(llm: Any) -> None:
    """
    Last-resort: patch contents on every `generate_content` / stream call, in case a
    LangChain or LangGraph path bypasses the ChatGoogleGenerativeAI._prepare_request
    we already wrap. Safe to call once per `ChatGoogleGenerativeAI` instance.
    """
    if getattr(llm, "_SENTIENT_GENAI_WIRED", False):
        return
    try:
        import langchain_google_genai.chat_models as cm
    except ImportError:
        return
    c = getattr(llm, "client", None)
    if c is None:
        return
    lc_dummy = cm.DUMMY_THOUGHT_SIGNATURE
    m = c.models
    o_sync = m.generate_content
    o_stream = m.generate_content_stream

    def _fix_kw(kw: dict[str, Any]) -> None:
        cont = kw.get("contents")
        if cont is not None:
            _fix_contents(cont, lc_dummy=lc_dummy)

    def _w_sync(*a: Any, **kw: Any) -> Any:
        _fix_kw(kw)
        return o_sync(*a, **kw)

    def _w_stream(*a: Any, **kw: Any) -> Any:
        _fix_kw(kw)
        return o_stream(*a, **kw)

    m.generate_content = _w_sync  # type: ignore[assignment]
    m.generate_content_stream = _w_stream  # type: ignore[assignment]

    aio = getattr(c, "aio", None)
    if aio and getattr(aio, "models", None):
        am = aio.models
        o_async = am.generate_content
        o_astream = getattr(am, "generate_content_stream", None)

        async def _w_async(*a: Any, **kw: Any) -> Any:
            _fix_kw(kw)
            return await o_async(*a, **kw)

        am.generate_content = _w_async  # type: ignore[assignment]
        if o_astream is not None:

            async def _w_astream(*a: Any, **kw: Any) -> Any:
                _fix_kw(kw)
                return await o_astream(*a, **kw)

            am.generate_content_stream = _w_astream  # type: ignore[assignment]

    llm._SENTIENT_GENAI_WIRED = True  # type: ignore[attr-defined]
