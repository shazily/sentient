"""
SENTIENT Market Analysis Agent
Replaces TradingAgents — uses Alpha Vantage MCP directly.
Works with any configured LLM provider (same DB lookup as chat).

The hosted MCP server (https://mcp.alphavantage.co) uses **Progressive Tool Discovery**:
only three meta-tools are bound (TOOL_LIST, TOOL_GET, TOOL_CALL), not 50+ AV endpoints.
Analyst prompts must steer the LLM through that workflow so calls stay correct and
context stays small (schemas loaded on demand via TOOL_GET).
"""
from __future__ import annotations

import asyncio
import inspect
import json
import logging
import os
import re
from collections.abc import Callable
from typing import Any

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.prebuilt import create_react_agent
from langchain_mcp_adapters.client import MultiServerMCPClient

from database import engine
from services.market_analysis_codes import (
    MA_STAGE_ANALYST,
    MA_STAGE_DEBATE,
    MA_STAGE_DECISION,
    MA_STAGE_DONE,
    MA_STAGE_LLM,
    MA_STAGE_MCP,
    MA_STAGE_START,
    append_issue,
    doc,
    failure_line,
    log_event,
    user_message,
)
from services.llm.factory import load_active_provider
from services.llm.anthropic_provider import AnthropicProvider
from services.llm.gemini_provider import GeminiProvider
from services.llm.ollama_provider import OllamaProvider
from services.llm.openai_provider import OpenAIProvider
from sqlmodel.ext.asyncio.session import AsyncSession

logger = logging.getLogger(__name__)

# Alpha Vantage MCP exposes only these meta-tools (progressive discovery — not every AV API at once).
MCP_PROGRESSIVE_DISCOVERY = """\
## Alpha Vantage MCP — Progressive Tool Discovery

Market data is reached through **three meta-tools only** (this keeps token cost low; full
schemas are not loaded until you ask for them):

| Meta-tool | Purpose |
|-----------|---------|
| **TOOL_LIST** | List all underlying Alpha Vantage function names with short descriptions. |
| **TOOL_GET** | Fetch the full JSON Schema for one or more function names before you call them. |
| **TOOL_CALL** | Execute one function: pass `tool_name` (e.g. GLOBAL_QUOTE, INCOME_STATEMENT, RSI) and an `arguments` object. |

**Required workflow**
1. Use **TOOL_LIST** when you need to discover which function fits the task (or skip if you already know the exact function name).
2. Use **TOOL_GET** for **each** function you will call — read `parameters`, `required`, and descriptions; do **not** invent argument keys.
3. Use **TOOL_CALL** with `tool_name` and `arguments` exactly as documented (e.g. symbol, interval, time_period, series_type as applicable).

Prefer this sequence over guessing parameters: wrong keys waste round-trips and rate limits."""


def _analyst_system_with_mcp(role_prompt: str) -> str:
    return f"{role_prompt.rstrip()}\n\n{MCP_PROGRESSIVE_DISCOVERY}"


async def _emit_on_partial(
    on_partial: Callable[[dict[str, Any]], Any] | None,
    payload: dict[str, Any],
) -> None:
    if not on_partial:
        return
    out = on_partial(payload)
    if inspect.isawaitable(out):
        await out  # type: ignore[func-returns-value]


# Shared: UI renders this as rich text; avoid walls of unbroken prose.
_MARKDOWN_REPORT_FORMAT = """
## How to write your report (required for the app UI)
- Use **GitHub-Flavoured Markdown**: `##` section headings, short `-` bullet lists, and `**bold**` for the **ticker**, key **numbers** (P/E, margins, RSI), and one-line **labels** only.
- Use clear sections, for example: `## Overview`, `## Evidence`, `## Verdict` (with BULLISH/BEARISH/NEUTRAL, or TAILWIND/HEADWIND/NEUTRAL for macro, plus 1–2 short reasons). Keep **each bullet to at most two sentences**.
- Do not emit raw `###` clutter or dense numbered walls; prefer 4–7 bullets in Evidence and a short verdict block. Add a blank line between sections.
"""

