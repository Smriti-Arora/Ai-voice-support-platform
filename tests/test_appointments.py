from datetime import datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from app.main import app
from app.db.session import SessionLocal
from app.models.doctor import Doctor
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

client = TestClient(app)

IST = ZoneInfo("Asia/Kolkata")
def create_authenticated_user():
    email = f"appointment_test_{uuid4().hex[:10]}@example.com"
    password = "TestPassword123!"

    register_response = client.post(
        "/auth/register",
        json={
            "full_name": "Appointment Test User",
            "email": email,
            "password": password,
        },
    )
    assert register_response.status_code == 201

    login_response = client.post(
        "/auth/login",
        json={"email": email, "password": password},
    )
    assert login_response.status_code == 200

    token = login_response.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def future_appointment_time():
    appointment_at = datetime.now(IST) + timedelta(days=3)
    return appointment_at.replace(
        hour=10,
        minute=0,
        second=0,
        microsecond=0,
    )


def create_appointment_payload():
    return {
        "patient_name": "Test Patient",
        "patient_phone": "9876543210",
        "patient_email": "patient@example.com",
        "doctor_id": None,
        "appointment_at": future_appointment_time().isoformat(),
        "duration_minutes": 30,
        "reason": "General consultation",
    }


def test_create_appointment():
    headers = create_authenticated_user()
    response = client.post(
        "/appointments/",
        json=create_appointment_payload(),
        headers=headers,
    )

    assert response.status_code == 201

    data = response.json()
    assert data["patient_name"] == "Test Patient"
    assert data["patient_phone"] == "9876543210"
    assert data["status"] == "scheduled"
    assert data["duration_minutes"] == 30
    assert "id" in data


def test_list_appointments():
    headers = create_authenticated_user()
    create_response = client.post(
        "/appointments/",
        json=create_appointment_payload(),
        headers=headers,
    )
    assert create_response.status_code == 201

    response = client.get("/appointments/", headers=headers)

    assert response.status_code == 200
    assert any(
        item["id"] == create_response.json()["id"]
        for item in response.json()
    )


def test_cancel_appointment():
    headers = create_authenticated_user()
    create_response = client.post(
        "/appointments/",
        json=create_appointment_payload(),
        headers=headers,
    )
    assert create_response.status_code == 201

    appointment_id = create_response.json()["id"]

    response = client.patch(
        f"/appointments/{appointment_id}/cancel", headers=headers,
    )

    assert response.status_code == 200
    assert response.json()["status"] == "cancelled"


def test_create_appointment_idempotency():
    auth_headers = create_authenticated_user()
    headers = {
        **auth_headers,
        "Idempotency-Key": f"test-{uuid4().hex}",
    }

    payload = create_appointment_payload()

    first_response = client.post(
        "/appointments/",
        json=payload,
        headers=headers,
    )

    second_response = client.post(
        "/appointments/",
        json=payload,
        headers=headers,
    )

    assert first_response.status_code == 201
    assert second_response.status_code == 201
    assert first_response.json()["id"] == second_response.json()["id"]

def test_reschedule_appointment():
    headers = create_authenticated_user()
    create_response = client.post(
        "/appointments/",
        json=create_appointment_payload(), headers=headers
    )

    assert create_response.status_code == 201

    appointment_id = create_response.json()["id"]

    new_appointment_at = (
        datetime.now(IST) + timedelta(days=5)
    ).replace(
        hour=12,
        minute=0,
        second=0,
        microsecond=0,
    )

    response = client.patch(
        f"/appointments/{appointment_id}/reschedule",
        json={
            "appointment_at": new_appointment_at.isoformat(),
            "duration_minutes": 45,
        },
        headers=headers,
    )

    assert response.status_code == 200

    data = response.json()
    assert data["id"] == appointment_id
    assert data["duration_minutes"] == 45

def test_reschedule_cancelled_appointment():
    headers = create_authenticated_user()
    create_response = client.post(
        "/appointments/",
        json=create_appointment_payload(), headers=headers
    )

    assert create_response.status_code == 201
    appointment_id = create_response.json()["id"]

    cancel_response = client.patch(
        f"/appointments/{appointment_id}/cancel", headers=headers,
    )
    assert cancel_response.status_code == 200

    new_appointment_at = (
        datetime.now(IST) + timedelta(days=6)
    ).replace(
        hour=12,
        minute=0,
        second=0,
        microsecond=0,
    )

    response = client.patch(
        f"/appointments/{appointment_id}/reschedule",
        json={
            "appointment_at": new_appointment_at.isoformat(),
            "duration_minutes": 30,
        },
        headers=headers,
    )

    assert response.status_code == 409

def test_create_appointment_outside_clinic_hours():
    headers = create_authenticated_user()
    appointment_at = (
        datetime.now(IST) + timedelta(days=4)
    ).replace(
        hour=20,
        minute=0,
        second=0,
        microsecond=0,
    )

    payload = create_appointment_payload()
    payload["appointment_at"] = appointment_at.isoformat()

    response = client.post(
        "/appointments/",
        json=payload,
        headers=headers,
    )

    assert response.status_code == 422
    assert "Appointments must be between" in response.json()["detail"]

