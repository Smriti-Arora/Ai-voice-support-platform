
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

# Resolve .env relative to the project root so it loads regardless of
# the directory uvicorn/pytest is started from.
ENV_FILE = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    APP_NAME: str = "AI Voice Support Platform"
    APP_VERSION: str = "0.1.0"
    DEBUG: bool = True

    JWT_SECRET_KEY: str
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30

    DATABASE_URL: str = (
        "postgresql+psycopg://postgres:postgres@localhost:5432/ai_support"
    )

    # LLM provider: "gemini" or "openai"
    LLM_PROVIDER: str = "gemini"

    # Google Gemini configuration
    GOOGLE_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"

    # OpenAI configuration (used when LLM_PROVIDER=openai)
    OPENAI_API_KEY: str = ""
    OPENAI_MODEL: str = "gpt-4o-mini"

    # Deepgram speech-to-text & text-to-speech configuration
    DEEPGRAM_API_KEY: str = ""
    DEEPGRAM_MODEL: str = "nova-3"
    # "multi" = multilingual code-switching (English/Hindi/Hinglish).
    # Set to empty to auto-detect a single language instead.
    DEEPGRAM_LANGUAGE: str = "multi"
    DEEPGRAM_TTS_MODEL: str = "aura-asteria-en"
    DEEPGRAM_ENDPOINTING_MS: int = 300

    # Telephony (Twilio / Exotel) configuration
    TELEPHONY_PROVIDER: str = "twilio"
    CLINIC_PHONE_NUMBER: str = ""
    PUBLIC_BASE_URL: str = ""
    TWILIO_ACCOUNT_SID: str = ""
    TWILIO_AUTH_TOKEN: str = ""
    TWILIO_PHONE_NUMBER: str = ""
    TWILIO_VALIDATE_SIGNATURE: bool = False
    EXOTEL_SID: str = ""
    EXOTEL_API_KEY: str = ""
    EXOTEL_API_TOKEN: str = ""

    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        extra="ignore",
    )


settings = Settings()
