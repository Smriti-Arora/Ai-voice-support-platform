
from functools import lru_cache
from pathlib import Path

from faster_whisper import WhisperModel


@lru_cache(maxsize=1)
def get_whisper_model() -> WhisperModel:
    """Load the multilingual speech recognition model once."""
    return WhisperModel(
        "small",
        device="cpu",
        compute_type="int8",
        cpu_threads=4,
        num_workers=1,
    )


def transcribe_audio(audio_path: str | Path) -> str:
    """Convert an audio file into text."""
    path = Path(audio_path)

    if not path.is_file():
        raise FileNotFoundError("Audio file was not found.")

    model = get_whisper_model()

    segments, info = model.transcribe(
    str(path),
    language=None,  # Automatically detect spoken language
    beam_size=5,
    vad_filter=True,
    condition_on_previous_text=False,
)

    text = " ".join(segment.text.strip() for segment in segments)
    return text.strip()
