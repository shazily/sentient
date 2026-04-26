from collections.abc import AsyncGenerator
import asyncio
import logging
import os
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlmodel import SQLModel, select
from sqlmodel.ext.asyncio.session import AsyncSession

from models import AnalysisFramework, BlogPost, now_utc

# May be empty until startup validation runs; use a syntactically valid placeholder for engine creation only.
DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
_engine_url = DATABASE_URL or "postgresql+asyncpg://sentient:sentient_dev@127.0.0.1:5432/sentient"
engine = create_async_engine(_engine_url, echo=False, future=True)

_log = logging.getLogger(__name__)


def _run_alembic_upgrade_sync() -> None:
    """Apply Alembic revisions to head (sync). Uses DATABASE_URL from the environment."""
    from alembic import command
    from alembic.config import Config

    root = Path(__file__).resolve().parent
    ini_path = root / "alembic.ini"
    if not ini_path.is_file():
        _log.warning("alembic.ini missing at %s — skipping Alembic upgrade", ini_path)
        return
    cfg = Config(str(ini_path))
    try:
        command.upgrade(cfg, "head")
    except Exception as exc:
        _log.exception("Alembic upgrade to head failed: %s", exc)
        raise


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSession(engine) as session:
        yield session


_GENERAL_PROMPT = (
    "You are a classification assistant. Identify the main topic, sentiment, and key entities in the text. "
    "When asked for structured output, respond with valid JSON only."
)

_BPM6_PROMPT = (
    "Classify economic statistics using BPM6 balance-of-payments concepts. "
    "When asked for structured output, respond with valid JSON only, using BPM6-relevant codes where applicable."
)


async def _seed_builtin_frameworks(session: AsyncSession) -> None:
    existing = (await session.exec(select(AnalysisFramework).where(AnalysisFramework.is_builtin == True))).all()
    names = {f.name for f in existing}
    added = False
    if "general" not in names:
        session.add(
            AnalysisFramework(
                name="general",
                description="General-purpose topic, sentiment, and entities.",
                system_prompt=_GENERAL_PROMPT,
                is_active=True,
                is_builtin=True,
            )
        )
        added = True
    if "bpm6" not in names:
        session.add(
            AnalysisFramework(
                name="bpm6",
                description="BPM6-oriented classification for external sector statistics.",
                system_prompt=_BPM6_PROMPT,
                is_active=False,
                is_builtin=True,
            )
        )
        added = True
    if added:
        await session.commit()


async def _seed_welcome_blog(session: AsyncSession) -> None:
    """One flagship post so /blog is useful on first boot."""
    from pathlib import Path

    from sqlmodel import col, select

    slug = "introducing-sentient"
    existing = (await session.exec(select(BlogPost).where(col(BlogPost.slug) == slug))).first()
    if existing:
        return
    md_path = Path(__file__).resolve().parent / "seed_data" / "welcome_post.md"
    body = "# SENTIENT\n\n_(Seed file missing — add backend/seed_data/welcome_post.md.)_\n"
    if md_path.is_file():
        body = md_path.read_text(encoding="utf-8")
    session.add(
        BlogPost(
            slug=slug,
            title="Introducing SENTIENT — grounded research on your sources",
            excerpt=(
                "What the platform is for, who it serves, core features, roadmap themes, and how it differs from generic AI chat."
            ),
            body_md=body,
            published=True,
            published_at=now_utc(),
        )
    )
    await session.commit()


async def _seed_admin_user(session: AsyncSession) -> None:
    """Optional first admin when USER_AUTH_ENABLED and MVP_SEED_ADMIN_PASSWORD are set (see .env.example)."""
    import os
    import re

    from sqlmodel import col, select

    from models import User
    from security.user_auth import hash_password, user_auth_enabled

    if not user_auth_enabled():
        return
    raw_pw = (os.getenv("MVP_SEED_ADMIN_PASSWORD") or "").strip()
    if not raw_pw:
        return
    email = (os.getenv("MVP_SEED_ADMIN_EMAIL") or "admin@mvp.local").strip().lower()
    email_re = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    if not email_re.match(email):
        return
    local_name = email.split("@", 1)[0].strip().lower()
    if local_name != "admin":
        return
    rotate = (os.getenv("MVP_SEED_ADMIN_ROTATE_PASSWORD") or "").strip().lower() in ("1", "true", "yes", "on")
    existing = (await session.exec(select(User).where(col(User.email) == email))).first()
    if not existing:
        session.add(
            User(
                email=email,
                username="admin",
                password_hash=hash_password(raw_pw),
                is_admin=True,
                subscription_tier="premium",
                premium_expires_at=None,
            )
        )
        await session.commit()
        return
    changed = False
    if rotate:
        existing.password_hash = hash_password(raw_pw)
        changed = True
    if not existing.is_admin:
        existing.is_admin = True
        changed = True
    if (existing.username or "").strip().lower() != "admin":
        existing.username = "admin"
        changed = True
    if (existing.subscription_tier or "").strip().lower() != "premium":
        existing.subscription_tier = "premium"
        changed = True
    if existing.premium_expires_at is not None:
        existing.premium_expires_at = None
        changed = True
    if changed:
        session.add(existing)
        await session.commit()


