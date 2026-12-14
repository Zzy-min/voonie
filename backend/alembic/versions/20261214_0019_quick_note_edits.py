"""Persist user-edited quick note titles and revision numbers."""
from alembic import op
import sqlalchemy as sa

revision = "20261214_0019"
down_revision = "20261214_0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("diary_entries", sa.Column("title", sa.String(80), nullable=True))
    op.add_column("diary_entries", sa.Column("edit_version", sa.Integer(), server_default="0", nullable=False))


def downgrade() -> None:
    op.drop_column("diary_entries", "edit_version")
    op.drop_column("diary_entries", "title")
