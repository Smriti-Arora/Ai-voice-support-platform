import json
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.ticket import SupportTicket
from app.models.user import User
from app.schemas.user import UserCreate, UserResponse
from app.core.security import hash_password
from app.schemas.auth import LoginRequest, TokenResponse
from app.core.security import verify_password, create_access_token
from app.api.deps import get_current_user
from app.services.answer_service import (
    generate_support_answer,
    stream_support_answer,
    LLMConfigurationError,
)
from app.agents.support_agent import run_support_agent, classify_intent
from app.services.document_ingestion import ingest_document
import os
import tempfile
from pathlib import Path

from fastapi import UploadFile, File
from app.services.speech_to_text import SpeechToTextError, transcribe_audio

router = APIRouter()


class TicketCreate(BaseModel):
    customer_name: str = Field(min_length=1, max_length=100)
    customer_email: EmailStr
    subject: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1)
    priority: str = Field(default="medium", pattern="^(low|medium|high|urgent)$")

class TicketUpdate(BaseModel):
    status: str | None = Field(
        default=None,
        pattern="^(open|in_progress|closed)$",
    )
    priority: str | None = Field(
        default=None,
        pattern="^(low|medium|high|urgent)$",
    )


class TicketResponse(BaseModel):
    id: int
    customer_name: str
    customer_email: str
    subject: str
    description: str
    status: str
    priority: str

    model_config = ConfigDict(from_attributes=True)


class KnowledgeAskRequest(BaseModel):
    question: str = Field(min_length=3, max_length=2000)
    limit: int = Field(default=3, ge=1, le=5)
    conversation_id: str | None = Field(default=None, min_length=1, max_length=100)


class KnowledgeSource(BaseModel):
    title: str
    source: str | None = None
    chunk_index: int


class KnowledgeAskResponse(BaseModel):
    answer: str
    sources: list[KnowledgeSource]
    mode: str
    conversation_id: str
    intent: str | None = None
    needs_confirmation: bool = False
    ui_action: str | None = None

class KnowledgeIngestRequest(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    text: str = Field(min_length=1, max_length=100000)
    source: str | None = Field(default=None, max_length=500)


class KnowledgeIngestResponse(BaseModel):
    message: str
    title: str
    chunks_created: int


@router.post(
    "/knowledge/ingest",
    response_model=KnowledgeIngestResponse,
    status_code=status.HTTP_201_CREATED,
)
def ingest_knowledge(
    request: KnowledgeIngestRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        chunks_created = ingest_document(
            db=db,
            title=request.title,
            text=request.text,
            source=request.source,
        )

        return KnowledgeIngestResponse(
            message="Knowledge document ingested successfully",
            title=request.title.strip(),
            chunks_created=chunks_created,
        )

    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc


@router.post(
    "/auth/register",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
)
def register_user(
    user_data: UserCreate,
    db: Session = Depends(get_db),
):
    existing_user = db.query(User).filter(
        User.email == user_data.email
    ).first()

    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email is already registered",
        )

    user = User(
        full_name=user_data.full_name,
        email=user_data.email,
        hashed_password=hash_password(user_data.password),
    )

    db.add(user)
    db.commit()
    db.refresh(user)

    return user

@router.post(
    "/auth/login",
    response_model=TokenResponse,
    status_code=status.HTTP_200_OK,
)
def login_user(
    login_data: LoginRequest,
    db: Session = Depends(get_db),
):
    user = db.query(User).filter(
        User.email == login_data.email
    ).first()

    if not user or not verify_password(
        login_data.password,
        user.hashed_password,
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User account is inactive",
        )

    access_token = create_access_token(
        subject=str(user.id)
    )

    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
    )
@router.get("/auth/me", response_model=UserResponse)
def get_me(
    current_user: User = Depends(get_current_user),
):
    return current_user


@router.get("/")
def home():
    return {
        "message": "AI Voice Support Platform is running!",
        "status": "success",
    }


@router.get("/health")
def health_check():
    return {"status": "healthy"}