async def init_db() -> None:
    await asyncio.to_thread(_run_alembic_upgrade_sync)
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)
        await conn.execute(
            text("ALTER TABLE IF EXISTS llmproviderconfig ADD COLUMN IF NOT EXISTS last_model_sync_at TIMESTAMP")
        )
        await conn.execute(
            text("ALTER TABLE IF EXISTS connector ADD COLUMN IF NOT EXISTS retention_days INTEGER NOT NULL DEFAULT 30")
        )
        await conn.execute(
            text("ALTER TABLE IF EXISTS chatmessage ADD COLUMN IF NOT EXISTS token_usage INTEGER NOT NULL DEFAULT 0")
        )
        await conn.execute(
            text("ALTER TABLE IF EXISTS chatmessage ADD COLUMN IF NOT EXISTS latency_ms INTEGER NOT NULL DEFAULT 0")
        )
        await conn.execute(text("ALTER TABLE IF EXISTS connector ADD COLUMN IF NOT EXISTS owner_user_id VARCHAR"))
        await conn.execute(
            text('ALTER TABLE IF EXISTS "user" ADD COLUMN IF NOT EXISTS preferred_chat_model VARCHAR')
        )
        await conn.execute(
            text('ALTER TABLE IF EXISTS "user" ADD COLUMN IF NOT EXISTS username VARCHAR')
        )
        await conn.execute(
            text('ALTER TABLE IF EXISTS "user" ADD COLUMN IF NOT EXISTS first_name VARCHAR DEFAULT \'\'')
        )
        await conn.execute(
            text('ALTER TABLE IF EXISTS "user" ADD COLUMN IF NOT EXISTS last_name VARCHAR DEFAULT \'\'')
        )
        await conn.execute(
            text('ALTER TABLE IF EXISTS "user" ADD COLUMN IF NOT EXISTS organization VARCHAR DEFAULT \'\'')
        )
        await conn.execute(
            text('ALTER TABLE IF EXISTS "user" ADD COLUMN IF NOT EXISTS premium_expires_at TIMESTAMP')
        )
        await conn.execute(
            text(
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_user_username_unique "
                "ON \"user\" (lower(username)) "
                "WHERE coalesce(username, '') <> ''"
            )
        )
        await conn.execute(text("ALTER TABLE IF EXISTS access_request ADD COLUMN IF NOT EXISTS first_name VARCHAR DEFAULT ''"))
        await conn.execute(text("ALTER TABLE IF EXISTS access_request ADD COLUMN IF NOT EXISTS last_name VARCHAR DEFAULT ''"))
        await conn.execute(text("ALTER TABLE IF EXISTS access_request ADD COLUMN IF NOT EXISTS organization VARCHAR DEFAULT ''"))
        await conn.execute(text("ALTER TABLE IF EXISTS access_request ADD COLUMN IF NOT EXISTS hear_about_us VARCHAR DEFAULT ''"))
        await conn.execute(text("ALTER TABLE IF EXISTS access_request ADD COLUMN IF NOT EXISTS use_case VARCHAR DEFAULT ''"))
        await conn.execute(text("ALTER TABLE IF EXISTS chatsession ADD COLUMN IF NOT EXISTS owner_user_id VARCHAR"))
        await conn.execute(text("ALTER TABLE IF EXISTS chatsession ADD COLUMN IF NOT EXISTS anon_scope VARCHAR"))
        await conn.execute(
            text('ALTER TABLE IF EXISTS "user" ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE')
        )
        await conn.execute(
            text("UPDATE \"user\" SET subscription_tier = 'premium' WHERE lower(coalesce(subscription_tier, '')) = 'paid'")
        )
        await conn.execute(
            text(
                "UPDATE \"user\" SET username = 'admin' "
                "WHERE split_part(lower(coalesce(email, '')), '@', 1) = 'admin'"
            )
        )
        await conn.execute(
            text(
                "UPDATE \"user\" u "
                "SET username = split_part(lower(coalesce(email, '')), '@', 1) "
                "WHERE coalesce(u.username, '') = '' "
                "AND split_part(lower(coalesce(u.email, '')), '@', 1) <> 'admin' "
                "AND NOT EXISTS ("
                "  SELECT 1 FROM \"user\" x "
                "  WHERE lower(coalesce(x.username, '')) = split_part(lower(coalesce(u.email, '')), '@', 1)"
                ")"
            )
        )
        await conn.execute(
            text(
                "UPDATE \"user\" SET premium_expires_at = (CURRENT_TIMESTAMP + INTERVAL '30 days') "
                "WHERE lower(coalesce(subscription_tier, '')) = 'premium' "
                "AND premium_expires_at IS NULL "
                "AND split_part(lower(coalesce(email, '')), '@', 1) <> 'admin'"
            )
        )
        await conn.execute(
            text(
                "UPDATE \"user\" SET premium_expires_at = NULL, subscription_tier = 'premium', is_admin = TRUE "
                "WHERE lower(coalesce(username, '')) = 'admin' "
                "OR split_part(lower(coalesce(email, '')), '@', 1) = 'admin'"
            )
        )
        await conn.execute(
            text(
                "ALTER TABLE IF EXISTS signal ADD COLUMN IF NOT EXISTS analysis_metadata TEXT NOT NULL DEFAULT '{}'"
            )
        )
    async with AsyncSession(engine) as session:
        await _seed_builtin_frameworks(session)
        await _seed_admin_user(session)
        await _seed_welcome_blog(session)
