
from typing import TypedDict, Any, Annotated
from uuid import uuid4

from langgraph.graph import StateGraph, START, END
from langgraph.runtime import Runtime
from langgraph.graph.message import add_messages

from langchain_core.messages import HumanMessage, AIMessage
from sqlalchemy.orm import Session

from app.services.answer_service import generate_support_answer
from app.agents.appointment_agent import run_appointment_assistant
from app.agents.ticket_agent import run_ticket_assistant
from app.db.checkpointer import checkpointer


class SupportAgentState(TypedDict, total=False):
    messages: Annotated[list[Any], add_messages]
    question: str
    intent: str
    answer: str
    sources: list[dict[str, Any]]
    mode: str
    limit: int

    # Appointment flow state (persisted across turns by the checkpointer)
    appointment_active: bool
    pending_action: dict[str, Any] | None

    # Ticket flow state (persisted across turns by the checkpointer)
    ticket_active: bool
    ticket_pending_action: dict[str, Any] | None

    handoff: bool
    needs_confirmation: bool
    ui_action: str | None


class SupportAgentContext(TypedDict):
    db: Session
    user_id: int


APPOINTMENT_KEYWORDS = [
    "appointment",
    "book a slot",
    "schedule",
    "doctor",
    "reschedule",
    "cancel appointment",
    "slot",
    "booking",
    "available slots",
]

TICKET_KEYWORDS = [
    "ticket",
    "support ticket",
    "raise a ticket",
    "create ticket",
    "open ticket",
    "close ticket",
    "update ticket",
    "delete ticket",
    "my tickets",
    "complaint",
    "report issue",
    "report an issue",
    "shikayat",
]


def classify_intent(state: SupportAgentState) -> dict:
    question = state["question"].lower()

    if any(keyword in question for keyword in APPOINTMENT_KEYWORDS):
        return {"intent": "appointment"}

    if any(keyword in question for keyword in TICKET_KEYWORDS):
        return {"intent": "ticket"}

    # Follow-ups such as "tomorrow at 10" or "yes" contain no keywords.
    # Stay in the active flow while it is in progress. The assistant
    # hands the message back if it is not about that flow.
    if state.get("appointment_active"):
        return {"intent": "appointment"}

    if state.get("ticket_active"):
        return {"intent": "ticket"}

    return {"intent": "knowledge"}


def route_intent(state: SupportAgentState) -> str:
    return state["intent"]


def knowledge_node(
    state: SupportAgentState,
    runtime: Runtime[SupportAgentContext],
) -> dict:

    conversation_history = state.get("messages", [])

    # Exclude the current question from previous history
    previous_messages = conversation_history[:-1]

    result = generate_support_answer(
        db=runtime.context["db"],
        question=state["question"],
        limit=state.get("limit", 3),
        conversation_history=previous_messages[-10:],
    )

    return {
        "intent": "knowledge",
        "handoff": False,
        "needs_confirmation": False,
        "ui_action": "show_knowledge",
        "answer": result["answer"],
        "sources": result["sources"],
        "mode": result["mode"],
        "messages": [AIMessage(content=result["answer"])],
    }


def appointment_node(
    state: SupportAgentState,
    runtime: Runtime[SupportAgentContext],
) -> dict:
    previous_pending = state.get("pending_action")

    result = run_appointment_assistant(
        db=runtime.context["db"],
        user_id=runtime.context["user_id"],
        history=state.get("messages", []),
        previous_pending=previous_pending,
    )

    if result["handoff"]:
        # Not an appointment question: let the knowledge assistant answer.
        # Keep any pending confirmation so the user can still reply "yes".
        return {
            "intent": "knowledge",
            "handoff": True,
            "appointment_active": bool(previous_pending),
        }

    return {
        "intent": "appointment",
        "handoff": False,
        "appointment_active": not result["completed"],
        "pending_action": result["pending_action"],
        "needs_confirmation": bool(result["pending_action"]),
        "ui_action": "refresh_appointments",
        "answer": result["answer"],
        "sources": [],
        "mode": result["mode"],
        "messages": [AIMessage(content=result["answer"])],
    }


def ticket_node(
    state: SupportAgentState,
    runtime: Runtime[SupportAgentContext],
) -> dict:
    previous_pending = state.get("ticket_pending_action")

    result = run_ticket_assistant(
        db=runtime.context["db"],
        user_id=runtime.context["user_id"],
        history=state.get("messages", []),
        previous_pending=previous_pending,
    )

    if result["handoff"]:
        return {
            "intent": "knowledge",
            "handoff": True,
            "ticket_active": bool(previous_pending),
        }

    return {
        "intent": "ticket",
        "handoff": False,
        "ticket_active": not result["completed"],
        "ticket_pending_action": result["pending_action"],
        "needs_confirmation": bool(result["pending_action"]),
        "ui_action": "refresh_tickets",
        "answer": result["answer"],
        "sources": [],
        "mode": result["mode"],
        "messages": [AIMessage(content=result["answer"])],
    }


def route_after_subagent(state: SupportAgentState) -> str:
    return "knowledge" if state.get("handoff") else "end"


def build_support_agent(saver=None):
    workflow = StateGraph(
        SupportAgentState,
        context_schema=SupportAgentContext,
    )

    workflow.add_node("classify_intent", classify_intent)
    workflow.add_node("knowledge", knowledge_node)
    workflow.add_node("appointment", appointment_node)
    workflow.add_node("ticket", ticket_node)

    workflow.add_edge(START, "classify_intent")

    workflow.add_conditional_edges(
        "classify_intent",
        route_intent,
        {
            "knowledge": "knowledge",
            "appointment": "appointment",
            "ticket": "ticket",
        },
    )

    workflow.add_conditional_edges(
        "appointment",
        route_after_subagent,
        {
            "knowledge": "knowledge",
            "end": END,
        },
    )

    workflow.add_conditional_edges(
        "ticket",
        route_after_subagent,
        {
            "knowledge": "knowledge",
            "end": END,
        },
    )

    workflow.add_edge("knowledge", END)

    return workflow.compile(checkpointer=saver or checkpointer)


support_agent = build_support_agent()


def run_support_agent(
    db: Session,
    question: str,
    user_id: int,
    limit: int = 3,
    conversation_id: str | None = None,
    agent=None,
) -> dict:

    if not question or not question.strip():
        raise ValueError("Question cannot be empty")

    if not conversation_id:
        conversation_id = str(uuid4())

    thread_id = f"user:{user_id}:conversation:{conversation_id}"

    result = (agent or support_agent).invoke(
        {
            "question": question.strip(),
            "limit": limit,
            "messages": [
                HumanMessage(content=question.strip())
            ],
        },
        config={
            "configurable": {
                "thread_id": thread_id,
            }
        },
        context={
            "db": db,
            "user_id": user_id,
        },
    )

    return {
        "intent": result["intent"],
        "answer": result["answer"],
        "sources": result["sources"],
        "mode": result["mode"],
        "conversation_id": conversation_id,
        "needs_confirmation": bool(result.get("needs_confirmation", False)),
        "ui_action": result.get("ui_action"),
    }
