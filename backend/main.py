from __future__ import annotations

import asyncio
import os

from dotenv import load_dotenv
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
    signals,
    webhooks,
)
from services.vector_store import ensure_collection

if not os.getenv("SECRET_KEY"):
    raise RuntimeError("SECRET_KEY is required")
if not os.getenv("ENCRYPTION_KEY"):
    raise RuntimeError("ENCRYPTION_KEY is required")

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
async def startup() -> None:
    global _auto_poll_task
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
