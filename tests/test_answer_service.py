
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from google.genai import errors as genai_errors
from openai import (
    RateLimitError,
    APIConnectionError,
    AuthenticationError,
)

from langchain_core.messages import HumanMessage, AIMessage

from app.services import answer_service


def setup_mocks(monkeypatch, fake_chat_openai):
    monkeypatch.setattr(
        answer_service,
        "search_knowledge",
        lambda db, question, limit: [],
    )

    monkeypatch.setattr(
        answer_service,
        "build_llm",
        lambda: fake_chat_openai(),
    )

    monkeypatch.setattr(
        answer_service.settings,
        "LLM_PROVIDER",
        "gemini",
    )

    monkeypatch.setattr(
        answer_service.settings,
        "GOOGLE_API_KEY",
        "test-api-key",
    )


def test_conversation_history_used_without_rag_results(monkeypatch):

    captured_messages = []

    class FakeChatOpenAI:

        def __init__(self, **kwargs):
            pass

        def invoke(self, messages):
            captured_messages.extend(messages)

            return SimpleNamespace(
                content="Your name is Rahul."
            )

    setup_mocks(monkeypatch, FakeChatOpenAI)

    history = [
        HumanMessage(content="My name is Rahul."),
        AIMessage(content="Nice to meet you, Rahul."),
    ]

    result = answer_service.generate_support_answer(
        db=None,
        question="What is my name?",
        conversation_history=history,
    )

    assert any(
        isinstance(message, HumanMessage)
        and "My name is Rahul." in message.content
        for message in captured_messages
    )

    assert any(
        isinstance(message, AIMessage)
        and "Rahul" in message.content
        for message in captured_messages
    )

    assert result["answer"] == "Your name is Rahul."
    assert result["mode"] == "llm"
    assert result["sources"] == []


def test_irrelevant_question_does_not_invent_company_facts(monkeypatch):

    class FakeChatOpenAI:

        def __init__(self, **kwargs):
            pass

        def invoke(self, messages):
            return SimpleNamespace(
                content=(
                    "I cannot verify this information "
                    "from the available support documentation."
                )
            )

    setup_mocks(monkeypatch, FakeChatOpenAI)

    result = answer_service.generate_support_answer(
        db=None,
        question="What is your company's annual revenue?",
        conversation_history=[],
    )

    assert result["mode"] == "llm"
    assert "cannot verify" in result["answer"].lower()
    assert result["sources"] == []


def test_openai_api_error_handled_safely(monkeypatch):

    class FakeChatOpenAI:

        def __init__(self, **kwargs):
            pass

        def invoke(self, messages):
            raise APIConnectionError(request=None)

    setup_mocks(monkeypatch, FakeChatOpenAI)

    result = answer_service.generate_support_answer(
        db=None,
        question="What is my order status?",
        conversation_history=[],
    )

    assert result["mode"] == "service_unavailable"
    assert "temporarily unavailable" in result["answer"].lower()
    assert result["sources"] == []


def test_openai_rate_limit_handled_safely(monkeypatch):

    class FakeChatOpenAI:

        def __init__(self, **kwargs):
            pass

        def invoke(self, messages):
            raise RateLimitError(
                message="Insufficient API credits",
                response=Mock(status_code=429),
                body={
                    "error": {
                        "message": "Insufficient API credits",
                        "type": "insufficient_quota",
                        "code": "credit_balance_exhausted",
                    }
                },
            )

    setup_mocks(monkeypatch, FakeChatOpenAI)

    result = answer_service.generate_support_answer(
        db=None,
        question="What is my order status?",
        conversation_history=[],
    )

    assert result["mode"] == "rag_fallback"
    assert "temporarily unavailable" in result["answer"].lower()
    assert result["sources"] == []


def test_openai_authentication_error_handled_safely(monkeypatch):

    class FakeChatOpenAI:

        def __init__(self, **kwargs):
            pass

        def invoke(self, messages):
            raise AuthenticationError(
                message="Incorrect API key provided",
                response=Mock(status_code=401),
                body={"error": {"code": "invalid_api_key"}},
            )

    setup_mocks(monkeypatch, FakeChatOpenAI)

    result = answer_service.generate_support_answer(
        db=None,
        question="What is my order status?",
        conversation_history=[],
    )

    assert result["mode"] == "service_error"
    assert "not configured correctly" in result["answer"].lower()


def test_gemini_quota_error_handled_safely(monkeypatch):

    class FakeChatGemini:

        def __init__(self, **kwargs):
            pass

        def invoke(self, messages):
            raise genai_errors.ClientError(
                429,
                {
                    "error": {
                        "code": 429,
                        "message": "Quota exceeded",
                        "status": "RESOURCE_EXHAUSTED",
                    }
                },
            )

    setup_mocks(monkeypatch, FakeChatGemini)

    result = answer_service.generate_support_answer(
        db=None,
        question="What is my order status?",
        conversation_history=[],
    )

    assert result["mode"] == "rag_fallback"
    assert "temporarily unavailable" in result["answer"].lower()


def test_missing_gemini_key_raises_configuration_error(monkeypatch):

    monkeypatch.setattr(answer_service.settings, "LLM_PROVIDER", "gemini")
    monkeypatch.setattr(answer_service.settings, "GOOGLE_API_KEY", "  ")

    with pytest.raises(answer_service.LLMConfigurationError):
        answer_service.generate_support_answer(
            db=None,
            question="Hello",
        )


def test_missing_api_key_raises_configuration_error(monkeypatch):

    monkeypatch.setattr(answer_service.settings, "LLM_PROVIDER", "openai")
    monkeypatch.setattr(answer_service.settings, "OPENAI_API_KEY", "  ")

    with pytest.raises(answer_service.LLMConfigurationError):
        answer_service.generate_support_answer(
            db=None,
            question="Hello",
        )
