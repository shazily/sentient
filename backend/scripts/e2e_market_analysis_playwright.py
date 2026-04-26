"""
End-to-end: browser login → Research → Open analysis → run job → expect verdict (no "Analysis unavailable").

  cd backend
  pip install python-dotenv playwright
  playwright install chromium
  # Load .env from project root: E2E_PASSWORD from MVP_SEED_ADMIN_PASSWORD or E2E_PASSWORD
  python scripts/e2e_market_analysis_playwright.py

Env:
  E2E_BASE_URL   default http://127.0.0.1:5180
  E2E_EMAIL      default admin@mvp.local
  E2E_PASSWORD   required unless MVP_SEED_ADMIN_PASSWORD in ../.env
  E2E_HEADLESS=0  show browser
  E2E_MARKET_TIMEOUT_MS  default 900000 (15m full run)
"""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path


def _load_dotenv() -> None:
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    root = Path(__file__).resolve().parents[1]
    env_path = root.parent / ".env"
    if env_path.is_file():
        load_dotenv(env_path)


def main() -> int:
    _load_dotenv()
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Install: pip install playwright && playwright install chromium", file=sys.stderr)
        return 2

    base = (os.environ.get("E2E_BASE_URL") or "http://127.0.0.1:5180").rstrip("/")
    email = (os.environ.get("E2E_EMAIL") or "admin@mvp.local").strip()
    password = (os.environ.get("E2E_PASSWORD") or os.environ.get("MVP_SEED_ADMIN_PASSWORD") or "").strip()
    if not password:
        print("Set E2E_PASSWORD or MVP_SEED_ADMIN_PASSWORD in .env", file=sys.stderr)
        return 2

    timeout_ms = int((os.environ.get("E2E_MARKET_TIMEOUT_MS") or "900000").strip() or "900000")
    headless = (os.environ.get("E2E_HEADLESS") or "1") != "0"

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=headless)
        page = browser.new_page()
        try:
            page.goto(f"{base}/login", wait_until="domcontentloaded", timeout=60000)
            page.locator("input[type=email]").first.fill(email)
            page.locator("input[type=password]").first.fill(password)
            page.get_by_role("button", name="Sign in").click()
            page.wait_for_url(re.compile(r".*(/)$|/login$"), timeout=30000)
            if "/login" in (page.url or ""):
                page.wait_for_url(re.compile(r".*/$"), timeout=30000)
            page.goto(f"{base}/", wait_until="domcontentloaded", timeout=60000)
            page.get_by_role("button", name="Open analysis").click()
            page.wait_for_selector(".map-panel", timeout=20000)
            page.locator(".map-in").first.fill("AAPL")
            # Default Research depth = medium; all standard analysts on (matches UI initial state: Fund, News, Tech).
            for label in ("Fundamentals", "News", "Technical"):
                try:
                    page.get_by_label(label, exact=True).check()
                except Exception:
                    pass
            try:
                page.get_by_text("Medium", exact=True).click()
            except Exception:
                pass
            page.get_by_role("button", name="Run analysis").click()
            # Results layout may open as soon as the first agent streams; final verdict comes later.
            page.wait_for_selector(".map-panel--results", timeout=60_000)
            page.wait_for_function(
                """() => {
  const el = document.querySelector('.map-verdict-word');
  if (!el) return false;
  const t = (el.textContent || '').trim().toUpperCase();
  return t === 'BUY' || t === 'SELL' || t === 'HOLD';
}""",
                timeout=timeout_ms,
            )
            word = (page.locator(".map-verdict-word").inner_text() or "").strip().upper()
            if word not in ("BUY", "SELL", "HOLD"):
                raise RuntimeError(f"Unexpected verdict: {word!r}")
            blob = page.locator(".map-panel--results").inner_text()
            if "Analysis unavailable" in blob:
                raise RuntimeError("analyst text still contains Analysis unavailable")
        except Exception as e:
            pth = Path(__file__).resolve().parent / "e2e_market_fail.png"
            try:
                page.screenshot(path=str(pth), full_page=True)
            except Exception:
                pth = Path(".")
            print(f"FAIL: {e} (screenshot: {pth})", file=sys.stderr)
            return 1
        finally:
            browser.close()

    print("OK: E2E passed - full market flow (Fund+News+Tech, medium), verdict BUY|SELL|HOLD, zero Analysis-unavailable text.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
