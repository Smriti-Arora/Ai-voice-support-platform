
import tempfile
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from app.services.speech_to_text import transcribe_audio

router = APIRouter(prefix="/voice", tags=["Voice Support"])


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
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="Audio transcription failed. Check the backend logs."
        ) from exc
    finally:
        if temp_path and temp_path.exists():
            temp_path.unlink()
