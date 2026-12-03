
import asyncio
import json
import tempfile
from pathlib import Path
from urllib.parse import urlencode

import jwt
import websockets
from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.api.deps import get_current_user
from app.core.config import settings
from app.models.user import User
from app.services.speech_to_text import SpeechToTextError, transcribe_audio
from app.services.text_to_speech import TextToSpeechError, stream_speech_aura

router = APIRouter(prefix="/voice", tags=["Voice Support"])


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=3000)
    model: str | None = Field(default=None, max_length=100)


@router.post("/tts")
async def text_to_speech(
    request: TTSRequest,
    current_user: User = Depends(get_current_user),
):
    if not settings.DEEPGRAM_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Deepgram TTS is not configured.",
        )

    async def audio_generator():
        try:
            async for chunk in stream_speech_aura(
                text=request.text,
                model=request.model,
            ):
                yield chunk
        except TextToSpeechError:
            return

    return StreamingResponse(
        audio_generator(),
        media_type="audio/mpeg",
        headers={"Cache-Control": "no-cache"},
    )


def _build_deepgram_ws_url(endpointing_ms: int | None = None) -> str:
    params: dict[str, str] = {
        "model": settings.DEEPGRAM_MODEL,
        "smart_format": "true",
        "punctuate": "true",
        "interim_results": "true",
        "endpointing": str(endpointing_ms or settings.DEEPGRAM_ENDPOINTING_MS),
        "utterance_end_ms": "1000",
        "vad_events": "true",
    }
    if settings.DEEPGRAM_LANGUAGE:
        params["language"] = settings.DEEPGRAM_LANGUAGE
    else:
        params["detect_language"] = "true"
    return f"wss://api.deepgram.com/v1/listen?{urlencode(params)}"


@router.websocket("/stream")
async def stream_voice(
    websocket: WebSocket,
    token: str | None = Query(default=None),
    endpointing: int | None = Query(default=None),
):
    if not token:
        await websocket.close(code=1008, reason="Authentication token required.")
        return

    try:
        jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM],
        )
    except jwt.PyJWTError:
        await websocket.close(code=1008, reason="Invalid or expired token.")
        return

    if not settings.DEEPGRAM_API_KEY:
        await websocket.close(code=1011, reason="DEEPGRAM_API_KEY is not configured.")
        return

    await websocket.accept()
    dg_url = _build_deepgram_ws_url(endpointing)
    headers = {"Authorization": f"Token {settings.DEEPGRAM_API_KEY}"}

    try:
        async with websockets.connect(dg_url, additional_headers=headers) as dg_ws:
            async def client_to_deepgram():
                try:
                    while True:
                        message = await websocket.receive()
                        if message.get("type") == "websocket.disconnect":
                            break
                        if "bytes" in message and message["bytes"] is not None:
                            await dg_ws.send(message["bytes"])
                        elif "text" in message and message["text"] is not None:
                            if message["text"] == "CloseStream":
                                await dg_ws.send(json.dumps({"type": "CloseStream"}))
                                break
                            await dg_ws.send(message["text"])
                except WebSocketDisconnect:
                    try:
                        await dg_ws.send(json.dumps({"type": "CloseStream"}))
                    except Exception:
                        pass

            async def deepgram_to_client():
                try:
                    async for raw_msg in dg_ws:
                        data = json.loads(raw_msg)
                        msg_type = data.get("type")

                        if msg_type == "Results":
                            alt = (
                                data.get("channel", {})
                                .get("alternatives", [{}])[0]
                            )
                            transcript = (alt.get("transcript") or "").strip()
                            is_final = bool(data.get("is_final", False))
                            speech_final = bool(data.get("speech_final", False))
                            if transcript or speech_final:
                                await websocket.send_json({
                                    "type": "transcript",
                                    "transcript": transcript,
                                    "is_final": is_final,
                                    "speech_final": speech_final,
                                })
                        elif msg_type == "UtteranceEnd":
                            await websocket.send_json({
                                "type": "utterance_end",
                            })
                        elif msg_type == "SpeechStarted":
                            await websocket.send_json({
                                "type": "speech_started",
                            })
                except Exception:
                    pass

            await asyncio.gather(
                client_to_deepgram(),
                deepgram_to_client(),
                return_exceptions=True,
            )
    except Exception as exc:
        try:
            await websocket.send_json({
                "type": "error",
                "detail": f"Deepgram streaming failed: {exc}",
            })
        except Exception:
            pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass


@router.post("/transcribe")
async def transcribe_voice(audio: UploadFile = File(...)):
    if not audio.content_type or not audio.content_type.startswith("audio/"):
        raise HTTPException(status_code=400, detail="Audio input is required.")

    audio_bytes = await audio.read()

    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Audio recording is empty.")

    temp_path = None

    try:
        with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as temp_file:
            temp_file.write(audio_bytes)
            temp_path = Path(temp_file.name)

        transcript = await run_in_threadpool(transcribe_audio, temp_path)

        if not transcript:
            raise HTTPException(
                status_code=422,
                detail="No speech was detected. Please try again."
            )

        return {
            "status": "success",
            "transcript": transcript
        }

    except HTTPException:
        raise
    except SpeechToTextError as exc:
        raise HTTPException(
            status_code=502,
            detail="Speech recognition service failed. Check DEEPGRAM_API_KEY and backend logs."
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="Audio transcription failed. Check the backend logs."
        ) from exc
    finally:
        if temp_path and temp_path.exists():
            temp_path.unlink()
