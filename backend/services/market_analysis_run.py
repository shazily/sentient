"""Run TradingAgents graph (optional dependency); persist result as Signal."""

from __future__ import annotations

import logging
import os
from datetime import datetime
from typing import Any

from services.llm.sync_factory import load_active_provider_sync
from services.market_signal_sync import save_market_analysis_signal_sync

logger = logging.getLogger(__name__)

DEPTH_MAP = {"shallow": 1, "medium": 2, "deep": 3}


def _apply_llm_env(active: Any) -> str:
    """Map SENTIENT provider to TradingAgents llm_provider string + set provider API keys."""
    pt = (active.provider_type or "").strip().lower()
    key = (active.api_key or "").strip()
    if pt in ("openai", "openai_compatible"):
        if key:
            os.environ["OPENAI_API_KEY"] = key
        return "openai"
    if pt == "anthropic":
        if key:
            os.environ["ANTHROPIC_API_KEY"] = key
        return "anthropic"
    if pt == "gemini":
        if key:
            os.environ["GOOGLE_API_KEY"] = key
        return "gemini"
    if pt in ("ollama", "local_ollama", "cloud_ollama"):
        return "ollama"
    return "openai"


def _patch_tradingagents_ollama_base_url() -> None:
    """Patch tradingagents' ollama client to honor OLLAMA_URL in containers."""
    from tradingagents.llm_clients import openai_client as oc

    if getattr(oc.OpenAIClient, "_sentient_ollama_patch", False):
        return

    def _patched_get_llm(self):
        llm_kwargs: dict[str, object] = {"model": self.model}

        if self.provider == "xai":
            llm_kwargs["base_url"] = "https://api.x.ai/v1"
            api_key = os.environ.get("XAI_API_KEY")
            if api_key:
                llm_kwargs["api_key"] = api_key
        elif self.provider == "openrouter":
            llm_kwargs["base_url"] = "https://openrouter.ai/api/v1"
            api_key = os.environ.get("OPENROUTER_API_KEY")
            if api_key:
                llm_kwargs["api_key"] = api_key
        elif self.provider == "ollama":
            base = (os.environ.get("OLLAMA_URL") or "http://localhost:11434").rstrip("/")
            llm_kwargs["base_url"] = f"{base}/v1"
            llm_kwargs["api_key"] = "ollama"
        elif self.provider == "openai":
            llm_kwargs["base_url"] = "https://api.openai.com/v1"

        for key in ("timeout", "max_retries", "api_key", "callbacks"):
            if key in self.kwargs:
                llm_kwargs[key] = self.kwargs[key]

        reasoning_effort = self.kwargs.get("reasoning_effort")
        if reasoning_effort:
            effort = str(reasoning_effort).lower()
            llm_kwargs["reasoning_effort"] = "xhigh" if effort == "max" else effort

        return oc.UnifiedChatOpenAI(**llm_kwargs)

    oc.OpenAIClient.get_llm = _patched_get_llm
    oc.OpenAIClient._sentient_ollama_patch = True


def run_trading_agents_job(
    connector_id: str,
    ticker: str,
    date: str,
    depth: str = "medium",
    analysts: list[str] | None = None,
    quick_model: str | None = None,
    deep_model: str | None = None,
) -> dict[str, Any]:
    """
    RQ entrypoint / sync thread entrypoint.
    analysts is reserved for future TradingAgents team selection (upstream API varies by release).
    """
    _ = analysts
    active = load_active_provider_sync()
    if not active or not active.active_model:
        raise RuntimeError("No active LLM provider configured (Admin → Models).")

    try:
        from tradingagents.default_config import TradingAgentsConfig
        from tradingagents.graph.trading_graph import TradingAgentsGraph
        _patch_tradingagents_ollama_base_url()
    except ImportError as exc:
        raise RuntimeError(
            "TradingAgents is not installed. Use Python 3.12+ and "
            "`pip install -r requirements-market.txt` in the API/worker image."
        ) from exc

    llm_provider = _apply_llm_env(active)
    rounds = int(DEPTH_MAP.get((depth or "medium").lower().strip(), 2))
    base_model = str(active.active_model or "").strip()
    qm = (quick_model or "").strip() or base_model
    dm = (deep_model or "").strip() or base_model

    config = TradingAgentsConfig(
        llm_provider=llm_provider,
        deep_think_llm=dm,
        quick_think_llm=qm,
        max_debate_rounds=max(1, min(rounds, 4)),
        max_risk_discuss_rounds=1,
        max_recur_limit=50,
    )

    ta = TradingAgentsGraph(debug=False, config=config)
    state, decision = ta.propagate(ticker.strip().upper(), date.strip())

    model_label = f"tradingagents/{qm}/{dm}"
    signal_id = save_market_analysis_signal_sync(
        connector_id=connector_id,
        ticker=ticker,
        analysis_date=date,
        state=state,
        decision=decision,
        model_label=model_label,
    )
    dec_out: dict
    if isinstance(decision, dict):
        dec_out = decision
    else:
        md = getattr(decision, "model_dump", None)
        dec_out = md() if callable(md) else {"raw": str(decision)}
    return {
        "ok": True,
        "signal_id": signal_id,
        "decision": dec_out,
        "finished_at": datetime.utcnow().isoformat() + "Z",
    }


def update_connector_poll_error_sync(connector_id: str, message: str) -> None:
    from sqlmodel import Session

    from models import Connector
    from workers.db_sync import sync_engine

    with Session(sync_engine()) as session:
        row = session.get(Connector, connector_id)
        if not row:
            return
        row.last_poll_status = "error"
        row.last_poll_message = message[:2000]
        session.add(row)
        session.commit()
