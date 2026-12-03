from pathlib import Path

import httpx

from app.core.config import settings

DEEPGRAM_URL = "https://api.deepgram.com/v1/listen"

_CONTENT_TYPES = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".ogg": "audio/ogg",
    ".webm": "audio/webm",
}


class SpeechToTextError(RuntimeError):
    """Raised when the speech-to-text provider fails."""


def transcribe_audio(audio_path: str | Path) -> str:
    """Convert an audio file into text using Deepgram."""
    path = Path(audio_path)

    if not path.is_file():
        raise FileNotFoundError("Audio file was not found.")

    if not settings.DEEPGRAM_API_KEY:
        raise SpeechToTextError("DEEPGRAM_API_KEY is not configured.")

    params = {
        "model": settings.DEEPGRAM_MODEL,
        "smart_format": "true",
        "punctuate": "true",
    }
    # "multi" lets Nova-3 handle code-switching (English + Hindi / Hinglish).
    if settings.DEEPGRAM_LANGUAGE:
        params["language"] = settings.DEEPGRAM_LANGUAGE
    else:
        params["detect_language"] = "true"

    headers = {
        "Authorization": f"Token {settings.DEEPGRAM_API_KEY}",
        "Content-Type": _CONTENT_TYPES.get(path.suffix.lower(), "audio/webm"),
    }

    try:
        response = httpx.post(
            DEEPGRAM_URL,
            params=params,
            headers=headers,
            content=path.read_bytes(),
            timeout=60.0,
        )
        response.raise_for_status()
        data = response.json()
    except httpx.HTTPError as exc:
        raise SpeechToTextError(f"Deepgram request failed: {exc}") from exc

    try:
        transcript = data["results"]["channels"][0]["alternatives"][0]["transcript"]
    except (KeyError, IndexError, TypeError):
        return ""

    return transcript.strip()
