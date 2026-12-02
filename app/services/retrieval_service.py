
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.knowledge_document import KnowledgeDocument
from app.services.embedding_service import generate_embedding


def search_knowledge(
    db: Session,
    query: str,
    limit: int = 5,
) -> list[dict]:
    """Retrieve the most semantically relevant knowledge chunks."""
    if not query or not query.strip():
        raise ValueError("Search query cannot be empty")

    if limit < 1 or limit > 20:
        raise ValueError("limit must be between 1 and 20")

    query_embedding = generate_embedding(query)

    distance = KnowledgeDocument.embedding.cosine_distance(
        query_embedding
    )

    statement = (
        select(KnowledgeDocument, distance.label("distance"))
        .where(KnowledgeDocument.embedding.is_not(None))
        .order_by(distance)
        .limit(limit)
    )

    results = db.execute(statement).all()

    return [
        {
            "id": str(document.id),
            "title": document.title,
            "content": document.content,
            "source": document.source,
            "chunk_index": document.chunk_index,
            "distance": float(distance_value),
        }
        for document, distance_value in results
    ]
