
from psycopg_pool import ConnectionPool
from langgraph.checkpoint.postgres import PostgresSaver

from app.core.config import settings


def get_postgres_connection_string() -> str:
    database_url = settings.DATABASE_URL

    return database_url.replace(
        "postgresql+psycopg://",
        "postgresql://",
        1,
    )


connection_pool = ConnectionPool(
    conninfo=get_postgres_connection_string(),
    min_size=1,
    max_size=5,
    kwargs={
        "autocommit": True,
        "prepare_threshold": 0,
    },
    open=False,
)

checkpointer = PostgresSaver(connection_pool)
