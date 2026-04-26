"""
Structured codes + logging for MCP market analysis (run_market_analysis + RQ worker).

Log lines look like: [MA-006] event ... job_id=... ticker=... stage=analyst:fundamentals
User-facing text includes the same [MA-###] for grep and support.
"""
from __future__ import annotations

import logging
import traceback
from typing import Any

_log = logging.getLogger("sentient.market_analysis")

# Human-readable: code -> what it means (short, for logs and optional UI)
MA_DOC: dict[str, str] = {
    "MA-001": "No active LLM provider; configure Admin → Models",
    "MA-002": "ALPHA_VANTAGE_API_KEY is not set in the environment",
    "MA-003": "Failed to build LangChain chat models from active provider",
    "MA-004": "Failed to load tools from Alpha Vantage MCP (get_tools)",
    "MA-005": "MCP returned no tools; analyst steps may still run but are likely to fail",
    "MA-006": "An analyst ReAct agent step failed (tool/LLM error for that specialist)",
    "MA-007": "Bull debate LLM call failed",
    "MA-008": "Bear debate LLM call failed",
    "MA-009": "Final portfolio decision LLM call failed",
    "MA-010": "Model returned non-JSON for decision; using fallback HOLD-style structure",
    "MA-200": "Pipeline started (informational)",
    "MA-201": "LLM clients constructed (informational)",
    "MA-202": "MCP tools loaded (informational)",
    "MA-203": "Analyst ReAct stage finished (informational)",
    "MA-204": "Bull/bear debate stage finished (informational)",
    "MA-205": "Final decision produced (informational)",
    "MA-W01": "Redis not available; job cannot run or persist state",
    "MA-W02": "Market analysis job raised an exception before completion",
    "MA-W03": "Job completed but decision JSON was repaired from non-JSON output",
    "MA-API-01": "Cannot queue job (Redis/queue or enqueue error)",
    "MA-API-02": "Market analysis service dependencies missing (see detail)",
}

MA_STAGE_START = "start"
MA_STAGE_LLM = "llm_built"
MA_STAGE_MCP = "mcp_tools"
MA_STAGE_ANALYST = "analyst"
MA_STAGE_DEBATE = "debate"
MA_STAGE_DECISION = "decision"
MA_STAGE_DONE = "complete"


def doc(code: str) -> str:
    return MA_DOC.get(code, f"undocumented code {code}")


def user_message(code: str, detail: str) -> str:
    """One line for analyst_reports / in-app; includes code for search."""
    h = doc(code)
    return f"Analysis unavailable [{code}]: {detail} — {h}"


def log_event(
    code: str,
    message: str,
    *,
    level: int = logging.INFO,
    job_id: str | None = None,
    ticker: str | None = None,
    stage: str | None = None,
    analyst: str | None = None,
    exc: BaseException | None = None,
) -> None:
    parts: list[str] = [f"[{code}]", message, doc(code)]
    if job_id:
        parts.append(f"job_id={job_id}")
    if ticker:
        parts.append(f"ticker={ticker}")
    if stage:
        parts.append(f"stage={stage}")
    if analyst:
        parts.append(f"analyst={analyst}")
    line = " | ".join(parts)
    if exc is not None:
        _log.log(level, "%s | err=%s", line, exc)
        if level >= logging.WARNING:
            _log.debug("Trace for %s:\n%s", code, traceback.format_exc())
    else:
        _log.log(level, line)


def append_issue(
    errors: list[dict[str, Any]],
    code: str,
    *,
    where: str,
    detail: str,
    job_id: str | None = None,
) -> None:
    entry = {"code": code, "where": where, "detail": detail, "doc": doc(code)}
    if job_id:
        entry["job_id"] = job_id
    errors.append(entry)


def failure_line(code: str, exc: BaseException) -> str:
    """String for mcp_job_set_failed / job error field."""
    return f"[{code}] {type(exc).__name__}: {exc!s} — {doc(code)}"


def format_worker_failure(code: str, exc: BaseException) -> str:
    return f"[{code}] {type(exc).__name__}: {exc!s} | {doc(code)}"
