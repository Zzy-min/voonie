"""Persist device quotas across guest-account merges."""
from alembic import op
import sqlalchemy as sa

revision = "20261214_0018"
down_revision = "20261019_0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "guest_device_quotas",
        sa.Column("device_id", sa.String(255), primary_key=True),
        sa.Column("used_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    raise RuntimeError("Retain guest quota history and roll back application code only.")
