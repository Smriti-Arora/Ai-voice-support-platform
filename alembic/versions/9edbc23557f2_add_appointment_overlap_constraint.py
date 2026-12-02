"""add appointment overlap constraint

Revision ID: 9edbc23557f2
Revises: b298b2dd2f83
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "9edbc23557f2"
down_revision: Union[str, Sequence[str], None] = "b298b2dd2f83"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "appointments",
        sa.Column("appointment_end", sa.DateTime(timezone=True), nullable=True),
    )

    # Populate end time for existing appointments.
    op.execute("""
        UPDATE appointments
        SET appointment_end =
            appointment_at + (duration_minutes * INTERVAL '1 minute')
    """)

    op.alter_column(
        "appointments",
        "appointment_end",
        nullable=False,
    )

    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")

    op.execute("""
        ALTER TABLE appointments
        ADD CONSTRAINT exclude_overlapping_doctor_appointments
        EXCLUDE USING gist (
            doctor_id WITH =,
            tstzrange(appointment_at, appointment_end, '[)') WITH &&
        )
        WHERE (
            doctor_id IS NOT NULL
            AND status <> 'cancelled'
        )
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE appointments
        DROP CONSTRAINT IF EXISTS
        exclude_overlapping_doctor_appointments
    """)

    op.drop_column("appointments", "appointment_end")