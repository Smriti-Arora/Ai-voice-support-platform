
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.appointment import Appointment
from app.models.doctor import Doctor


IST = ZoneInfo("Asia/Kolkata")

CLINIC_OPEN = time(9, 0)
CLINIC_CLOSE = time(18, 0)
SLOT_DURATION_MINUTES = 30


def get_available_doctor_slots(
    db: Session,
    doctor_id: int,
    selected_date: date,
) -> dict:
    doctor = (
        db.query(Doctor)
        .filter(
            Doctor.id == doctor_id,
            Doctor.is_active.is_(True),
        )
        .first()
    )

    if not doctor:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Active doctor not found",
        )

    clinic_open = datetime.combine(
        selected_date,
        CLINIC_OPEN,
        tzinfo=IST,
    )

    clinic_close = datetime.combine(
        selected_date,
        CLINIC_CLOSE,
        tzinfo=IST,
    )

    existing_appointments = (
        db.query(Appointment)
        .filter(
            Appointment.doctor_id == doctor_id,
            Appointment.status != "cancelled",
            Appointment.appointment_at < clinic_close,
            Appointment.appointment_at
            >= clinic_open - timedelta(hours=2),
        )
        .all()
    )

    available_slots = []
    current_slot = clinic_open

    while current_slot + timedelta(
        minutes=SLOT_DURATION_MINUTES
    ) <= clinic_close:

        slot_end = current_slot + timedelta(
            minutes=SLOT_DURATION_MINUTES
        )

        is_booked = any(
            appointment.appointment_at < slot_end
            and appointment.appointment_at
            + timedelta(minutes=appointment.duration_minutes)
            > current_slot
            for appointment in existing_appointments
        )

        if not is_booked:
            available_slots.append(
                current_slot.strftime("%H:%M")
            )

        current_slot += timedelta(
            minutes=SLOT_DURATION_MINUTES
        )

    return {
        "doctor_id": doctor.id,
        "doctor_name": doctor.name,
        "specialty": doctor.specialty,
        "date": selected_date.isoformat(),
        "clinic_hours": "09:00 AM - 06:00 PM",
        "slot_duration_minutes": SLOT_DURATION_MINUTES,
        "available_slots": available_slots,
    }
