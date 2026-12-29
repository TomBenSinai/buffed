"""Exercise library, places and workout logging."""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "exercise",
        sa.Column("id", sa.String(80), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("log_type", sa.String(12), nullable=False),
        sa.Column("category", sa.String(30), nullable=False),
        sa.Column("equipment", sa.String(30), nullable=False),
        sa.Column("level", sa.String(20)),
        sa.Column("compound", sa.Boolean, nullable=False),
        sa.Column("primary_muscles", sa.JSON, nullable=False),
        sa.Column("secondary_muscles", sa.JSON, nullable=False),
        sa.Column("instructions", sa.JSON, nullable=False),
        sa.Column("common", sa.Boolean, nullable=False),
        sa.Column("source", sa.String(30), nullable=False),
        sa.Column("archived_at", sa.DateTime),
    )
    op.create_table(
        "location",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(40), nullable=False),
        sa.Column("position", sa.Integer, nullable=False),
        sa.Column("archived_at", sa.DateTime),
    )
    op.create_table(
        "location_equipment",
        sa.Column(
            "location_id",
            sa.String(36),
            sa.ForeignKey("location.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("equipment", sa.String(30), primary_key=True),
        sa.Column("min_kg", sa.Float),
        sa.Column("step_kg", sa.Float),
        sa.Column("max_kg", sa.Float),
    )
    op.create_table(
        "workout",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("title", sa.String(80), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("location_id", sa.String(36), sa.ForeignKey("location.id")),
        sa.Column("source", sa.String(12), nullable=False),
        sa.Column("started_at", sa.DateTime),
        sa.Column("finished_at", sa.DateTime),
        sa.Column("rating", sa.Integer),
        sa.Column("notes", sa.Text),
        sa.Column("external_source", sa.String(30)),
        sa.Column("external_id", sa.String(80)),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("updated_at", sa.DateTime, nullable=False),
    )
    op.create_index("ix_workout_status_started", "workout", ["status", "started_at"])
    op.create_table(
        "workout_exercise",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "workout_id",
            sa.String(36),
            sa.ForeignKey("workout.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("exercise_id", sa.String(80), sa.ForeignKey("exercise.id"), nullable=False),
        sa.Column("position", sa.Integer, nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("replaced_by", sa.String(36)),
        sa.Column("block", sa.Integer),
        sa.Column("target_sets", sa.Integer, nullable=False),
        sa.Column("rep_min", sa.Integer),
        sa.Column("rep_max", sa.Integer),
        sa.Column("target_seconds", sa.Integer),
        sa.Column("target_distance_m", sa.Integer),
        sa.Column("target_weight_kg", sa.Float),
        sa.Column("rest_seconds", sa.Integer, nullable=False),
        sa.Column("rating", sa.Integer),
        sa.Column("note", sa.Text),
    )
    op.create_index("ix_workout_exercise_workout", "workout_exercise", ["workout_id", "position"])
    op.create_index("ix_workout_exercise_exercise_id", "workout_exercise", ["exercise_id"])
    op.create_table(
        "set_log",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "workout_exercise_id",
            sa.String(36),
            sa.ForeignKey("workout_exercise.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("warmup", sa.Boolean, nullable=False),
        sa.Column("weight_kg", sa.Float),
        sa.Column("reps", sa.Integer),
        sa.Column("seconds", sa.Integer),
        sa.Column("distance_m", sa.Integer),
        sa.Column("reps_left", sa.Integer),
        sa.Column("completed_at", sa.DateTime, nullable=False),
        sa.Column("deleted", sa.Boolean, nullable=False),
    )
    op.create_index("ix_set_log_workout_exercise_id", "set_log", ["workout_exercise_id"])


def downgrade():
    for table in (
        "set_log",
        "workout_exercise",
        "workout",
        "location_equipment",
        "location",
        "exercise",
    ):
        op.drop_table(table)
