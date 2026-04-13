"""Baseline — schema is created by SQLModel.metadata.create_all at app startup.

Use `alembic stamp head` after first boot if you rely on Alembic for revision tracking.

Revision ID: 0001
Revises:
Create Date: 2026-02-10

"""

from typing import Sequence, Union

# revision identifiers, used by Alembic.
revision: str = "0001"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
