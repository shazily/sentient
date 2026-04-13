from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from database import get_session
from models import AnalysisFramework
from security.setup_rbac import require_setup_models_tier
from services.admin_audit import audit_event

router = APIRouter(prefix="/api/admin/frameworks", tags=["frameworks"])


class FrameworkIn(BaseModel):
    name: str
    description: str = ""
    system_prompt: str


@router.get("")
async def list_frameworks(session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    rows = (await session.exec(select(AnalysisFramework).order_by(AnalysisFramework.created_at))).all()
    return [r.model_dump() for r in rows]


@router.post("")
async def create_framework(
    payload: FrameworkIn, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)
):
    row = AnalysisFramework(
        name=payload.name.strip(),
        description=payload.description.strip(),
        system_prompt=payload.system_prompt.strip(),
        is_builtin=False,
        is_active=False,
    )
    session.add(row)
    await session.flush()
    audit_event(session, "framework", "create", f"Created framework {row.name}", entity_id=row.id, metadata={})
    await session.commit()
    await session.refresh(row)
    return row.model_dump()


@router.patch("/{framework_id}")
async def patch_framework(
    framework_id: str,
    payload: FrameworkIn,
    session: AsyncSession = Depends(get_session),
    _: None = Depends(require_setup_models_tier),
):
    row = await session.get(AnalysisFramework, framework_id)
    if not row:
        raise HTTPException(status_code=404, detail="Not found")
    if row.is_builtin:
        raise HTTPException(status_code=400, detail="Cannot edit built-in frameworks")
    row.name = payload.name.strip()
    row.description = payload.description.strip()
    row.system_prompt = payload.system_prompt.strip()
    session.add(row)
    audit_event(session, "framework", "update", f"Updated framework {row.name}", entity_id=row.id, metadata={})
    await session.commit()
    await session.refresh(row)
    return row.model_dump()


@router.delete("/{framework_id}")
async def delete_framework(framework_id: str, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    row = await session.get(AnalysisFramework, framework_id)
    if not row:
        raise HTTPException(status_code=404, detail="Not found")
    if row.is_builtin:
        raise HTTPException(status_code=400, detail="Cannot delete built-in frameworks")
    await session.delete(row)
    audit_event(session, "framework", "delete", "Deleted framework", entity_id=framework_id, metadata={})
    await session.commit()
    return {"ok": True}


@router.post("/{framework_id}/activate")
async def activate_framework(framework_id: str, session: AsyncSession = Depends(get_session), _: None = Depends(require_setup_models_tier)):
    row = await session.get(AnalysisFramework, framework_id)
    if not row:
        raise HTTPException(status_code=404, detail="Not found")
    others = (await session.exec(select(AnalysisFramework))).all()
    for o in others:
        o.is_active = o.id == framework_id
        session.add(o)
    audit_event(session, "framework", "activate", f"Activated framework {row.name}", entity_id=framework_id, metadata={})
    await session.commit()
    await session.refresh(row)
    return row.model_dump()
