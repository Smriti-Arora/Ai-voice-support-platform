from uuid import uuid4

import pytest
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import MemorySaver

from app.agents import support_agent, ticket_agent
from app.agents.appointment_tools import ActionTracker
from app.agents.ticket_tools import build_ticket_tools
from app.db.session import SessionLocal
from app.models.ticket import SupportTicket
from app.models.user import User


@pytest.fixture
def db():
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


def make_user(db, name="Ticket Agent User") -> User:
    user = User(
        full_name=name,
        email=f"ticket_agent_{uuid4().hex[:10]}@example.com",
        hashed_password="not-a-real-hash",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def ticket_tools_for(db, user, previous_pending=None):
    tracker = ActionTracker(previous_pending)
    tools = {
        tool.name: tool
        for tool in build_ticket_tools(db, user, tracker)
    }
    return tools, tracker


def ticket_count(db, user) -> int:
    db.expire_all()
    return (
        db.query(SupportTicket)
        .filter(SupportTicket.user_id == user.id)
        .count()
    )


def create_and_confirm_ticket(db, user, **overrides) -> dict:
    args = {
        "subject": "Billing discrepancy",
        "description": "Charged twice for consultation.",
        "priority": "high",
        "confirmed": False,
        **overrides,
    }
    first_tools, first_tracker = ticket_tools_for(db, user)
    first_tools["create_support_ticket"].invoke(args)

    second_tools, _ = ticket_tools_for(db, user, first_tracker.pending)
    return second_tools["create_support_ticket"].invoke({**args, "confirmed": True})


class FakeLLM:
    def __init__(self, responses):
        self._responses = list(responses)
        self.calls = 0

    def bind_tools(self, tools):
        return self

    def invoke(self, messages):
        response = self._responses[self.calls]
        self.calls += 1
        return response


def use_llm(monkeypatch, responses):
    fake = FakeLLM(responses)
    monkeypatch.setattr(ticket_agent, "require_llm_credentials", lambda: None)
    monkeypatch.setattr(ticket_agent, "build_llm", lambda: fake)
    return fake


def tool_call(name, args=None, call_id="call_1"):
    return AIMessage(
        content="",
        tool_calls=[{"name": name, "args": args or {}, "id": call_id}],
    )


@pytest.fixture
def graph():
    return support_agent.build_support_agent(saver=MemorySaver())


def ask(graph, db, user, question, conversation_id="ticket-conv"):
    return support_agent.run_support_agent(
        db=db,
        question=question,
        user_id=user.id,
        conversation_id=conversation_id,
        agent=graph,
    )


def test_create_ticket_requires_confirmation_handshake(db):
    user = make_user(db)
    tools, tracker = ticket_tools_for(db, user)

    first = tools["create_support_ticket"].invoke({
        "subject": "App login issue",
        "description": "Cannot reset password.",
        "priority": "medium",
        "confirmed": False,
    })

    assert first["status"] == "needs_confirmation"
    assert tracker.pending is not None
    assert ticket_count(db, user) == 0

    # Even with confirmed=True on the same turn tracker, it must NOT bypass.
    sneaky = tools["create_support_ticket"].invoke({
        "subject": "App login issue",
        "description": "Cannot reset password.",
        "priority": "medium",
        "confirmed": True,
    })
    assert sneaky["status"] == "needs_confirmation"
    assert ticket_count(db, user) == 0

    # Next turn with previous_pending succeeds.
    next_tools, next_tracker = ticket_tools_for(db, user, tracker.pending)
    second = next_tools["create_support_ticket"].invoke({
        "subject": "App login issue",
        "description": "Cannot reset password.",
        "priority": "medium",
        "confirmed": True,
    })
    assert second["status"] == "created"
    assert next_tracker.completed is True
    assert ticket_count(db, user) == 1


def test_list_update_and_delete_my_tickets(db):
    user = make_user(db)
    other_user = make_user(db, name="Other User")

    created = create_and_confirm_ticket(db, user)
    ticket_id = created["ticket_id"]

    # Other user cannot see or modify this ticket.
    other_tools, _ = ticket_tools_for(db, other_user)
    assert other_tools["list_my_tickets"].invoke({}) == []
    assert "not found" in other_tools["update_my_ticket"].invoke({
        "ticket_id": ticket_id,
        "status": "closed",
        "confirmed": False,
    })["error"].lower()

    # Owner updates status -> closed.
    tools1, tracker1 = ticket_tools_for(db, user)
    listed = tools1["list_my_tickets"].invoke({})
    assert len(listed) == 1
    assert listed[0]["ticket_id"] == ticket_id

    pending_update = tools1["update_my_ticket"].invoke({
        "ticket_id": ticket_id,
        "status": "closed",
        "confirmed": False,
    })
    assert pending_update["status"] == "needs_confirmation"

    tools2, _ = ticket_tools_for(db, user, tracker1.pending)
    updated = tools2["update_my_ticket"].invoke({
        "ticket_id": ticket_id,
        "status": "closed",
        "confirmed": True,
    })
    assert updated["status"] == "updated"
    assert updated["ticket_status"] == "closed"

    # Owner deletes ticket.
    tools3, tracker3 = ticket_tools_for(db, user)
    pending_del = tools3["delete_my_ticket"].invoke({
        "ticket_id": ticket_id,
        "confirmed": False,
    })
    assert pending_del["status"] == "needs_confirmation"

    tools4, _ = ticket_tools_for(db, user, tracker3.pending)
    deleted = tools4["delete_my_ticket"].invoke({
        "ticket_id": ticket_id,
        "confirmed": True,
    })
    assert deleted["status"] == "deleted"
    assert ticket_count(db, user) == 0


def test_support_agent_ticket_flow_and_handoff(db, graph, monkeypatch):
    user = make_user(db)

    args = {
        "subject": "Audio echo",
        "description": "Hearing echo on calls.",
        "priority": "high",
        "confirmed": False,
    }

    use_llm(
        monkeypatch,
        [
            tool_call("create_support_ticket", args, "t1"),
            AIMessage(content="Should I create this high priority ticket?"),
            tool_call("create_support_ticket", {**args, "confirmed": True}, "t2"),
            AIMessage(content="Your ticket has been created."),
        ],
    )

    first = ask(graph, db, user, "Please raise a ticket for audio echo")
    assert first["intent"] == "ticket"
    assert first["needs_confirmation"] is True
    assert first["ui_action"] == "refresh_tickets"
    assert ticket_count(db, user) == 0

    second = ask(graph, db, user, "Yes, go ahead")
    assert second["intent"] == "ticket"
    assert second["needs_confirmation"] is False
    assert ticket_count(db, user) == 1

    # Hand off when user asks a non-ticket question.
    use_llm(monkeypatch, [tool_call("not_ticket_related", {}, "t3")])
    monkeypatch.setattr(
        support_agent,
        "generate_support_answer",
        lambda **kwargs: {
            "answer": "Clinic hours are 9 AM to 6 PM IST.",
            "sources": [],
            "mode": "llm",
        },
    )

    third = ask(graph, db, user, "What are your clinic hours?", conversation_id="handoff-conv")
    assert third["intent"] == "knowledge"
    assert "9 AM" in third["answer"]