# Agent system prompts — one per specialist
ANALYST_PROMPTS = {
    "fundamentals": """You are a Fundamentals Analyst at a top investment firm.
Your job: analyse company financial health using income statements,
balance sheets, cash flows, and earnings data.
Be specific about revenue growth, margins, debt levels, and EPS trends.
End with a clear BULLISH / BEARISH / NEUTRAL verdict and your key reasons."""
    + _MARKDOWN_REPORT_FORMAT,
    "technical": """You are a Technical Analyst specialising in price action and indicators.
Your job: analyse price history, RSI, MACD, moving averages, and Bollinger Bands.
Identify trend direction, momentum, support/resistance levels.
End with a clear BULLISH / BEARISH / NEUTRAL verdict and your key reasons."""
    + _MARKDOWN_REPORT_FORMAT,
    "news": """You are a News and Sentiment Analyst.
Your job: analyse recent news headlines and sentiment scores for a company.
Identify the dominant narrative, any material risks or catalysts.
End with a clear BULLISH / BEARISH / NEUTRAL verdict and your key reasons."""
    + _MARKDOWN_REPORT_FORMAT,
    "macro": """You are a Macro Economic Analyst.
Your job: assess the broader economic environment affecting this company.
Consider GDP trends, inflation, interest rates, and sector conditions.
End with a TAILWIND / HEADWIND / NEUTRAL assessment for this company."""
    + _MARKDOWN_REPORT_FORMAT,
}

RESEARCHER_PROMPTS = {
    "bull": """You are a Bull Case Researcher for an institutional readership.
Given the analyst reports, make the strongest case FOR the stock. Cite the specialist findings by name (fundamentals, technical, etc.).

## Output (Markdown — required)
- Use `##` for 2–3 short sections (e.g. `## Core thesis`, `## Supporting points`, `## Answer to the bears`).
- Under each section use `-` bullets only (no 500-word paragraphs). **Bold** the ticker and the most important numbers/claims. At most **5 bullets in total** across all sections; each bullet at most **2 sentences**.
- If you have multiple short paragraphs to separate, use `---` on its own line between them. Do not dump long unformatted text.
""",
    "bear": """You are a Bear Case Researcher for an institutional readership.
Given the analyst reports, make the strongest case AGAINST the stock. Cite the specialist findings and where optimism may be wrong.

## Output (Markdown — required)
- Use `##` for 2–3 short sections (e.g. `## Main risks`, `## Valuation or cycle concerns`, `## Response to the bulls`).
- Under each section use `-` bullets only. **Bold** the ticker and critical figures or failure modes. At most **5 bullets in total**; each bullet at most **2 sentences**.
- Use `---` between sections if needed. Never output a single massive paragraph.
""",
}

DECISION_PROMPT = """You are a Portfolio Manager making a final investment decision.
You have received reports from specialist analysts and a bull/bear debate.
Your job: synthesise all inputs into a final structured decision.

Return your decision as JSON in exactly this format (strings may use light Markdown: ## headings, - bullets, **bold** for emphasis; keep reasoning scannable, not a single block of text):
{
  "action": "BUY" | "SELL" | "HOLD",
  "confidence": "high" | "medium" | "low",
  "reasoning": "2-4 short paragraphs or a short list; optional Markdown for emphasis",
  "bull_case": "strongest bull argument",
  "bear_case": "strongest bear argument",
  "risk_level": "low" | "medium" | "high",
  "time_horizon": "short" | "medium" | "long",
  "key_risks": ["risk1", "risk2", "risk3"],
  "analyst_scores": {
    "fundamentals": "bullish" | "bearish" | "neutral",
    "technical": "bullish" | "bearish" | "neutral",
    "news": "bullish" | "bearish" | "neutral",
    "macro": "tailwind" | "headwind" | "neutral"
  }
}

Return ONLY the JSON object. No markdown. No preamble."""


