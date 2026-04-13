from __future__ import annotations

import json
from sqlmodel.ext.asyncio.session import AsyncSession

from models import AuditEvent


def audit_event(
    session: AsyncSession,
    entity_type: str,
    action: str,
    message: str,
    entity_id: str | None = None,
    metadata: dict | None = None,
) -> None:
    session.add(
        AuditEvent(
            entity_type=entity_type,
            entity_id=entity_id,
            action=action,
            message=message,
            metadata_json=json.dumps(metadata or {}),
        )
    )
