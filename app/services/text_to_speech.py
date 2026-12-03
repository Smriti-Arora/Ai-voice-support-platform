from collections.abc import AsyncIterator
import httpx

from app.core.config import settings

DEEPGRAM_TTS_URL = "https://api.deepgram.com/v1/speak"


class TextToSpeechError(RuntimeError):
    """Raised when the text-to-speech provider fails."""


async def stream_speech_aura(
    text: str,
    model: str | None = None,
    encoding: str = "mp3",
    sample_rate: int | None = None,
    container: str | None = None,
) -> AsyncIterator[bytes]:
    """Stream audio bytes from Deepgram Aura TTS for the given text."""
    clean_text = (text or "").strip()
    if not clean_text:
        raise ValueError("Text cannot be empty.")

    if not settings.DEEPGRAM_API_KEY:
        raise TextToSpeechError("DEEPGRAM_API_KEY is not configured.")

    params: dict[str, str] = {
        "model": model or settings.DEEPGRAM_TTS_MODEL,
        "encoding": encoding,
    }
    if sample_rate:
        params["sample_rate"] = str(sample_rate)
    if container:
        params["container"] = container
    headers = {
        "Authorization": f"Token {settings.DEEPGRAM_API_KEY}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            async with client.stream(
                "POST",
                DEEPGRAM_TTS_URL,
                params=params,
                headers=headers,
                json={"text": clean_text},
            ) as response:
                response.raise_for_status()
                async for chunk in response.aiter_bytes(chunk_size=4096):
                    if chunk:
                        yield chunk
    except httpx.HTTPError as exc:
        raise TextToSpeechError(f"Deepgram Aura TTS request failed: {exc}") from exc