def _normalize_mcp_analysts(selected: list[str] | None) -> list[str]:
    """Map UI / legacy analyst ids to MCP agent keys."""
    raw = selected or []
    canon_map: dict[str, str] = {
        "fundamentals": "fundamentals",
        "technical": "technical",
        "news": "news",
        "macro": "macro",
        "market": "technical",
        "social": "news",
        "sentiment": "news",
    }
    out: list[str] = []
    for x in raw:
        k = canon_map.get((x or "").strip().lower())
        if k and k not in out:
            out.append(k)
    return out or ["fundamentals", "news"]


async def _build_chat_models_from_active() -> tuple[Any, Any]:
    """
    load_active_provider(session) from DB, then LangChain chat models.
    Ollama Cloud/local may serve many backends; only `isinstance(..., GeminiProvider)`
    uses ChatGoogleGenerativeAI — not the substring "gemini" in `active_model`.
    """
    from langchain_anthropic import ChatAnthropic
    from langchain_google_genai import ChatGoogleGenerativeAI
    from langchain_ollama import ChatOllama
    from langchain_openai import ChatOpenAI

    async with AsyncSession(engine) as session:
        provider, default_model = await load_active_provider(session)

    if not provider or not default_model:
        raise ValueError(
            "No active LLM provider configured. "
            "Set an active provider in Admin → Models (same as chat)."
        )

    quick_override = (os.getenv("MARKET_ANALYSIS_QUICK_MODEL") or "").strip()
    quick_model_name = quick_override or default_model
    deep_model_name = default_model

    # ReAct + MCP tools: avoid Ollama tags that forward Google (gemini) or embed-only models; pick from /api/tags.
    if isinstance(provider, OllamaProvider) and (os.getenv("MARKET_ANALYSIS_OLLAMA_REACT_DISABLE") or "").strip() != "1":
        import asyncio
        import functools

        from services.ollama_react_model import pick_ollama_react_model

        picked, onote = await asyncio.to_thread(
            functools.partial(
                pick_ollama_react_model,
                provider.base_url,
                quick_model_name,
                api_key=provider.api_key,
            ),
        )
        if onote:
            logger.warning("ollama_react_model: %s -> %s (%s)", quick_model_name, picked, onote)
        if picked != quick_model_name:
            logger.info(
                "MCP ReAct: using Ollama quick model %r (was %r) for tool-calling — see ollama_react_model",
                picked,
                quick_model_name,
            )
        quick_model_name = picked

    def _openai_chat(p: OpenAIProvider, model_name: str) -> ChatOpenAI:
        base = (p.base_url or "https://api.openai.com").rstrip("/")
        kwargs: dict[str, Any] = {"model": model_name, "temperature": 0.1, "api_key": p.api_key}
        if base.rstrip("/") != "https://api.openai.com":
            kwargs["base_url"] = base if base.endswith("/v1") else f"{base}/v1"
        return ChatOpenAI(**kwargs)

    def _one(provider_inst: Any, model_name: str) -> Any:
        if isinstance(provider_inst, OpenAIProvider):
            return _openai_chat(provider_inst, model_name)
        if isinstance(provider_inst, AnthropicProvider):
            return ChatAnthropic(model=model_name, api_key=provider_inst.api_key, temperature=0.1)
        if isinstance(provider_inst, GeminiProvider):
            # LangChain + Google tool calls only (not Ollama). Idempotent.
            from services.llm.gemini_fc_thought_patch import apply as _apply_google_fc_thought_fix
            from services.llm.gemini_fc_thought_patch import wire_genai_client

            _apply_google_fc_thought_fix()
            g = ChatGoogleGenerativeAI(
                model=model_name,
                google_api_key=provider_inst.api_key,
                temperature=0.1,
            )
            wire_genai_client(g)
            return g
        if isinstance(provider_inst, OllamaProvider):
            kw: dict[str, Any] = {
                "model": model_name,
                "base_url": provider_inst.base_url,
                "temperature": 0.1,
            }
            # Ollama Cloud (ollama.com) expects Bearer auth on the HTTP client (see Ollama API docs).
            if provider_inst.api_key:
                auth_headers = {"Authorization": f"Bearer {provider_inst.api_key}"}
                kw["client_kwargs"] = {"headers": auth_headers}
                kw["async_client_kwargs"] = {"headers": auth_headers}
            return ChatOllama(**kw)
        raise ValueError(f"Unsupported provider type for market agent: {type(provider_inst)!r}")

    return _one(provider, quick_model_name), _one(provider, deep_model_name)


