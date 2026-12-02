from uuid import uuid4

from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def create_authenticated_user():
    email = f"ticket_test_{uuid4().hex[:10]}@example.com"
    password = "TestPassword123!"

    register_response = client.post(
        "/auth/register",
        json={
            "full_name": "Ticket Test User",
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


def create_ticket_payload():
    return {
        "customer_name": "Test Customer",
        "customer_email": "customer@example.com",
        "subject": "Test support ticket",
        "description": "Automated test ticket.",
        "priority": "high",
    }


def test_create_ticket():
    headers = create_authenticated_user()

    response = client.post(
        "/tickets",
        json=create_ticket_payload(),
        headers=headers,
    )

    assert response.status_code == 201
    data = response.json()
    assert data["customer_name"] == "Test Customer"
    assert data["customer_email"] == "customer@example.com"
    assert data["subject"] == "Test support ticket"
    assert data["status"] == "open"
    assert data["priority"] == "high"
    assert "id" in data


def test_create_ticket_requires_authentication():
    response = client.post(
        "/tickets",
        json=create_ticket_payload(),
    )

    assert response.status_code == 401


def test_create_ticket_invalid_priority():
    headers = create_authenticated_user()
    payload = create_ticket_payload()
    payload["priority"] = "super-urgent"

    response = client.post(
        "/tickets",
        json=payload,
        headers=headers,
    )

    assert response.status_code == 422


def test_get_nonexistent_ticket():
    headers = create_authenticated_user()

    response = client.get(
        "/tickets/999999999",
        headers=headers,
    )

    assert response.status_code == 404


def test_list_tickets_only_returns_current_users_tickets():
    user_a_headers = create_authenticated_user()
    user_b_headers = create_authenticated_user()

    create_response = client.post(
        "/tickets",
        json=create_ticket_payload(),
        headers=user_a_headers,
    )
    assert create_response.status_code == 201
    ticket_id = create_response.json()["id"]

    user_a_response = client.get(
        "/tickets",
        headers=user_a_headers,
    )
    user_b_response = client.get(
        "/tickets",
        headers=user_b_headers,
    )

    assert user_a_response.status_code == 200
    assert user_b_response.status_code == 200
    assert any(t["id"] == ticket_id for t in user_a_response.json())
    assert all(t["id"] != ticket_id for t in user_b_response.json())


def test_other_user_cannot_access_ticket():
    user_a_headers = create_authenticated_user()
    user_b_headers = create_authenticated_user()

    create_response = client.post(
        "/tickets",
        json=create_ticket_payload(),
        headers=user_a_headers,
    )
    assert create_response.status_code == 201
    ticket_id = create_response.json()["id"]

    response = client.get(
        f"/tickets/{ticket_id}",
        headers=user_b_headers,
    )

    assert response.status_code == 404


def test_update_ticket():
    headers = create_authenticated_user()

    create_response = client.post(
        "/tickets",
        json=create_ticket_payload(),
        headers=headers,
    )
    assert create_response.status_code == 201
    ticket_id = create_response.json()["id"]

    update_response = client.patch(
        f"/tickets/{ticket_id}",
        json={"status": "in_progress"},
        headers=headers,
    )

    assert update_response.status_code == 200
    assert update_response.json()["status"] == "in_progress"
    assert update_response.json()["priority"] == "high"


def test_other_user_cannot_update_ticket():
    owner_headers = create_authenticated_user()
    other_headers = create_authenticated_user()

    create_response = client.post(
        "/tickets",
        json=create_ticket_payload(),
        headers=owner_headers,
    )
    assert create_response.status_code == 201
    ticket_id = create_response.json()["id"]

    response = client.patch(
        f"/tickets/{ticket_id}",
        json={"status": "closed"},
        headers=other_headers,
    )

    assert response.status_code == 404


def test_delete_ticket():
    headers = create_authenticated_user()

    create_response = client.post(
        "/tickets",
        json=create_ticket_payload(),
        headers=headers,
    )
    assert create_response.status_code == 201
    ticket_id = create_response.json()["id"]

    delete_response = client.delete(
        f"/tickets/{ticket_id}",
        headers=headers,
    )

    assert delete_response.status_code == 200
    assert delete_response.json()["ticket_id"] == ticket_id

    get_response = client.get(
        f"/tickets/{ticket_id}",
        headers=headers,
    )
    assert get_response.status_code == 404


def test_other_user_cannot_delete_ticket():
    owner_headers = create_authenticated_user()
    other_headers = create_authenticated_user()

    create_response = client.post(
        "/tickets",
        json=create_ticket_payload(),
        headers=owner_headers,
    )
    assert create_response.status_code == 201
    ticket_id = create_response.json()["id"]

    response = client.delete(
        f"/tickets/{ticket_id}",
        headers=other_headers,
    )

    assert response.status_code == 404
