from __future__ import annotations

import asyncio
import logging
import os
import sys

from dotenv import load_dotenv

logger = logging.getLogger(__name__)
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

load_dotenv()

from database import init_db
from routes import (
    admin_access_requests,
    admin_blog,
    admin_frameworks,
    admin_providers,
    admin_system,
    admin_users,
    auth,
    blog,
    chat,
    connectors,
    market,
    signals,
    webhooks,
)
from services.vector_store import ensure_collection

app = FastAPI(title="SENTIENT MVP")

_frontend_urls = [x.strip() for x in (os.getenv("FRONTEND_URL") or "http://localhost:5174").split(",") if x.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_frontend_urls,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)

app.include_router(auth.router)
app.include_router(admin_providers.router)
app.include_router(admin_frameworks.router)
app.include_router(connectors.router)
app.include_router(market.router)
app.include_router(chat.router)
app.include_router(admin_system.router)
app.include_router(admin_access_requests.router)
app.include_router(admin_blog.router)
app.include_router(admin_users.router)
app.include_router(blog.router)
app.include_router(webhooks.router)
app.include_router(signals.router)

_auto_poll_task: asyncio.Task | None = None


def _auto_poll_env_on() -> bool:
    return (os.getenv("AUTO_POLL_ENABLED") or "").strip().lower() in ("1", "true", "yes", "on")


@app.on_event("startup")
async def validate_required_env() -> None:
    required = ["SECRET_KEY", "ENCRYPTION_KEY", "DATABASE_URL"]
    missing = [k for k in required if not (os.getenv(k) or "").strip()]
    if missing:
        print(f"FATAL: Missing required environment variables: {missing}", flush=True)
        print("Copy .env.example to .env and fill in the values.", flush=True)
        sys.exit(1)


@app.on_event("startup")
async def startup() -> None:
    global _auto_poll_task
    if not (os.getenv("ALPHA_VANTAGE_API_KEY") or "").strip():
        logger.warning(
            "ALPHA_VANTAGE_API_KEY is not set. Alpha Vantage REST templates and hosted market data calls are disabled "
            "until a key is configured."
        )
    await init_db()
    try:
        await ensure_collection()
    except Exception:
        pass
    if _auto_poll_env_on() and (_auto_poll_task is None or _auto_poll_task.done()):
        from services.auto_poll import run_forever

        _auto_poll_task = asyncio.create_task(run_forever())


@app.on_event("shutdown")
async def shutdown() -> None:
    from services.auto_poll import request_stop

    request_stop()
    t = _auto_poll_task
    if t and not t.done():
        t.cancel()
        try:
            await t
        except asyncio.CancelledError:
            pass
