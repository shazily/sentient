"""Role-based access for Setup (models, sources, system) when USER_AUTH_ENABLED."""

from __future__ import annotations

import os
from fastapi import Depends, Header, HTTPException, Request

from models import User
from security.admin_auth import assert_setup_authenticated, has_operator_or_legacy_admin_header
from security.user_auth import (
    assert_admin_request_from_trusted_network,
    get_optional_user,
    user_auth_enabled,
    verify_operator_session_token,
)


def _legacy_admin_matches(x_admin_token: str | None) -> bool:
    exp = (os.getenv("ADMIN_TOKEN") or "").strip()
    return bool(exp) and (x_admin_token or "").strip() == exp


def user_is_paid_tier(user: User | None) -> bool:
    if not user:
        return False
    return (user.subscription_tier or "").strip().lower() in ("paid", "premium")


async def require_setup_reader(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    x_operator_token: str | None = Header(default=None, alias="x-operator-token"),
    user: User | None = Depends(get_optional_user),
) -> None:
    """When user auth is on, Setup overview/audit requires sign-in or instance credentials. Open when user auth is off."""
    if not user_auth_enabled():
        return
    assert_admin_request_from_trusted_network(request)
    if verify_operator_session_token(x_operator_token):
        return
    if _legacy_admin_matches(x_admin_token):
        return
    if user:
        return
    raise HTTPException(status_code=401, detail="Sign in to view Setup, or use operator / admin credentials")


async def require_setup_models_tier(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    x_operator_token: str | None = Header(default=None, alias="x-operator-token"),
    user: User | None = Depends(get_optional_user),
) -> None:
    """Models tab + provider mutations: instance owner, app admin user, or paid (premium) user when user auth is on."""
    if not user_auth_enabled():
        assert_setup_authenticated(request, x_admin_token, x_operator_token)
        return
    assert_admin_request_from_trusted_network(request)
    if verify_operator_session_token(x_operator_token):
        return
    if _legacy_admin_matches(x_admin_token):
        return
    if user and (user.is_admin or user_is_paid_tier(user)):
        return
    raise HTTPException(status_code=403, detail="Models and providers require a premium account, admin account, or operator access")


async def require_instance_owner(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    x_operator_token: str | None = Header(default=None, alias="x-operator-token"),
    user: User | None = Depends(get_optional_user),
) -> None:
    """System tab destructive actions, access requests, user provisioning: operator, legacy admin token, or app admin user."""
    if not user_auth_enabled():
        assert_setup_authenticated(request, x_admin_token, x_operator_token)
        return
    assert_admin_request_from_trusted_network(request)
    if has_operator_or_legacy_admin_header(request, x_admin_token, x_operator_token):
        assert_setup_authenticated(request, x_admin_token, x_operator_token)
        return
    if user and user.is_admin:
        return
    raise HTTPException(status_code=403, detail="This action requires an administrator account or operator credentials")
