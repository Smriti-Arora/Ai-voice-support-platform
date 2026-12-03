
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api.routes import router
from app.core.config import settings
from app.api.voice import router as voice_router
from app.api.appointments import router as appointments_router
from app.api.doctors import router as doctors_router
from app.api.telephony import router as telephony_router
from app.db.checkpointer import connection_pool, checkpointer


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        connection_pool.open(wait=True)
        checkpointer.setup()
        print("LangGraph PostgreSQL checkpointer initialized")

        yield

    finally:
        connection_pool.close()
        print("LangGraph PostgreSQL connection pool closed")


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
FRONTEND_DIST_DIR = BASE_DIR.parent / "frontend" / "dist"

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

if (FRONTEND_DIST_DIR / "assets").is_dir():
    app.mount(
        "/assets",
        StaticFiles(directory=FRONTEND_DIST_DIR / "assets"),
        name="frontend-assets",
    )


@app.get("/", include_in_schema=False)
def serve_frontend():
    react_index = FRONTEND_DIST_DIR / "index.html"
    if react_index.is_file():
        return FileResponse(react_index)
    return FileResponse(STATIC_DIR / "index.html")


# Keep API routes after the frontend root route.
app.include_router(router)
app.include_router(voice_router)
app.include_router(appointments_router)
app.include_router(doctors_router)
app.include_router(telephony_router)
