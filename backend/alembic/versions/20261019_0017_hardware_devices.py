"""Add revocable hardware devices, durable recordings and quota buckets.

Revision ID: 20261019_0017
Revises: 20260926_0016
"""
from alembic import op
import sqlalchemy as sa

revision = "20261019_0017"
down_revision = "20260926_0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("hardware_devices",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column("credential_hash", sa.String(64), nullable=False),
        sa.Column("pair_code_hash", sa.String(64), unique=True),
        sa.Column("pair_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE")),
        sa.Column("bound_at", sa.DateTime(timezone=True)),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False))
    op.create_index("ix_hardware_devices_user_id", "hardware_devices", ["user_id"])
    op.create_table("hardware_recordings",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("device_id", sa.String(36), sa.ForeignKey("hardware_devices.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("recording_id", sa.String(36), nullable=False),
        sa.Column("source_hash", sa.String(64), nullable=False),
        sa.Column("audio_hash", sa.String(64), nullable=False),
        sa.Column("audio_path", sa.String(512), nullable=False),
        sa.Column("captured_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("timezone", sa.String(64), nullable=False),
        sa.Column("state", sa.String(24), nullable=False),
        sa.Column("entry_id", sa.String(36), sa.ForeignKey("diary_entries.id", ondelete="SET NULL")),
        sa.Column("error", sa.String(64)),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("device_id", "recording_id", name="uq_hardware_recording"))
    op.create_index("ix_hardware_recordings_device_id", "hardware_recordings", ["device_id"])
    op.create_index("ix_hardware_recordings_user_id", "hardware_recordings", ["user_id"])
    op.create_table("hardware_limits",
        sa.Column("key", sa.String(128), primary_key=True),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False))
    op.create_index("ix_hardware_limits_expires_at", "hardware_limits", ["expires_at"])


def downgrade() -> None:
    # Data-preserving rollback: deploy HARDWARE_ENABLED=false / previous code.
    # Never silently destroy device ownership or pending private recordings.
    raise RuntimeError("Hardware downgrade is intentionally non-destructive; disable the feature and retain its tables")
