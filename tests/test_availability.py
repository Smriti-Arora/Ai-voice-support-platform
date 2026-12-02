from datetime import datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from app.main import app
from app.db.session import SessionLocal
from app.models.doctor import Doctor
from app.models.appointment import Appointment


client = TestClient(app)

IST = ZoneInfo("Asia/Kolkata")


def create_test_doctor():
    db = SessionLocal()

    try:
        doctor = Doctor(
            name="Availability Test Doctor",
            specialty="General Medicine",
            email=f"availability_{uuid4().hex}@example.com",
            is_active=True,
        )

        db.add(doctor)
        db.commit()
        db.refresh(doctor)

        return doctor.id

    finally:
        db.close()


def create_test_appointment(
    doctor_id,
    appointment_at,
    duration_minutes=30,
    status="scheduled",
):
    db = SessionLocal()

    try:
        appointment = Appointment(
            doctor_id=doctor_id,
            patient_name="Availability Test Patient",
            patient_phone="9876543210",
            appointment_at=appointment_at,
            appointment_end=appointment_at + timedelta(
                minutes=duration_minutes
            ),
            duration_minutes=duration_minutes,
            status=status,
        )

        db.add(appointment)
        db.commit()

    finally:
        db.close()


def test_get_doctor_availability():
    doctor_id = create_test_doctor()

    selected_date = (
        datetime.now(IST) + timedelta(days=5)
    ).date()

    response = client.get(
        f"/doctors/{doctor_id}/availability",
        params={"selected_date": selected_date.isoformat()},
    )

    assert response.status_code == 200

    data = response.json()

    assert data["doctor_id"] == doctor_id
    assert data["date"] == selected_date.isoformat()
    assert data["slot_duration_minutes"] == 30
    assert len(data["available_slots"]) == 18


def test_availability_excludes_booked_slot():
    doctor_id = create_test_doctor()

    selected_date = (
        datetime.now(IST) + timedelta(days=5)
    ).date()

    booked_time = datetime(
        selected_date.year,
        selected_date.month,
        selected_date.day,
        10,
        0,
        tzinfo=IST,
    )

    create_test_appointment(
        doctor_id=doctor_id,
        appointment_at=booked_time,
    )

    response = client.get(
        f"/doctors/{doctor_id}/availability",
        params={"selected_date": selected_date.isoformat()},
    )

    assert response.status_code == 200

    slots = response.json()["available_slots"]

    assert "10:00" not in slots
    assert "10:30" in slots


def test_availability_includes_cancelled_appointment_slot():
    doctor_id = create_test_doctor()

    selected_date = (
        datetime.now(IST) + timedelta(days=5)
    ).date()

    booked_time = datetime(
        selected_date.year,
        selected_date.month,
        selected_date.day,
        11,
        0,
        tzinfo=IST,
    )

    create_test_appointment(
        doctor_id=doctor_id,
        appointment_at=booked_time,
        status="cancelled",
    )

    response = client.get(
        f"/doctors/{doctor_id}/availability",
        params={"selected_date": selected_date.isoformat()},
    )

    assert response.status_code == 200

    slots = response.json()["available_slots"]

    assert "11:00" in slots


def test_availability_returns_404_for_invalid_doctor():
    selected_date = (
        datetime.now(IST) + timedelta(days=5)
    ).date()

    response = client.get(
        "/doctors/999999/availability",
        params={"selected_date": selected_date.isoformat()},
    )

    assert response.status_code == 404


def test_availability_returns_404_for_inactive_doctor():
    db = SessionLocal()

    try:
        doctor = Doctor(
            name="Inactive Test Doctor",
            specialty="General Medicine",
            email=f"inactive_{uuid4().hex}@example.com",
            is_active=False,
        )

        db.add(doctor)
        db.commit()
        db.refresh(doctor)

        doctor_id = doctor.id

    finally:
        db.close()

    selected_date = (
        datetime.now(IST) + timedelta(days=5)
    ).date()

    response = client.get(
        f"/doctors/{doctor_id}/availability",
        params={"selected_date": selected_date.isoformat()},
    )

    assert response.status_code == 404

def test_availability_excludes_slots_overlapping_long_appointment():
    doctor_id = create_test_doctor()

    selected_date = (
        datetime.now(IST) + timedelta(days=5)
    ).date()

    booked_time = datetime(
        selected_date.year,
        selected_date.month,
        selected_date.day,
        10,
        0,
        tzinfo=IST,
    )

    create_test_appointment(
        doctor_id=doctor_id,
        appointment_at=booked_time,
        duration_minutes=60,
    )

    response = client.get(
        f"/doctors/{doctor_id}/availability",
        params={"selected_date": selected_date.isoformat()},
    )

    assert response.status_code == 200

    slots = response.json()["available_slots"]

    assert "10:00" not in slots
    assert "10:30" not in slots
    assert "11:00" in slots