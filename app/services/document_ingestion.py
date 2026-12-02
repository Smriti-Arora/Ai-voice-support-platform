
from sqlalchemy.orm import Session

from app.models.knowledge_document import KnowledgeDocument
from app.services.embedding_service import generate_embedding


def split_text_into_chunks(
    text: str,
    chunk_size: int = 800,
    chunk_overlap: int = 120,
) -> list[str]:
    """Split text into overlapping, non-empty chunks."""
    if chunk_size <= 0:
        raise ValueError("chunk_size must be greater than zero")

    if chunk_overlap < 0 or chunk_overlap >= chunk_size:
        raise ValueError(
            "chunk_overlap must be >= 0 and less than chunk_size"
        )

    if not text or not text.strip():
        return []

    text = " ".join(text.split())
    chunks = []
    start = 0

    while start < len(text):
        end = min(start + chunk_size, len(text))
        chunk = text[start:end].strip()

        if chunk:
            chunks.append(chunk)

        if end == len(text):
            break

        start = end - chunk_overlap

    return chunks


def ingest_document(
    db: Session,
    title: str,
    text: str,
    source: str | None = None,
) -> int:
    """Chunk a document, generate embeddings, and save them to PostgreSQL."""
    if not title or not title.strip():
        raise ValueError("Document title cannot be empty")

    chunks = split_text_into_chunks(text)

    if not chunks:
        raise ValueError("Document text cannot be empty")

    try:
        for index, chunk in enumerate(chunks):
            document_chunk = KnowledgeDocument(
                title=title.strip(),
                content=chunk,
                source=source,
                chunk_index=index,
                embedding=generate_embedding(chunk),
            )
            db.add(document_chunk)

        db.commit()
        return len(chunks)

    except Exception:
        db.rollback()
        raise