def test_create_appointment_without_timezone():
    headers = create_authenticated_user()
    appointment_at = (
        datetime.now(IST) + timedelta(days=4)
    ).replace(
        hour=11,
        minute=0,
        second=0,
        microsecond=0,
        tzinfo=None,
    )

    payload = create_appointment_payload()
    payload["appointment_at"] = appointment_at.isoformat()

    response = client.post(
        "/appointments/",
        json=payload, headers=headers,
    )

    assert response.status_code == 422

def test_create_appointment_with_invalid_doctor():
    headers = create_authenticated_user()
    payload = create_appointment_payload()
    payload["doctor_id"] = 999999

    response = client.post(
        "/appointments/",
        json=payload, headers=headers,
    )

    assert response.status_code == 404
    assert response.json()["detail"] == "Doctor not found or inactive."

def test_prevent_overlapping_appointments_for_same_doctor():
    headers = create_authenticated_user()
    db = SessionLocal()

    try:
        doctor = Doctor(
            name="Test Doctor",
            specialty="General Medicine",
            email=f"doctor_{uuid4().hex}@example.com",
            is_active=True,
        )

        db.add(doctor)
        db.commit()
        db.refresh(doctor)

        doctor_id = doctor.id

    finally:
        db.close()

    payload = create_appointment_payload()
    payload["doctor_id"] = doctor_id

    first_response = client.post(
        "/appointments/",
        json=payload, headers=headers,
    )

    assert first_response.status_code == 201, first_response.json()

    second_payload = create_appointment_payload()
    second_payload["doctor_id"] = doctor_id
    second_payload["appointment_at"] = payload["appointment_at"]

    second_response = client.post(
        "/appointments/",
        json=second_payload, headers=headers,
    )

    assert second_response.status_code == 409
    assert "overlaps" in second_response.json()["detail"].lower()

def test_concurrent_bookings_prevent_double_booking():
    headers = create_authenticated_user()
    db = SessionLocal()
    try:
        doctor = Doctor(
            name="Concurrent Test Doctor",
            specialty="General Medicine",
            email=f"concurrent_{uuid4().hex}@example.com",
            is_active=True,
        )
        db.add(doctor)
        db.commit()
        db.refresh(doctor)
        doctor_id = doctor.id
    finally:
        db.close()

    payload = create_appointment_payload()
    payload["doctor_id"] = doctor_id

    barrier = Barrier(2)

    def book_appointment():
        barrier.wait()
        return client.post("/appointments/", json=payload, headers=headers,)

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [
            executor.submit(book_appointment),
            executor.submit(book_appointment),
        ]
        responses = [future.result() for future in futures]

    status_codes = sorted(response.status_code for response in responses)

    assert status_codes == [201, 409], [
        (response.status_code, response.json())
        for response in responses
    ]


def test_list_appointments_only_returns_current_users_appointments():
    user_a_headers = create_authenticated_user()
    user_b_headers = create_authenticated_user()

    create_response = client.post(
        "/appointments/",
        json=create_appointment_payload(),
        headers=user_a_headers,
    )
    assert create_response.status_code == 201
    appointment_id = create_response.json()["id"]

    user_a_response = client.get(
        "/appointments/",
        headers=user_a_headers,
    )
    user_b_response = client.get(
        "/appointments/",
        headers=user_b_headers,
    )

    assert user_a_response.status_code == 200
    assert user_b_response.status_code == 200

    assert any(
        item["id"] == appointment_id
        for item in user_a_response.json()
    )
    assert all(
        item["id"] != appointment_id
        for item in user_b_response.json()
    )


def test_other_user_cannot_cancel_appointment():
    owner_headers = create_authenticated_user()
    other_headers = create_authenticated_user()

    create_response = client.post(
        "/appointments/",
        json=create_appointment_payload(),
        headers=owner_headers,
    )
    assert create_response.status_code == 201
    appointment_id = create_response.json()["id"]

    response = client.patch(
        f"/appointments/{appointment_id}/cancel",
        headers=other_headers,
    )

    assert response.status_code == 404


def test_other_user_cannot_reschedule_appointment():
    owner_headers = create_authenticated_user()
    other_headers = create_authenticated_user()

    create_response = client.post(
        "/appointments/",
        json=create_appointment_payload(),
        headers=owner_headers,
    )
    assert create_response.status_code == 201
    appointment_id = create_response.json()["id"]

    new_time = (
        future_appointment_time() + timedelta(days=1)
    ).isoformat()

    response = client.patch(
        f"/appointments/{appointment_id}/reschedule",
        json={
            "appointment_at": new_time,
            "duration_minutes": 30,
        },
        headers=other_headers,
    )

    assert response.status_code == 404


def test_appointment_endpoints_require_authentication():
    response = client.get("/appointments/")

    assert response.status_code == 401

    response = client.post(
        "/appointments/",
        json=create_appointment_payload(),
    )

    assert response.status_code == 401
