"""Persist the claim and the possible billing boundary."""
from alembic import op
import sqlalchemy as sa

revision = "20261219_0020"
down_revision = "20261214_0019"
branch_labels = depends_on = None


def upgrade():
    op.add_column("jobs", sa.Column("lease_id", sa.String(40)))
    op.add_column("jobs", sa.Column("lease_until", sa.DateTime(timezone=True)))
    op.add_column("jobs", sa.Column("paid_started", sa.Boolean()))


def downgrade():
    for name in ("paid_started","lease_until","lease_id"):
        op.drop_column("jobs",name)

