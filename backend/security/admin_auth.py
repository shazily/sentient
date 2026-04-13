from __future__ import annotations

import os

from fastapi import Header, HTTPException, Request

from security.user_auth import (
    assert_admin_request_from_trusted_network,
    operator_login_configured,
    verify_operator_session_token,
)


def has_operator_or_legacy_admin_header(
    request: Request,
    x_admin_token: str | None,
    x_operator_token: str | None,
) -> bool:
    """True when operator JWT or matching legacy ADMIN_TOKEN is present (not end-user JWT alone)."""
    assert_admin_request_from_trusted_network(request)
    if verify_operator_session_token(x_operator_token):
        return True
    expected = (os.getenv("ADMIN_TOKEN") or "").strip()
    return bool(expected) and (x_admin_token or "").strip() == expected


def assert_setup_authenticated(
    request: Request,
    x_admin_token: str | None,
    x_operator_token: str | None,
) -> None:
    """Use this when calling from route code. For FastAPI Depends, use ``require_admin``."""
    assert_admin_request_from_trusted_network(request)
    if verify_operator_session_token(x_operator_token):
        return
    expected = (os.getenv("ADMIN_TOKEN") or "").strip()
    if expected:
        if (x_admin_token or "").strip() == expected:
            return
        raise HTTPException(status_code=403, detail="Setup authentication required")
    if operator_login_configured():
        raise HTTPException(status_code=403, detail="Setup authentication required")
    return


def require_admin(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="x-admin-token"),
    x_operator_token: str | None = Header(default=None, alias="x-operator-token"),
) -> None:
    """FastAPI dependency — injects headers. Do not call as ``require_admin(req, tok)`` from Python; use ``assert_setup_authenticated``."""
    assert_setup_authenticated(request, x_admin_token, x_operator_token)