@router.post(
    "/tickets",
    response_model=TicketResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_ticket(
    ticket_data: TicketCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ticket = SupportTicket(
        **ticket_data.model_dump(),
        user_id=current_user.id,
    )

    db.add(ticket)
    db.commit()
    db.refresh(ticket)

    return ticket


@router.get("/tickets", response_model=list[TicketResponse])
def get_tickets(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return (
        db.query(SupportTicket)
        .filter(SupportTicket.user_id == current_user.id)
        .order_by(SupportTicket.created_at.desc())
        .all()
    )


@router.get("/tickets/{ticket_id}", response_model=TicketResponse)
def get_ticket(
    ticket_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ticket = db.query(SupportTicket).filter(
        SupportTicket.id == ticket_id,
        SupportTicket.user_id == current_user.id,
    ).first()

    if ticket is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Support ticket not found",
        )

    return ticket


@router.patch("/tickets/{ticket_id}", response_model=TicketResponse)
def update_ticket(
    ticket_id: int,
    ticket_data: TicketUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ticket = db.query(SupportTicket).filter(
        SupportTicket.id == ticket_id,
        SupportTicket.user_id == current_user.id,
    ).first()

    if ticket is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Support ticket not found",
        )

    update_data = ticket_data.model_dump(exclude_unset=True)

    if not update_data or any(value is None for value in update_data.values()):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Provide a valid status or priority to update",
        )

    for field, value in update_data.items():
        setattr(ticket, field, value)

    db.commit()
    db.refresh(ticket)

    return ticket


@router.delete("/tickets/{ticket_id}")
def delete_ticket(
    ticket_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ticket = db.query(SupportTicket).filter(
        SupportTicket.id == ticket_id,
        SupportTicket.user_id == current_user.id,
    ).first()

    if ticket is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Support ticket not found",
        )

    db.delete(ticket)
    db.commit()

    return {
        "message": "Support ticket deleted successfully",
        "ticket_id": ticket_id,
    }

@router.post(
    "/knowledge/ask",
    response_model=KnowledgeAskResponse,
)
def ask_knowledge(
    request: KnowledgeAskRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        result = run_support_agent(
            db=db,
            question=request.question,
            user_id=current_user.id,
            limit=request.limit,
            conversation_id=request.conversation_id,
        )

        return {
            "answer": result["answer"],
            "sources": result["sources"],
            "mode": result["mode"],
            "conversation_id": result["conversation_id"],
            "intent": result.get("intent"),
            "needs_confirmation": bool(result.get("needs_confirmation", False)),
            "ui_action": result.get("ui_action"),
        }

    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    except LLMConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI service is not configured. Please contact support.",
        ) from exc


@router.post("/knowledge/ask/stream")
def ask_knowledge_stream(
    request: KnowledgeAskRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conversation_id = request.conversation_id or f"conv-{uuid4().hex[:12]}"

    def event_stream():
        try:
            intent = classify_intent({"question": request.question}).get("intent", "knowledge")
            if intent == "knowledge":
                for event in stream_support_answer(
                    db=db,
                    question=request.question,
                    limit=request.limit,
                ):
                    if event["type"] == "token":
                        yield f"event: token\ndata: {json.dumps({'token': event['token']})}\n\n"
                    elif event["type"] == "done":
                        payload = {
                            "answer": event["answer"],
                            "sources": event["sources"],
                            "mode": event["mode"],
                            "conversation_id": conversation_id,
                            "intent": "knowledge",
                            "needs_confirmation": False,
                            "ui_action": None,
                        }
                        yield f"event: done\ndata: {json.dumps(payload)}\n\n"
            else:
                result = run_support_agent(
                    db=db,
                    question=request.question,
                    user_id=current_user.id,
                    limit=request.limit,
                    conversation_id=conversation_id,
                )
                yield f"event: token\ndata: {json.dumps({'token': result['answer']})}\n\n"
                payload = {
                    "answer": result["answer"],
                    "sources": result["sources"],
                    "mode": result["mode"],
                    "conversation_id": result["conversation_id"],
                    "intent": result.get("intent"),
                    "needs_confirmation": bool(result.get("needs_confirmation", False)),
                    "ui_action": result.get("ui_action"),
                }
                yield f"event: done\ndata: {json.dumps(payload)}\n\n"
        except ValueError as exc:
            yield f"event: error\ndata: {json.dumps({'detail': str(exc)})}\n\n"
        except LLMConfigurationError:
            yield f"event: error\ndata: {json.dumps({'detail': 'AI service is not configured. Please contact support.'})}\n\n"
        except Exception as exc:
            yield f"event: error\ndata: {json.dumps({'detail': str(exc)})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )



@router.post("/voice/transcribe")
def voice_transcribe(
    audio: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
):
    allowed_extensions = {".wav", ".mp3", ".m4a", ".ogg", ".webm", ".mp4"}
    suffix = Path(audio.filename or "").suffix.lower()

    if suffix not in allowed_extensions:
        raise HTTPException(
            status_code=415,
            detail="Unsupported audio format.",
        )

    temp_path = None

    try:
        with tempfile.NamedTemporaryFile(
            suffix=suffix,
            delete=False,
        ) as temp_file:
            temp_path = temp_file.name
            while chunk := audio.file.read(1024 * 1024):
                temp_file.write(chunk)

        print("DEBUG AUDIO SIZE:", os.path.getsize(temp_path), "bytes")

        try:
            text = transcribe_audio(temp_path)
        except SpeechToTextError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Speech recognition service failed. Check DEEPGRAM_API_KEY and backend logs.",
            ) from exc

        return {
            "text": text,
            "transcript": text,
            "filename": audio.filename,
        }

    finally:
        audio.file.close()
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)