async def run_market_analysis(
    ticker: str,
    analysis_date: str,
    llm_provider: str,
    deep_model: str,
    quick_model: str,
    debate_rounds: int = 1,
    selected_analysts: list[str] | None = None,
    *,
    on_partial: Callable[[dict[str, Any]], Any] | None = None,
    job_id: str | None = None,
) -> dict[str, Any]:
    """
    Run full market analysis using Alpha Vantage MCP tools.
    LLM choice comes from the active provider in the database (chat_service pattern);
    llm_provider / deep_model / quick_model request fields are ignored for model wiring.
    """
    _ = (llm_provider, deep_model, quick_model)

    tkr = (ticker or "").strip().upper()
    issues: list[dict[str, Any]] = []
    log_event("MA-200", "run_market_analysis started", job_id=job_id, ticker=tkr, stage=MA_STAGE_START)

    analysts = _normalize_mcp_analysts(selected_analysts)

    av_key = (os.getenv("ALPHA_VANTAGE_API_KEY") or "").strip()
    if not av_key:
        log_event("MA-002", "missing ALPHA_VANTAGE_API_KEY", level=logging.ERROR, job_id=job_id, ticker=tkr)
        raise ValueError(user_message("MA-002", "environment variable not set"))

    mcp_url = f"https://mcp.alphavantage.co/mcp?apikey={av_key}"

    try:
        quick_llm, deep_llm = await _build_chat_models_from_active()
    except ValueError as e:
        s = str(e)
        if "No active LLM" in s:
            log_event("MA-001", s, level=logging.ERROR, job_id=job_id, ticker=tkr, stage=MA_STAGE_LLM)
            raise ValueError(f"[MA-001] {s} — {doc('MA-001')}") from e
        log_event("MA-003", f"ValueError: {e}", level=logging.ERROR, job_id=job_id, ticker=tkr, stage=MA_STAGE_LLM, exc=e)
        raise
    except Exception as e:
        log_event("MA-003", "failed to build LLM from active provider", level=logging.ERROR, job_id=job_id, ticker=tkr, stage=MA_STAGE_LLM, exc=e)
        append_issue(issues, "MA-003", where=MA_STAGE_LLM, detail=repr(e), job_id=job_id)
        raise ValueError(failure_line("MA-003", e)) from e

    log_event("MA-201", "LLM clients ready", job_id=job_id, ticker=tkr, stage=MA_STAGE_LLM)
    logger.info(
        "MCP market analysis LLM: quick=%s(%s) deep=%s(%s)",
        type(quick_llm).__name__,
        getattr(quick_llm, "model", None),
        type(deep_llm).__name__,
        getattr(deep_llm, "model", None),
    )

    analyst_reports: dict[str, str] = {}

    client = MultiServerMCPClient(
        {
            "alphavantage": {
                "url": mcp_url,
                "transport": "http",
            }
        }
    )
    try:
        tools = await client.get_tools()
    except Exception as e:
        log_event("MA-004", "MultiServerMCPClient.get_tools failed", level=logging.ERROR, job_id=job_id, ticker=tkr, stage=MA_STAGE_MCP, exc=e)
        raise ValueError(failure_line("MA-004", e)) from e

    if not tools:
        log_event("MA-005", "MCP returned zero tools", level=logging.WARNING, job_id=job_id, ticker=tkr, stage=MA_STAGE_MCP)
    else:
        names = sorted({getattr(t, "name", str(t)) for t in tools})
        log_event(
            "MA-202",
            f"tools_count={len(names)} names={names}",
            job_id=job_id,
            ticker=tkr,
            stage=MA_STAGE_MCP,
        )

    questions: dict[str, str] = {
        "fundamentals": (
            f"Analyse {ticker} fundamentals for {analysis_date}. "
            f"Get income statement, balance sheet, and earnings data. "
            f"Provide a structured assessment."
        ),
        "technical": (
            f"Analyse {ticker} technical indicators for {analysis_date}. "
            f"Get RSI, MACD, and 90-day price history. "
            f"Identify trend and momentum."
        ),
        "news": (
            f"Get recent news and sentiment for {ticker} "
            f"up to {analysis_date}. "
            f"Summarise the dominant narrative and any key risks."
        ),
        "macro": (
            f"Get latest GDP, CPI, and federal funds rate data. "
            f"Assess the macro environment for {ticker}'s sector "
            f"as of {analysis_date}."
        ),
    }

    # ── Step 1: Run selected analysts (bounded parallel) ───────
    to_run = [a for a in analysts if a in ANALYST_PROMPTS]
    conc = max(1, min(8, int((os.getenv("MARKET_ANALYST_CONCURRENCY") or "4").strip() or "4")))
    sem = asyncio.Semaphore(conc)
    lock = asyncio.Lock()

    async def _one_analyst(analyst_type: str) -> None:
        st = f"{MA_STAGE_ANALYST}:{analyst_type}"
        logger.info(
            "market_analysis analyst start | %s | job_id=%s ticker=%s",
            analyst_type,
            job_id or "-",
            tkr,
        )
        prompt = ANALYST_PROMPTS[analyst_type]
        user_q = questions[analyst_type]
        async with sem:
            agent = create_react_agent(quick_llm, tools)
            try:
                result = await agent.ainvoke(
                    {
                        "messages": [
                            SystemMessage(content=_analyst_system_with_mcp(prompt)),
                            HumanMessage(content=user_q),
                        ]
                    }
                )
                msgs = result.get("messages") if isinstance(result, dict) else None
                if msgs:
                    report = getattr(msgs[-1], "content", str(msgs[-1]))
                else:
                    report = str(result)
                text = str(report)
            except Exception as e:  # noqa: BLE001
                _sig = "thought_signature" in str(e).lower()
                _ollama = type(quick_llm).__name__ == "ChatOllama"
                _google = type(quick_llm).__name__ == "ChatGoogleGenerativeAI"
                log_event(
                    "MA-006",
                    f"analyst {analyst_type} ReAct/LLM error"
                    + (
                        f" | thought_signature_err ollama={_ollama} google={_google}"
                        if _sig
                        else ""
                    ),
                    level=logging.WARNING,
                    job_id=job_id,
                    ticker=tkr,
                    stage=st,
                    analyst=analyst_type,
                    exc=e,
                )
                detail = f"{analyst_type}: {type(e).__name__}: {e!s}"
                # The exception text (e.g. thought_signature) is from the server — never hardcoded.
                # Hints are conditional on the actual client class + model id from the quick LLM we built.
                _mname = (getattr(quick_llm, "model", None) or "") or ""
                _mlow = _mname.lower()
                if _sig and _ollama:
                    if "gemini" in _mlow:
                        detail += (
                            f" [Hint: model_id={_mname!r} — on Ollama, Gemini-tagged images often forward Google’s "
                            "function-calling API, which can return this. Try a non-Gemini Ollama model for tools, "
                            "or use Admin `gemini` + Google key if you want native Gemini.]"
                        )
                    else:
                        detail += (
                            f" [Hint: model_id={_mname!r} with ChatOllama — the upstream error is Google’s "
                            "function_call shape; we did not call Admin `gemini`. Check Ollama model compatibility "
                            "with tool use, or try another model / Ollama version.]"
                        )
                if _sig and _google:
                    detail += (
                        " [Hint: native Google path — if this persists, capture langchain-google-genai / google-genai "
                        "versions from the worker.]"
                    )
                append_issue(issues, "MA-006", where=st, detail=detail, job_id=job_id)
                text = user_message("MA-006", detail)
        async with lock:
            analyst_reports[analyst_type] = text
            logger.info(
                "market_analysis analyst end | %s | job_id=%s",
                analyst_type,
                job_id or "-",
            )
            await _emit_on_partial(
                on_partial,
                {
                    "_partial": True,
                    "_stage": f"analyst {analyst_type} complete",
                    "analyst_reports": dict(analyst_reports),
                    "ma_last_code": "MA-006" if text.startswith("Analysis unavailable [MA-006]") else None,
                },
            )

    if to_run:
        await asyncio.gather(*(_one_analyst(a) for a in to_run))
    if to_run:
        log_event("MA-203", f"analysts_finished count={len(to_run)}", job_id=job_id, ticker=tkr, stage=MA_STAGE_ANALYST)

    # ── Step 2: Bull/Bear debate ─────────────────────────────────
    report_lines: list[str] = []
    for k in analysts:
        if k in analyst_reports:
            report_lines.append(f"=== {k.upper()} ANALYST ===\n{analyst_reports[k]}")
    reports_text = "\n\n".join(report_lines)

    bull_args: list[str] = []
    bear_args: list[str] = []

    for round_num in range(debate_rounds):
        logger.info(
            "market_analysis debate | round %s/%s | job_id=%s ticker=%s",
            round_num + 1,
            debate_rounds,
            job_id or "-",
            tkr,
        )

        context = f"""
ANALYST REPORTS FOR {ticker}:
{reports_text}

PREVIOUS DEBATE:
Bull: {" ".join(bull_args[-1:]) if bull_args else "None yet"}
Bear: {" ".join(bear_args[-1:]) if bear_args else "None yet"}
"""

        try:
            bull_resp = await deep_llm.ainvoke(
                [
                    SystemMessage(content=RESEARCHER_PROMPTS["bull"]),
                    HumanMessage(content=context),
                ]
            )
            bull_args.append(str(getattr(bull_resp, "content", bull_resp)))
        except Exception as e:  # noqa: BLE001
            log_event(
                "MA-007",
                f"debate round {round_num + 1} bull",
                level=logging.WARNING,
                job_id=job_id,
                ticker=tkr,
                stage=MA_STAGE_DEBATE,
                exc=e,
            )
            append_issue(issues, "MA-007", where=f"debate:bull:r{round_num + 1}", detail=repr(e), job_id=job_id)
            bull_args.append(user_message("MA-007", f"round {round_num + 1}: {e!s}"))

        try:
            bear_resp = await deep_llm.ainvoke(
                [
                    SystemMessage(content=RESEARCHER_PROMPTS["bear"]),
                    HumanMessage(content=context),
                ]
            )
            bear_args.append(str(getattr(bear_resp, "content", bear_resp)))
        except Exception as e:  # noqa: BLE001
            log_event(
                "MA-008",
                f"debate round {round_num + 1} bear",
                level=logging.WARNING,
                job_id=job_id,
                ticker=tkr,
                stage=MA_STAGE_DEBATE,
                exc=e,
            )
            append_issue(issues, "MA-008", where=f"debate:bear:r{round_num + 1}", detail=repr(e), job_id=job_id)
            bear_args.append(user_message("MA-008", f"round {round_num + 1}: {e!s}"))

        await _emit_on_partial(
            on_partial,
            {
                "_partial": True,
                "_stage": f"debate round {round_num + 1}/{debate_rounds}",
                "analyst_reports": dict(analyst_reports),
                "bull_arguments": list(bull_args),
                "bear_arguments": list(bear_args),
            },
        )

    # ── Step 3: Final decision ───────────────────────────────────
    log_event("MA-204", "debate done", job_id=job_id, ticker=tkr, stage=MA_STAGE_DEBATE)
    logger.info("market_analysis final decision LLM | job_id=%s ticker=%s", job_id or "-", tkr)

    decision_context = f"""
TICKER: {ticker}
DATE: {analysis_date}

ANALYST REPORTS:
{reports_text}

BULL CASE:
{chr(10).join(bull_args)}

BEAR CASE:
{chr(10).join(bear_args)}
"""
    try:
        decision_resp = await deep_llm.ainvoke(
            [
                SystemMessage(content=DECISION_PROMPT),
                HumanMessage(content=decision_context),
            ]
        )
    except Exception as e:  # noqa: BLE001
        log_event("MA-009", "final decision ainvoke failed", level=logging.ERROR, job_id=job_id, ticker=tkr, stage=MA_STAGE_DECISION, exc=e)
        append_issue(issues, "MA-009", where=MA_STAGE_DECISION, detail=repr(e), job_id=job_id)
        decision = {
            "action": "HOLD",
            "confidence": "low",
            "reasoning": user_message("MA-009", str(e)),
            "bull_case": bull_args[-1][:300] if bull_args else "",
            "bear_case": bear_args[-1][:300] if bear_args else "",
            "risk_level": "high",
            "time_horizon": "medium",
            "key_risks": ["MA-009 final LLM failure — see ma_issues"],
            "analyst_scores": {k: "neutral" for k in analysts},
        }
    else:
        raw = str(getattr(decision_resp, "content", decision_resp))
        clean = re.sub(r"```(?:json)?|```", "", raw).strip()
        try:
            decision = json.loads(clean)
            if not isinstance(decision, dict):
                raise ValueError("decision is not a dict")
        except (json.JSONDecodeError, ValueError) as e:
            log_event(
                "MA-010",
                "decision JSON parse failed; using HOLD fallback",
                level=logging.WARNING,
                job_id=job_id,
                ticker=tkr,
                stage=MA_STAGE_DECISION,
                exc=e,
            )
            append_issue(issues, "MA-010", where=MA_STAGE_DECISION, detail=repr(e), job_id=job_id)
            decision = {
                "action": "HOLD",
                "confidence": "low",
                "reasoning": clean[:500],
                "bull_case": bull_args[-1][:300] if bull_args else "",
                "bear_case": bear_args[-1][:300] if bear_args else "",
                "risk_level": "medium",
                "time_horizon": "medium",
                "key_risks": [],
                "analyst_scores": {k: "neutral" for k in analysts},
            }

    decision["analyst_reports"] = analyst_reports
    decision["bull_arguments"] = bull_args
    decision["bear_arguments"] = bear_args
    decision["ticker"] = ticker
    decision["date"] = analysis_date
    decision["_partial"] = False
    decision["raw"] = str(decision.get("action", "HOLD"))
    decision["ma_issues"] = issues
    decision["ma_job_id"] = job_id
    _codes = {str(x.get("code")) for x in issues if x.get("code")}
    decision["ma_codes_doc"] = {c: doc(c) for c in sorted(_codes)}

    log_event("MA-205", f"complete action={decision.get('action')!s} issues={len(issues)}", job_id=job_id, ticker=tkr, stage=MA_STAGE_DONE)
    logger.info("market_analysis done | ticker=%s action=%s ma_issues=%s", tkr, decision.get("action"), len(issues))
    return decision
