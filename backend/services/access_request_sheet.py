"""POST access-request payloads to a Google Apps Script (or any HTTPS) webhook that appends rows to a Sheet.

Google Apps Script passes **lowercase** header names in `e.headers`. The sample script in
`scripts/access-request-sheet-webhook.sample.js` reads `x-sentient-webhook-secret` — redeploy the script if rows never appear
while the API logs HTTP 200 (secret mismatch silently blocked rows in older samples).
"""

from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Any

import httpx

logger = logging.getLogger(__name__)


async def forward_access_request_to_sheet(
    *,
    request_id: str,
    email: str,
    first_name: str,
    last_name: str,
    organization: str,
    hear_about_us: str,
    use_case: str,
    message: str,
) -> tuple[str, str]:
    """Returns (status, detail) where status is ok | skipped | error."""
    url = (os.getenv("ACCESS_REQUEST_SHEET_WEBHOOK_URL") or "").strip()
    if not url:
        return "skipped", "ACCESS_REQUEST_SHEET_WEBHOOK_URL not set"

    secret = (os.getenv("ACCESS_REQUEST_SHEET_WEBHOOK_SECRET") or "").strip()
    payload: dict[str, Any] = {
        "request_id": request_id,
        "submitted_at": datetime.now(timezone.utc).isoformat(),
        "email": email,
        "first_name": first_name,
        "last_name": last_name,
        "organization": organization,
        "hear_about_us": hear_about_us,
        "use_case": use_case,
        "message": message,
    }
    headers: dict[str, str] = {
        "Content-Type": "application/json",
        "User-Agent": "SENTIENT-MVP/1.0 (+access-request)",
        "Accept": "application/json, text/plain, */*",
    }
    if secret:
        headers["X-Sentient-Webhook-Secret"] = secret

    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            resp = await client.post(url, json=payload, headers=headers)
    except Exception as exc:
        logger.warning("access_request_sheet_webhook_exception %s", exc)
        return "error", str(exc)[:500]

    text = (resp.text or "")[:500]
    if resp.status_code >= 400:
        logger.warning("access_request_sheet_webhook_http %s %s", resp.status_code, text)
        return "error", f"HTTP {resp.status_code}: {text}"

    logger.info("access_request_sheet_webhook_ok request_id=%s http=%s", request_id, resp.status_code)
    return "ok", f"HTTP {resp.status_code}"
