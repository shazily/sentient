"""Public blog: published posts (read-only). Comments are handled by Utterances on the web client."""

from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import BlogPost

router = APIRouter(prefix="/api/blog", tags=["blog"])

_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


@router.get("/posts")
async def list_published_posts(session: AsyncSession = Depends(get_session)) -> list[dict[str, Any]]:
    order_col = func.coalesce(col(BlogPost.published_at), col(BlogPost.created_at))
    stmt = select(BlogPost).where(BlogPost.published == True).order_by(order_col.desc())
    rows = (await session.exec(stmt)).all()
    return [
        {
            "slug": r.slug,
            "title": r.title,
            "excerpt": r.excerpt or "",
            "published_at": (r.published_at or r.created_at).isoformat() + "Z",
        }
        for r in rows
    ]


@router.get("/posts/{slug}")
async def get_post(slug: str, session: AsyncSession = Depends(get_session)) -> dict[str, Any]:
    slug = slug.strip().lower()
    if not _SLUG_RE.match(slug):
        raise HTTPException(status_code=404, detail="Not found")
    post = (await session.exec(select(BlogPost).where(BlogPost.slug == slug, BlogPost.published == True))).first()
    if not post:
        raise HTTPException(status_code=404, detail="Not found")
    return {
        "slug": post.slug,
        "title": post.title,
        "excerpt": post.excerpt or "",
        "body_md": post.body_md or "",
        "published_at": (post.published_at or post.created_at).isoformat() + "Z",
    }
