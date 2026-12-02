
from datetime import datetime, timezone, timedelta, time
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.appointment import Appointment
from app.models.doctor import Doctor
from app.schemas.appointment import AppointmentCreate, AppointmentReschedule


IST = ZoneInfo("Asia/Kolkata")
CLINIC_OPEN = time(9, 0)
CLINIC_CLOSE = time(18, 0)

OVERLAP_CONSTRAINT = "exclude_overlapping_doctor_appointments"


def validate_clinic_hours(
    appointment_at: datetime,
    duration_minutes: int,
) -> None:
    local_start = appointment_at.astimezone(IST)
    local_end = local_start + timedelta(minutes=duration_minutes)

    if (
        local_start.time() < CLINIC_OPEN
        or local_end.time() > CLINIC_CLOSE
        or local_start.date() != local_end.date()
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Appointments must be between 09:00 AM and 06:00 PM",
        )


def _raise_overlap_if_constraint(exc: IntegrityError) -> None:
    """Convert database exclusion-constraint conflicts into HTTP 409."""
    db_error = getattr(exc.orig, "diag", None)
    constraint_name = getattr(db_error, "constraint_name", None)

    if constraint_name == OVERLAP_CONSTRAINT:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This appointment time overlaps with an existing booking.",
        ) from exc


def create_appointment_service(
    db: Session,
    payload: AppointmentCreate,
    user_id: int,
    idempotency_key: str | None = None,
) -> Appointment:

    if payload.appointment_at.tzinfo is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="appointment_at must include a timezone",
        )

    appointment_at = payload.appointment_at.astimezone(timezone.utc)

    if appointment_at <= datetime.now(timezone.utc):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Appointment must be in the future",
        )

    if idempotency_key:
        existing = (
            db.query(Appointment)
            .filter(
                Appointment.idempotency_key == idempotency_key,
                Appointment.user_id == user_id,
            )
            .first()
        )

        if existing:
            return existing

    validate_clinic_hours(appointment_at, payload.duration_minutes)

    if payload.doctor_id is not None:
        doctor = (
            db.query(Doctor)
            .filter(
                Doctor.id == payload.doctor_id,
                Doctor.is_active.is_(True),
            )
            .first()
        )

        if doctor is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Doctor not found or inactive.",
            )

    appointment_end = appointment_at + timedelta(
        minutes=payload.duration_minutes
    )

    overlapping_appointment = (
        db.query(Appointment)
        .filter(
            Appointment.status != "cancelled",
            Appointment.doctor_id == payload.doctor_id,
            Appointment.appointment_at < appointment_end,
            Appointment.appointment_end > appointment_at,
        )
        .first()
    )

    if overlapping_appointment:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This appointment time overlaps with an existing booking.",
        )

    appointment = Appointment(
        user_id=user_id,
        patient_name=payload.patient_name,
        patient_phone=payload.patient_phone,
        patient_email=payload.patient_email,
        doctor_id=payload.doctor_id,
        appointment_at=appointment_at,
        appointment_end=appointment_end,
        duration_minutes=payload.duration_minutes,
        reason=payload.reason,
        status="scheduled",
        idempotency_key=idempotency_key,
    )

    db.add(appointment)

    try:
        db.commit()
        db.refresh(appointment)

    except IntegrityError as exc:
        db.rollback()
        _raise_overlap_if_constraint(exc)
        raise

    except Exception:
        db.rollback()
        raise

    return appointment


def cancel_appointment_service(
    db: Session,
    appointment_id: int,
    user_id: int,
) -> Appointment:
    appointment = (
        db.query(Appointment)
        .filter(
            Appointment.id == appointment_id,
            Appointment.user_id == user_id,
        )
        .first()
    )

    if appointment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Appointment not found",
        )

    if appointment.status == "cancelled":
        return appointment

    appointment.status = "cancelled"

    db.commit()
    db.refresh(appointment)

    return appointment


def reschedule_appointment_service(
    db: Session,
    appointment_id: int,
    user_id: int,
    payload: AppointmentReschedule,
) -> Appointment:
    appointment = (
        db.query(Appointment)
        .filter(
            Appointment.id == appointment_id,
            Appointment.user_id == user_id,
        )
        .first()
    )

    if appointment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Appointment not found",
        )

    if appointment.status == "cancelled":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cancelled appointment cannot be rescheduled",
        )

    if payload.appointment_at.tzinfo is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Appointment time must include a timezone",
        )

    new_start = payload.appointment_at.astimezone(timezone.utc)

    if new_start <= datetime.now(timezone.utc):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Appointment must be in the future",
        )

    validate_clinic_hours(new_start, payload.duration_minutes)

    new_end = new_start + timedelta(minutes=payload.duration_minutes)

    # Check for overlapping appointments, excluding the current one.
    conflict = (
        db.query(Appointment)
        .filter(
            Appointment.id != appointment_id,
            Appointment.doctor_id == appointment.doctor_id,
            Appointment.status != "cancelled",
            Appointment.appointment_at < new_end,
            Appointment.appointment_end > new_start,
        )
        .first()
    )

    if conflict:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="New appointment time overlaps with an existing booking",
        )

    appointment.appointment_at = new_start
    appointment.appointment_end = new_end
    appointment.duration_minutes = payload.duration_minutes

    try:
        db.commit()
        db.refresh(appointment)

    except IntegrityError as exc:
        db.rollback()
        _raise_overlap_if_constraint(exc)
        raise

    except Exception:
        db.rollback()
        raise

    return appointment
