"""Tools the appointment assistant can call.

Every tool is bound to one authenticated user and one DB session, so the
model can never read or change another user's data. Actions that change
data (book, cancel, reschedule) require a confirmation handshake enforced
in code, not only in the prompt:

1. The first call returns a summary and records the action as "pending".
2. The action only executes if the *same* action was already pending from
   an earlier turn and the model passes confirmed=True.
"""

import logging
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from langchain_core.tools import tool
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.models.appointment import Appointment
from app.models.doctor import Doctor
from app.models.user import User
from app.schemas.appointment import AppointmentCreate, AppointmentReschedule
from app.services.appointment_service import (
    IST,
    cancel_appointment_service,
    create_appointment_service,
    reschedule_appointment_service,
    validate_clinic_hours,
)
from app.services.availability_service import (
    SLOT_DURATION_MINUTES,
    get_available_doctor_slots,
)

logger = logging.getLogger(__name__)


class ActionTracker:
    """Tracks pending confirmations and flow state for one agent turn."""

    def __init__(self, previous_pending: dict | None = None):
        self.previous_pending = previous_pending
        self.pending = previous_pending
        self.completed = False
        self.handoff = False

    def is_confirmed(self, action: dict, confirmed: bool) -> bool:
        return bool(confirmed) and self.previous_pending == action

    def propose(self, action: dict) -> None:
        self.pending = action

    def finish(self) -> None:
        self.pending = None
        self.completed = True


def format_local(moment: datetime) -> str:
    return moment.astimezone(IST).strftime("%A, %d %B %Y at %I:%M %p IST")


def _parse_ist(slot_date: str, slot_time: str) -> datetime:
    try:
        selected_date = date.fromisoformat(slot_date.strip())
        selected_time = datetime.strptime(slot_time.strip(), "%H:%M").time()
    except ValueError as exc:
        raise ValueError(
            "Date must be YYYY-MM-DD and time must be HH:MM (24-hour, IST)."
        ) from exc

    if selected_time.minute % SLOT_DURATION_MINUTES != 0:
        raise ValueError(
            "Slots start on the hour or half hour (for example 10:00 or 10:30)."
        )

    return datetime.combine(selected_date, selected_time, tzinfo=IST)


def _slot_problem(
    db: Session,
    start: datetime,
    duration_minutes: int,
    doctor_id: int | None,
    exclude_id: int | None = None,
) -> str | None:
    if start <= datetime.now(timezone.utc):
        return "That time is in the past."

    try:
        validate_clinic_hours(start, duration_minutes)
    except HTTPException as exc:
        return str(exc.detail)

    end = start + timedelta(minutes=duration_minutes)

    query = db.query(Appointment).filter(
        Appointment.doctor_id == doctor_id,
        Appointment.status != "cancelled",
        Appointment.appointment_at < end,
        Appointment.appointment_end > start,
    )

    if exclude_id is not None:
        query = query.filter(Appointment.id != exclude_id)

    if query.first() is not None:
        return "That slot is already booked."

    return None


def _validation_message(exc: ValidationError) -> str:
    parts = []
    for error in exc.errors():
        field = ".".join(str(part) for part in error.get("loc", ()))
        parts.append(f"{field}: {error.get('msg')}")
    return "Invalid details - " + "; ".join(parts)


CONFIRM_INSTRUCTION = (
    "Show this summary to the user and ask them to confirm. Only after the "
    "user replies yes in their NEXT message, call this tool again with "
    "identical arguments and confirmed=true."
)


