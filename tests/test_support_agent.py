
from app.agents.support_agent import classify_intent


def test_classifies_general_question_as_knowledge():
    result = classify_intent({
        "question": "What is your refund policy?"
    })
    assert result["intent"] == "knowledge"


def test_classifies_appointment_booking_as_appointment():
    result = classify_intent({
        "question": "I want to book an appointment"
    })
    assert result["intent"] == "appointment"


def test_classifies_reschedule_as_appointment():
    result = classify_intent({
        "question": "I need to reschedule my appointment"
    })
    assert result["intent"] == "appointment"


def test_follow_up_stays_in_active_appointment_flow():
    state = {"question": "tomorrow at 10 in the morning"}

    assert classify_intent(state)["intent"] == "knowledge"

    state["appointment_active"] = True
    assert classify_intent(state)["intent"] == "appointment"


def test_classifies_cancel_appointment_as_appointment():
    result = classify_intent({
        "question": "Please cancel my appointment"
    })
    assert result["intent"] == "appointment"


def test_classifies_ticket_request_as_ticket():
    result = classify_intent({
        "question": "Please raise a support ticket for billing"
    })
    assert result["intent"] == "ticket"


def test_follow_up_stays_in_active_ticket_flow():
    state = {"question": "yes please confirm"}
    assert classify_intent(state)["intent"] == "knowledge"

    state["ticket_active"] = True
    assert classify_intent(state)["intent"] == "ticket"
