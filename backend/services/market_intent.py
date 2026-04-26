"""Heuristics for Research chat: stock tickers and market-related language."""

from __future__ import annotations

import re

_TICKER_STOPWORDS = frozenset(
    """
    THE AND FOR ARE WAS BUT NOT YOU ALL CAN HAD HER HIM HIS HOW ITS MAY NEW NOW OLD ONE OUR
    OUT OWN SAY SHE TOO TWO WAY WHO WHY YES YET LET GET GOT HAS BAD BIG LOW HIGH OPEN
    HOLD PLAN TEAM USER DATA API APP WEB USA UK EU UN AI DC HR
    """.split()
)

_DOLLAR = re.compile(r"\$([A-Za-z]{1,5})\b", re.IGNORECASE)
_VERB = re.compile(r"\b(?:analyse|analyze)\s+([A-Za-z]{1,5})\b", re.IGNORECASE)
_BARE_CAPS = re.compile(r"\b([A-Z]{2,5})\b")

MARKET_KEYWORDS = [
    "stock",
    "share price",
    "market cap",
    "earnings",
    "buy",
    "sell",
    "hold",
    "bullish",
    "bearish",
    "technical analysis",
    "fundamentals",
    "portfolio",
    "trade",
    "invest",
    "p/e ratio",
    "pe ratio",
    "dividend",
    "nasdaq",
    "nyse",
    "s&p",
    "treasury yield",
    "commodity",
    "gdp",
    "cpi",
    "inflation",
]


def detect_market_intent(message: str) -> tuple[str | None, bool]:
    """Returns (ticker_or_none, looks_like_market_question)."""
    raw = (message or "").strip()
    if not raw:
        return None, False

    ticker: str | None = None
    m = _DOLLAR.search(raw)
    if m:
        ticker = m.group(1).strip().upper()
    if not ticker:
        m2 = _VERB.search(raw)
        if m2:
            ticker = m2.group(1).strip().upper()
    if not ticker:
        m3 = _BARE_CAPS.search(raw)
        if m3:
            ticker = m3.group(1).strip().upper()

    if ticker and ticker in _TICKER_STOPWORDS:
        ticker = None

    low = raw.lower()
    is_market = ticker is not None or any(kw in low for kw in MARKET_KEYWORDS)
    return ticker, is_market
