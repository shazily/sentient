from __future__ import annotations

import os

from sqlalchemy.engine import Engine
from sqlmodel import Session, create_engine

_engine: Engine | None = None


def sync_engine() -> Engine:
    global _engine
    if _engine is None:
        url = os.environ["DATABASE_URL"]
        if "+asyncpg" in url:
            url = url.replace("+asyncpg", "+psycopg2", 1)
        _engine = create_engine(url, pool_pre_ping=True)
    return _engine


def sync_session() -> Session:
    return Session(sync_engine())
