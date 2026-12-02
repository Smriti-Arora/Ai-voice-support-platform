from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class AppointmentCreate(BaseModel):
    patient_name: str = Field(min_length=2, max_length=100)
    patient_phone: str = Field(min_length=7, max_length=30)
    patient_email: EmailStr | None = None
    doctor_id: int | None = None

    appointment_at: datetime
    duration_minutes: int = Field(default=30, ge=15, le=120)

    reason: str | None = Field(default=None, max_length=2000)


class AppointmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int | None
    doctor_id: int | None
    patient_name: str
    patient_phone: str
    patient_email: EmailStr | None
    appointment_at: datetime
    duration_minutes: int
    reason: str | None
    status: str
    created_at: datetime
    updated_at: datetime

class AppointmentReschedule(BaseModel):
    appointment_at: datetime
    duration_minutes: int = Field(
        default=30,
        ge=15,
        le=120,
    )