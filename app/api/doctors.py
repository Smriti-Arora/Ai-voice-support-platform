
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.appointment import Appointment
from app.models.doctor import Doctor
from app.schemas.doctor import DoctorCreate, DoctorResponse
from app.services.availability_service import get_available_doctor_slots

router = APIRouter(prefix="/doctors", tags=["Doctors"])

IST = ZoneInfo("Asia/Kolkata")
CLINIC_OPEN = time(9, 0)
CLINIC_CLOSE = time(18, 0)
SLOT_DURATION_MINUTES = 30


@router.post(
    "/",
    response_model=DoctorResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_doctor(
    payload: DoctorCreate,
    db: Session = Depends(get_db),
):
    if payload.email:
        existing_doctor = (
            db.query(Doctor)
            .filter(Doctor.email == payload.email)
            .first()
        )

        if existing_doctor:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Doctor with this email already exists",
            )

    doctor = Doctor(
        name=payload.name,
        specialty=payload.specialty,
        email=payload.email,
    )

    db.add(doctor)
    db.commit()
    db.refresh(doctor)

    return doctor


@router.get("/", response_model=list[DoctorResponse])
def get_doctors(db: Session = Depends(get_db)):
    return db.query(Doctor).order_by(Doctor.name.asc()).all()


@router.get("/{doctor_id}/availability")
def get_doctor_availability(
    doctor_id: int,
    selected_date: date = Query(...),
    db: Session = Depends(get_db),
):
    return get_available_doctor_slots(
        db=db,
        doctor_id=doctor_id,
        selected_date=selected_date,
    )
