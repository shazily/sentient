from __future__ import annotations

from playwright.async_api import async_playwright


async def fetch_scraper(endpoint: str, scraper_config: dict) -> list[dict]:
    title_sel = scraper_config.get("title_selector", "h1, h2, h3")
    body_sel = scraper_config.get("body_selector", "p")
    url_sel = scraper_config.get("url_selector")
    items: list[dict] = []

    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page()
        await page.goto(endpoint, timeout=45000)
        titles = await page.locator(title_sel).all_text_contents()
        bodies = await page.locator(body_sel).all_text_contents()
        for idx, title in enumerate(titles[:20]):
            body = bodies[idx] if idx < len(bodies) else ""
            items.append({"title": title.strip(), "body": body.strip(), "url": endpoint if not url_sel else None})
        await browser.close()
    return items
