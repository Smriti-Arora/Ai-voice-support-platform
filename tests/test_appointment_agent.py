from datetime import datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from google.genai import errors as genai_errors
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import MemorySaver

from app.agents import appointment_agent, support_agent
from app.agents.appointment_tools import ActionTracker, build_appointment_tools
from app.db.session import SessionLocal
from app.models.appointment import Appointment
from app.models.doctor import Doctor
from app.models.user import User

IST = ZoneInfo("Asia/Kolkata")


# ---------- helpers ----------


@pytest.fixture
def db():
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


def make_user(db, name="Agent Test User") -> User:
    user = User(
        full_name=name,
        email=f"agent_{uuid4().hex[:10]}@example.com",
        hashed_password="not-a-real-hash",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def make_doctor(db) -> Doctor:
    doctor = Doctor(
        name="Dr. Agent Test",
        specialty="General Medicine",
        email=f"doctor_{uuid4().hex[:10]}@example.com",
    )
    db.add(doctor)
    db.commit()
    db.refresh(doctor)
    return doctor


def future_date(days=3) -> str:
    return (datetime.now(IST) + timedelta(days=days)).date().isoformat()


def book_args(doctor_id, **overrides) -> dict:
    args = {
        "doctor_id": doctor_id,
        "slot_date": future_date(),
        "slot_time": "10:00",
        "patient_name": "Rahul Sharma",
        "patient_phone": "9876543210",
        "reason": "Checkup",
        "confirmed": False,
    }
    args.update(overrides)
    return args


def tools_for(db, user, previous_pending=None):
    tracker = ActionTracker(previous_pending)
    tools = {
        tool.name: tool
        for tool in build_appointment_tools(db, user, tracker)
    }
    return tools, tracker


def appointment_count(db, user) -> int:
    db.expire_all()
    return (
        db.query(Appointment)
        .filter(Appointment.user_id == user.id)
        .count()
    )


def book_and_confirm(db, user, doctor, **overrides) -> dict:
    """Run the full two-turn booking handshake and return the final result."""
    first_tools, first_tracker = tools_for(db, user)
    args = book_args(doctor.id, **overrides)
    first_tools["book_appointment"].invoke(args)

    second_tools, _ = tools_for(db, user, first_tracker.pending)
    return second_tools["book_appointment"].invoke({**args, "confirmed": True})


# ---------- tool tests ----------


def test_list_doctors_and_available_slots(db):
    user = make_user(db)
    doctor = make_doctor(db)
    tools, _ = tools_for(db, user)

    doctors = tools["list_doctors"].invoke({})
    assert any(item["id"] == doctor.id for item in doctors)

    result = tools["get_available_slots"].invoke(
        {"doctor_id": doctor.id, "slot_date": future_date()}
    )
    assert "10:00" in result["available_slots"]


def test_booking_requires_confirmation_handshake(db):
    user = make_user(db)
    doctor = make_doctor(db)
    args = book_args(doctor.id)

    # Turn 1: proposal only, nothing is booked.
    tools, tracker = tools_for(db, user)
    proposal = tools["book_appointment"].invoke(args)
    assert proposal["status"] == "needs_confirmation"
    assert tracker.pending is not None
    assert appointment_count(db, user) == 0

    # Same turn: confirmed=True must NOT bypass the handshake.
    same_turn = tools["book_appointment"].invoke({**args, "confirmed": True})
    assert same_turn["status"] == "needs_confirmation"
    assert appointment_count(db, user) == 0

    # Next turn with different details: still not booked.
    next_tools, _ = tools_for(db, user, tracker.pending)
    changed = next_tools["book_appointment"].invoke(
        {**args, "slot_time": "11:00", "confirmed": True}
    )
    assert changed["status"] == "needs_confirmation"
    assert appointment_count(db, user) == 0

    # Next turn with identical details: booked.
    confirm_tools, confirm_tracker = tools_for(db, user, tracker.pending)
    booked = confirm_tools["book_appointment"].invoke(
        {**args, "confirmed": True}
    )
    assert booked["status"] == "booked"
    assert confirm_tracker.completed is True
    assert confirm_tracker.pending is None
    assert appointment_count(db, user) == 1


def test_booked_slot_is_hidden_and_double_booking_rejected(db):
    user = make_user(db)
    doctor = make_doctor(db)

    booked = book_and_confirm(db, user, doctor)
    assert booked["status"] == "booked"

    tools, _ = tools_for(db, user)
    slots = tools["get_available_slots"].invoke(
        {"doctor_id": doctor.id, "slot_date": future_date()}
    )
    assert "10:00" not in slots["available_slots"]

    other_user = make_user(db, name="Someone Else")
    other_tools, _ = tools_for(db, other_user)
    result = other_tools["book_appointment"].invoke(book_args(doctor.id))
    assert "already booked" in result["error"].lower()


def test_invalid_booking_requests_are_rejected(db):
    user = make_user(db)
    doctor = make_doctor(db)
    tools, tracker = tools_for(db, user)

    past = (datetime.now(IST) - timedelta(days=2)).date().isoformat()
    assert "past" in tools["book_appointment"].invoke(
        book_args(doctor.id, slot_date=past)
    )["error"].lower()

    assert "06:00 pm" in tools["book_appointment"].invoke(
        book_args(doctor.id, slot_time="20:00")
    )["error"].lower()

    assert "patient_phone" in tools["book_appointment"].invoke(
        book_args(doctor.id, patient_phone="123")
    )["error"]

    assert "error" in tools["book_appointment"].invoke(
        book_args(doctor.id, slot_time="10:17")
    )

    assert "error" in tools["book_appointment"].invoke(
        book_args(999999)
    )

    assert tracker.pending is None
    assert appointment_count(db, user) == 0


def test_cannot_cancel_another_users_appointment(db):
    owner = make_user(db, name="Owner")
    intruder = make_user(db, name="Intruder")
    doctor = make_doctor(db)

    book_and_confirm(db, owner, doctor)
    appointment = (
        db.query(Appointment).filter(Appointment.user_id == owner.id).one()
    )

    tools, _ = tools_for(db, intruder)
    result = tools["cancel_my_appointment"].invoke(
        {"appointment_id": appointment.id, "confirmed": False}
    )
    assert "not found" in result["error"].lower()

    assert tools["list_my_appointments"].invoke({}) == []


def test_cancel_requires_confirmation_then_cancels(db):
    user = make_user(db)
    doctor = make_doctor(db)
    book_and_confirm(db, user, doctor)
    appointment = (
        db.query(Appointment).filter(Appointment.user_id == user.id).one()
    )

    tools, tracker = tools_for(db, user)
    listed = tools["list_my_appointments"].invoke({})
    assert listed[0]["appointment_id"] == appointment.id

    args = {"appointment_id": appointment.id, "confirmed": False}
    proposal = tools["cancel_my_appointment"].invoke(args)
    assert proposal["status"] == "needs_confirmation"

    db.expire_all()
    assert db.get(Appointment, appointment.id).status == "scheduled"

    confirm_tools, _ = tools_for(db, user, tracker.pending)
    done = confirm_tools["cancel_my_appointment"].invoke(
        {**args, "confirmed": True}
    )
    assert done["status"] == "cancelled"

    db.expire_all()
    assert db.get(Appointment, appointment.id).status == "cancelled"
    assert tools["list_my_appointments"].invoke({}) == []


def test_reschedule_requires_confirmation_then_moves(db):
    user = make_user(db)
    doctor = make_doctor(db)
    book_and_confirm(db, user, doctor)
    appointment = (
        db.query(Appointment).filter(Appointment.user_id == user.id).one()
    )

    args = {
        "appointment_id": appointment.id,
        "new_date": future_date(),
        "new_time": "15:30",
        "confirmed": False,
    }

    tools, tracker = tools_for(db, user)
    proposal = tools["reschedule_my_appointment"].invoke(args)
    assert proposal["status"] == "needs_confirmation"

    confirm_tools, _ = tools_for(db, user, tracker.pending)
    done = confirm_tools["reschedule_my_appointment"].invoke(
        {**args, "confirmed": True}
    )
    assert done["status"] == "rescheduled"

    db.expire_all()
    moved = db.get(Appointment, appointment.id)
    assert moved.appointment_at.astimezone(IST).strftime("%H:%M") == "15:30"


# ---------- graph tests with a scripted fake LLM ----------


class ScriptedLLM:
    """Returns pre-scripted responses; an Exception item is raised."""

    def __init__(self, script):
        self.script = list(script)

    def bind_tools(self, tools):
        return self

    def invoke(self, messages):
        item = self.script.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def tool_call(name, args=None, call_id="call-1") -> AIMessage:
    return AIMessage(
        content="",
        tool_calls=[{"name": name, "args": args or {}, "id": call_id}],
    )


@pytest.fixture
def graph(monkeypatch):
    monkeypatch.setattr(appointment_agent, "require_llm_credentials", lambda: None)

    def fail_if_called(**kwargs):
        raise AssertionError("Knowledge assistant should not be called")

    monkeypatch.setattr(
        support_agent, "generate_support_answer", fail_if_called
    )

    return support_agent.build_support_agent(MemorySaver())


def use_llm(monkeypatch, script) -> ScriptedLLM:
    llm = ScriptedLLM(script)
    monkeypatch.setattr(appointment_agent, "build_llm", lambda: llm)
    return llm


def ask(graph, db, user, question, conversation_id="conv-1") -> dict:
    return support_agent.run_support_agent(
        db=db,
        question=question,
        user_id=user.id,
        conversation_id=conversation_id,
        agent=graph,
    )


def test_multi_turn_booking_through_the_agent(db, graph, monkeypatch):
    user = make_user(db)
    doctor = make_doctor(db)
    args = book_args(doctor.id)

    # Turn 1: the keyword routes to the appointment assistant.
    llm = use_llm(
        monkeypatch,
        [
            tool_call("list_doctors"),
            AIMessage(content="Which doctor and date would you like?"),
        ],
    )
    first = ask(graph, db, user, "I want to book an appointment")
    assert first["intent"] == "appointment"
    assert first["mode"] == "appointment"
    assert "which doctor" in first["answer"].lower()

    # Turn 2: no keywords, but the flow is active so it stays sticky.
    llm = use_llm(
        monkeypatch,
        [
            tool_call("book_appointment", args),
            AIMessage(content="Please confirm: 10:00 with Dr. Agent Test."),
        ],
    )
    second = ask(graph, db, user, "Rahul Sharma 9876543210, 10 in the morning")
    assert second["intent"] == "appointment"
    assert "confirm" in second["answer"].lower()
    assert appointment_count(db, user) == 0
    assert llm.script == []

    # Turn 3: "yes" completes the booking.
    use_llm(
        monkeypatch,
        [
            tool_call("book_appointment", {**args, "confirmed": True}),
            AIMessage(content="Your appointment is booked."),
        ],
    )
    third = ask(graph, db, user, "yes")
    assert third["intent"] == "appointment"
    assert appointment_count(db, user) == 1

    # Turn 4: flow is finished, so general questions use the knowledge path.
    monkeypatch.setattr(
        support_agent,
        "generate_support_answer",
        lambda **kwargs: {
            "answer": "Refunds take 5 days.",
            "sources": [],
            "mode": "llm",
        },
    )
    fourth = ask(graph, db, user, "What is your refund policy?")
    assert fourth["intent"] == "knowledge"
    assert fourth["answer"] == "Refunds take 5 days."


def test_non_appointment_question_is_handed_to_knowledge(db, graph, monkeypatch):
    user = make_user(db)

    use_llm(monkeypatch, [tool_call("not_appointment_related")])
    monkeypatch.setattr(
        support_agent,
        "generate_support_answer",
        lambda **kwargs: {
            "answer": "Consultation fees are refundable within 7 days.",
            "sources": [{"title": "Refunds"}],
            "mode": "llm",
        },
    )

    result = ask(graph, db, user, "What is the doctor consultation refund policy?")

    assert result["intent"] == "knowledge"
    assert result["mode"] == "llm"
    assert "refundable" in result["answer"]
    assert result["sources"] == [{"title": "Refunds"}]


def test_model_cannot_confirm_in_the_same_turn(db, graph, monkeypatch):
    user = make_user(db)
    doctor = make_doctor(db)
    args = book_args(doctor.id)

    use_llm(
        monkeypatch,
        [
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "book_appointment", "args": args, "id": "a"},
                    {
                        "name": "book_appointment",
                        "args": {**args, "confirmed": True},
                        "id": "b",
                    },
                ],
            ),
            AIMessage(content="Please confirm the booking."),
        ],
    )

    result = ask(graph, db, user, "Book an appointment tomorrow at 10")

    assert result["mode"] == "appointment"
    assert appointment_count(db, user) == 0


def test_llm_quota_error_returns_safe_message(db, graph, monkeypatch):
    user = make_user(db)

    use_llm(
        monkeypatch,
        [
            genai_errors.ClientError(
                429,
                {"error": {"code": 429, "message": "Quota exceeded",
                           "status": "RESOURCE_EXHAUSTED"}},
            )
        ],
    )

    result = ask(graph, db, user, "I need an appointment")

    assert result["mode"] == "service_unavailable"
    assert "temporarily unavailable" in result["answer"].lower()


def test_tool_loop_gives_up_after_max_rounds(db, graph, monkeypatch):
    user = make_user(db)

    use_llm(
        monkeypatch,
        [tool_call("list_doctors", call_id=f"c{i}")
         for i in range(appointment_agent.MAX_TOOL_ROUNDS)],
    )

    result = ask(graph, db, user, "Book an appointment")

    assert result["answer"] == appointment_agent.STUCK_MESSAGE
