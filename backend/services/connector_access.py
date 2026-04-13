"""Connector visibility and paywall rules when USER_AUTH_ENABLED=1."""

from __future__ import annotations

import os

from fastapi import HTTPException
from sqlalchemy import func
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from models import Connector, User
from security.user_auth import admin_token_valid, user_auth_enabled, verify_operator_session_token


def free_user_rss_max() -> int:
    try:
        return max(1, min(int(os.getenv("FREE_USER_RSS_CONNECTOR_MAX", "5")), 50))
    except ValueError:
        return 5


def paid_connector_types() -> set[str]:
    raw = os.getenv(
        "PAID_USER_CONNECTOR_TYPES",
        "rest,scraper,opendata,upload,n8n_rss,n8n_rest",
    )
    return {x.strip().lower() for x in raw.split(",") if x.strip()}


def connector_row_visible(c: Connector, admin: bool, user: User | None) -> bool:
    if not user_auth_enabled():
        return True
    if admin:
        return True
    if not c.owner_user_id:
        return True
    if user and c.owner_user_id == user.id:
        return True
    return False


def user_may_mutate_connector(c: Connector, admin: bool, user: User | None) -> bool:
    if admin:
        return True
    if not user_auth_enabled():
        return True
    if not user:
        return False
    if not c.owner_user_id:
        return False
    return c.owner_user_id == user.id


async def count_owned_connectors(session: AsyncSession, user_id: str) -> int:
    n = (await session.exec(select(func.count(Connector.id)).where(Connector.owner_user_id == user_id))).one()
    return int(n)


def assert_user_may_create_connector(user: User, connector_type: str) -> None:
    paid = (user.subscription_tier or "").strip().lower() == "paid"
    ct = (connector_type or "").strip().lower()
    if paid:
        if ct == "upload":
            raise HTTPException(
                status_code=403,
                detail="Upload connectors are provisioned by the operator, not self-service.",
            )
        allowed = paid_connector_types()
        if ct != "rss" and ct not in allowed:
            raise HTTPException(
                status_code=402,
                detail="This connector type is not enabled on your plan.",
            )
        return
    if ct != "rss":
        raise HTTPException(
            status_code=402,
            detail="Free accounts may only add RSS feeds. Paid plans unlock REST, scraper, and other source types.",
        )


async def assert_user_under_rss_cap(session: AsyncSession, user: User) -> None:
    paid = (user.subscription_tier or "").strip().lower() == "paid"
    if paid:
        return
    n = await count_owned_connectors(session, user.id)
    if n >= free_user_rss_max():
        raise HTTPException(
            status_code=402,
            detail=f"Free accounts are limited to {free_user_rss_max()} RSS source(s). Upgrade or remove a source.",
        )


def admin_from_header(
    x_admin_token: str | None,
    x_operator_token: str | None = None,
    user: User | None = None,
) -> bool:
    """True if operator JWT, legacy admin token, app admin user, or paid-tier user (when user auth is on)."""
    if verify_operator_session_token(x_operator_token):
        return True
    if user_auth_enabled():
        exp = (os.getenv("ADMIN_TOKEN") or "").strip()
        if bool(exp) and (x_admin_token or "").strip() == exp:
            return True
        if user:
            if user.is_admin:
                return True
            if (user.subscription_tier or "").strip().lower() in ("paid", "premium"):
                return True
        return False
    return admin_token_valid(x_admin_token)
