"""Baseline — create all SQLModel tables (idempotent if already created by init_db).

Revision ID: 0001
Revises:
Create Date: 2026-02-10

"""

from typing import Sequence, Union

import models  # noqa: F401 — register models on SQLModel.metadata
from alembic import op
from sqlmodel import SQLModel

# revision identifiers, used by Alembic.
revision: str = "0001"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    SQLModel.metadata.create_all(bind=bind)


def downgrade() -> None:
    bind = op.get_bind()
    SQLModel.metadata.drop_all(bind=bind)
