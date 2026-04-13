"""Instance owner: create and publish blog posts."""

from __future__ import annotations

import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import BlogPost, now_utc
from security.setup_rbac import require_instance_owner

router = APIRouter(prefix="/api/admin/blog", tags=["admin-blog"])

_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def _normalize_slug(raw: str) -> str:
    s = raw.strip().lower().replace("_", "-")
    if not _SLUG_RE.match(s):
        raise HTTPException(status_code=400, detail="Slug must be lowercase letters, numbers, and hyphens only")
    return s


class PostCreate(BaseModel):
    slug: str = Field(min_length=2, max_length=160)
    title: str = Field(min_length=1, max_length=300)
    excerpt: str = Field(default="", max_length=2000)
    body_md: str = Field(default="", max_length=600_000)
    published: bool = False


class PostPatch(BaseModel):
    title: Optional[str] = Field(default=None, max_length=300)
    excerpt: Optional[str] = Field(default=None, max_length=2000)
    body_md: Optional[str] = None
    published: Optional[bool] = None


@router.get("/posts")
async def admin_list_posts(
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
) -> list[dict[str, Any]]:
    rows = (await session.exec(select(BlogPost).order_by(desc(BlogPost.updated_at)))).all()
    return [
        {
            "id": r.id,
            "slug": r.slug,
            "title": r.title,
            "excerpt": r.excerpt or "",
            "published": r.published,
            "published_at": r.published_at.isoformat() + "Z" if r.published_at else None,
            "updated_at": r.updated_at.isoformat() + "Z",
        }
        for r in rows
    ]


@router.post("/posts")
async def admin_create_post(
    payload: PostCreate,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
) -> dict[str, Any]:
    slug = _normalize_slug(payload.slug)
    dup = (await session.exec(select(BlogPost).where(BlogPost.slug == slug))).first()
    if dup:
        raise HTTPException(status_code=409, detail="Slug already exists")
    row = BlogPost(
        slug=slug,
        title=payload.title.strip()[:300],
        excerpt=(payload.excerpt or "").strip()[:2000],
        body_md=payload.body_md or "",
        published=payload.published,
        published_at=now_utc() if payload.published else None,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return {"id": row.id, "slug": row.slug}


@router.patch("/posts/{post_id}")
async def admin_patch_post(
    post_id: str,
    payload: PostPatch,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
) -> dict[str, Any]:
    row = await session.get(BlogPost, post_id)
    if not row:
        raise HTTPException(status_code=404, detail="Post not found")
    if payload.title is not None:
        row.title = payload.title.strip()[:300]
    if payload.excerpt is not None:
        row.excerpt = payload.excerpt.strip()[:2000]
    if payload.body_md is not None:
        row.body_md = payload.body_md
    if payload.published is not None:
        row.published = payload.published
        if payload.published and row.published_at is None:
            row.published_at = now_utc()
        if not payload.published:
            row.published_at = None
    row.updated_at = now_utc()
    session.add(row)
    await session.commit()
    return {"ok": True, "slug": row.slug}


@router.delete("/posts/{post_id}")
async def admin_delete_post(
    post_id: str,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_instance_owner),
) -> dict[str, bool]:
    row = await session.get(BlogPost, post_id)
    if not row:
        raise HTTPException(status_code=404, detail="Post not found")
    await session.delete(row)
    await session.commit()
    return {"ok": True}
