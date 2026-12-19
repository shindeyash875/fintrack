"""Persist private advisor conversation turns."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "a2b3c4d5e6f7"
down_revision = "f1a2b3c4d5e6"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "advisor_turns",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("response", JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_advisor_turns_user_created", "advisor_turns", ["user_id", "created_at"])
    op.create_index(
        "ix_advisor_turns_question_search", "advisor_turns",
        [sa.text("to_tsvector('simple', question)")], postgresql_using="gin",
    )


def downgrade():
    op.drop_table("advisor_turns")