def build_appointment_tools(
    db: Session,
    user: User,
    tracker: ActionTracker,
) -> list:
    user_id = user.id

    def _owned_appointment(appointment_id: int) -> Appointment | None:
        return (
            db.query(Appointment)
            .filter(
                Appointment.id == appointment_id,
                Appointment.user_id == user_id,
            )
            .first()
        )

    def _doctor_name(doctor_id: int | None) -> str:
        if doctor_id is None:
            return "Unassigned"
        doctor = db.get(Doctor, doctor_id)
        return doctor.name if doctor else "Unknown doctor"

    @tool
    def list_doctors() -> list[dict]:
        """List the active doctors (id, name, specialty). Use this to find
        doctor ids before checking slots or booking."""
        doctors = (
            db.query(Doctor)
            .filter(Doctor.is_active.is_(True))
            .order_by(Doctor.name.asc())
            .all()
        )
        return [
            {"id": d.id, "name": d.name, "specialty": d.specialty}
            for d in doctors
        ]

    @tool
    def get_available_slots(doctor_id: int, slot_date: str) -> dict:
        """Get the free 30-minute slots for a doctor on one date.

        doctor_id: id from list_doctors.
        slot_date: date in YYYY-MM-DD format (clinic local time, IST).
        Returned slot times are 24-hour HH:MM in IST."""
        try:
            selected = date.fromisoformat(slot_date.strip())
        except ValueError:
            return {"error": "slot_date must be in YYYY-MM-DD format."}

        now_ist = datetime.now(IST)

        if selected < now_ist.date():
            return {"error": "That date is in the past."}

        try:
            result = get_available_doctor_slots(db, doctor_id, selected)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

        slots = result["available_slots"]

        if selected == now_ist.date():
            current = now_ist.strftime("%H:%M")
            slots = [slot for slot in slots if slot > current]

        return {
            "doctor_id": result["doctor_id"],
            "doctor_name": result["doctor_name"],
            "date": result["date"],
            "clinic_hours": result["clinic_hours"],
            "available_slots": slots,
        }

    @tool
    def list_my_appointments() -> list[dict]:
        """List the logged-in user's upcoming (not cancelled) appointments,
        including the appointment_id needed to cancel or reschedule."""
        rows = (
            db.query(Appointment)
            .filter(
                Appointment.user_id == user_id,
                Appointment.status != "cancelled",
                Appointment.appointment_end > datetime.now(timezone.utc),
            )
            .order_by(Appointment.appointment_at.asc())
            .all()
        )
        return [
            {
                "appointment_id": row.id,
                "doctor": _doctor_name(row.doctor_id),
                "when": format_local(row.appointment_at),
                "patient_name": row.patient_name,
                "status": row.status,
            }
            for row in rows
        ]

    @tool
    def book_appointment(
        doctor_id: int,
        slot_date: str,
        slot_time: str,
        patient_name: str,
        patient_phone: str,
        reason: str = "",
        confirmed: bool = False,
    ) -> dict:
        """Book an appointment for the logged-in user.

        doctor_id: id from list_doctors.
        slot_date: YYYY-MM-DD (IST). slot_time: HH:MM 24-hour (IST), taken
        from get_available_slots.
        patient_name and patient_phone: the patient's details.
        reason: optional visit reason.
        confirmed: leave false first to get a summary; set true only after
        the user explicitly agreed to that summary in a later message."""
        try:
            start = _parse_ist(slot_date, slot_time)
        except ValueError as exc:
            return {"error": str(exc)}

        doctor = (
            db.query(Doctor)
            .filter(Doctor.id == doctor_id, Doctor.is_active.is_(True))
            .first()
        )
        if doctor is None:
            return {"error": "Doctor not found or inactive."}

        try:
            payload = AppointmentCreate(
                patient_name=patient_name.strip(),
                patient_phone=patient_phone.strip(),
                patient_email=user.email,
                doctor_id=doctor_id,
                appointment_at=start,
                duration_minutes=SLOT_DURATION_MINUTES,
                reason=reason.strip() or None,
            )
        except ValidationError as exc:
            return {"error": _validation_message(exc)}

        problem = _slot_problem(db, start, SLOT_DURATION_MINUTES, doctor_id)
        if problem:
            return {"error": problem}

        action = {
            "type": "book",
            "doctor_id": doctor_id,
            "start": start.astimezone(timezone.utc).isoformat(),
            "patient_name": payload.patient_name,
            "patient_phone": payload.patient_phone,
        }

        if not tracker.is_confirmed(action, confirmed):
            tracker.propose(action)
            return {
                "status": "needs_confirmation",
                "summary": {
                    "doctor": doctor.name,
                    "specialty": doctor.specialty,
                    "when": format_local(start),
                    "duration_minutes": SLOT_DURATION_MINUTES,
                    "patient_name": payload.patient_name,
                    "patient_phone": payload.patient_phone,
                    "reason": payload.reason,
                },
                "instruction": CONFIRM_INSTRUCTION,
            }

        try:
            appointment = create_appointment_service(db, payload, user_id)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

        tracker.finish()
        return {
            "status": "booked",
            "appointment_id": appointment.id,
            "doctor": doctor.name,
            "when": format_local(appointment.appointment_at),
        }

    @tool
    def cancel_my_appointment(
        appointment_id: int,
        confirmed: bool = False,
    ) -> dict:
        """Cancel one of the logged-in user's appointments.

        appointment_id: id from list_my_appointments.
        confirmed: leave false first to get a summary; set true only after
        the user explicitly agreed in a later message."""
        appointment = _owned_appointment(appointment_id)

        if appointment is None:
            return {"error": "Appointment not found."}

        if appointment.status == "cancelled":
            return {"error": "That appointment is already cancelled."}

        action = {"type": "cancel", "appointment_id": appointment.id}

        if not tracker.is_confirmed(action, confirmed):
            tracker.propose(action)
            return {
                "status": "needs_confirmation",
                "summary": {
                    "appointment_id": appointment.id,
                    "doctor": _doctor_name(appointment.doctor_id),
                    "when": format_local(appointment.appointment_at),
                },
                "instruction": CONFIRM_INSTRUCTION,
            }

        try:
            cancel_appointment_service(db, appointment.id, user_id)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

        tracker.finish()
        return {"status": "cancelled", "appointment_id": appointment_id}

    @tool
    def reschedule_my_appointment(
        appointment_id: int,
        new_date: str,
        new_time: str,
        confirmed: bool = False,
    ) -> dict:
        """Move one of the logged-in user's appointments to a new time with
        the same doctor.

        appointment_id: id from list_my_appointments.
        new_date: YYYY-MM-DD (IST). new_time: HH:MM 24-hour (IST), taken
        from get_available_slots.
        confirmed: leave false first to get a summary; set true only after
        the user explicitly agreed in a later message."""
        appointment = _owned_appointment(appointment_id)

        if appointment is None:
            return {"error": "Appointment not found."}

        if appointment.status == "cancelled":
            return {"error": "A cancelled appointment cannot be rescheduled."}

        try:
            start = _parse_ist(new_date, new_time)
        except ValueError as exc:
            return {"error": str(exc)}

        problem = _slot_problem(
            db,
            start,
            appointment.duration_minutes,
            appointment.doctor_id,
            exclude_id=appointment.id,
        )
        if problem:
            return {"error": problem}

        action = {
            "type": "reschedule",
            "appointment_id": appointment.id,
            "start": start.astimezone(timezone.utc).isoformat(),
        }

        if not tracker.is_confirmed(action, confirmed):
            tracker.propose(action)
            return {
                "status": "needs_confirmation",
                "summary": {
                    "appointment_id": appointment.id,
                    "doctor": _doctor_name(appointment.doctor_id),
                    "from": format_local(appointment.appointment_at),
                    "to": format_local(start),
                },
                "instruction": CONFIRM_INSTRUCTION,
            }

        try:
            updated = reschedule_appointment_service(
                db,
                appointment.id,
                user_id,
                AppointmentReschedule(
                    appointment_at=start,
                    duration_minutes=appointment.duration_minutes,
                ),
            )
        except HTTPException as exc:
            return {"error": str(exc.detail)}

        tracker.finish()
        return {
            "status": "rescheduled",
            "appointment_id": updated.id,
            "when": format_local(updated.appointment_at),
        }

    @tool
    def not_appointment_related() -> dict:
        """Call this when the user's latest message is NOT about booking,
        viewing, cancelling or rescheduling an appointment (for example a
        question about policies, pricing or general support). The request
        is then passed to the knowledge assistant."""
        tracker.handoff = True
        return {"status": "handed_back_to_knowledge_assistant"}

    return [
        list_doctors,
        get_available_slots,
        list_my_appointments,
        book_appointment,
        cancel_my_appointment,
        reschedule_my_appointment,
        not_appointment_related,
    ]
