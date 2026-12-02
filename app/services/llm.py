"""Shared LLM provider helpers used by the answer service and agents."""

import httpx

from langchain_openai import ChatOpenAI
from langchain_google_genai import ChatGoogleGenerativeAI
from google.genai import errors as genai_errors
from openai import (
    RateLimitError,
    APIError,
    APIConnectionError,
    APITimeoutError,
    AuthenticationError,
    PermissionDeniedError,
    NotFoundError,
)

from app.core.config import settings


class LLMConfigurationError(RuntimeError):
    """Raised when the configured LLM provider is not set up correctly."""


def active_provider() -> str:
    return settings.LLM_PROVIDER.strip().lower()


def require_llm_credentials() -> None:
    provider = active_provider()

    if provider == "gemini":
        if not (settings.GOOGLE_API_KEY or "").strip():
            raise LLMConfigurationError("GOOGLE_API_KEY is not configured")
    elif provider == "openai":
        if not (settings.OPENAI_API_KEY or "").strip():
            raise LLMConfigurationError("OPENAI_API_KEY is not configured")
    else:
        raise LLMConfigurationError(
            f"Unsupported LLM_PROVIDER '{provider}'. Use 'gemini' or 'openai'."
        )


def build_llm():
    if active_provider() == "gemini":
        return ChatGoogleGenerativeAI(
            model=settings.GEMINI_MODEL,
            google_api_key=settings.GOOGLE_API_KEY.strip(),
            temperature=0,
            timeout=30,
            max_retries=1,
        )

    return ChatOpenAI(
        model=settings.OPENAI_MODEL,
        api_key=settings.OPENAI_API_KEY.strip(),
        temperature=0,
        timeout=30,
        max_retries=1,
    )


def content_to_text(content) -> str:
    """Gemini and OpenAI may return text as a string or a list of blocks."""
    if isinstance(content, str):
        return content

    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("type") == "text":
                parts.append(block.get("text", ""))
        return "".join(parts)

    return str(content)


def classify_llm_error(exc: Exception) -> str | None:
    """Map a provider exception to a failure kind. None means unknown."""
    # Gemini (google-genai SDK)
    if isinstance(exc, genai_errors.ClientError):
        if exc.code == 429:
            return "rate_limited"
        if exc.code in (401, 403, 404):
            return "config"
        return "error"

    if isinstance(exc, genai_errors.APIError):
        return "error"

    # OpenAI SDK. RateLimitError must be checked before the generic APIError.
    if isinstance(exc, RateLimitError):
        return "rate_limited"
    if isinstance(exc, (APIConnectionError, APITimeoutError)):
        return "unavailable"
    if isinstance(exc, (AuthenticationError, PermissionDeniedError, NotFoundError)):
        return "config"
    if isinstance(exc, APIError):
        return "error"

    # Network-level failures from httpx (used by both SDKs)
    if isinstance(exc, (httpx.ConnectError, httpx.TimeoutException)):
        return "unavailable"

    return None
