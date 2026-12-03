import asyncio
import base64
import hashlib
import hmac
import json
from collections import deque
from datetime import datetime, timezone
from urllib.parse import urlencode
from uuid import uuid4

import httpx
import websockets
from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.agents.support_agent import run_support_agent
from app.api.deps import get_current_user
from app.core.config import settings
from app.db.session import SessionLocal, get_db
from app.models.user import User
from app.services.text_to_speech import TextToSpeechError, stream_speech_aura

router = APIRouter(prefix="/telephony", tags=["Phone Calls (Telephony)"])

# In-memory ring buffer of recent phone calls for the admin console
_CALL_LOGS: deque[dict] = deque(maxlen=50)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _upsert_call_log(
    call_sid: str,
    provider: str,
    caller_number: str,
    status: str,
    turn: dict | None = None,
) -> dict:
    for entry in _CALL_LOGS:
        if entry["call_sid"] == call_sid:
            entry["status"] = status
            entry["updated_at"] = _now_iso()
            if turn:
                entry["turns"].append(turn)
            return entry

    entry = {
        "call_sid": call_sid,
        "provider": provider,
        "caller_number": caller_number,
        "status": status,
        "started_at": _now_iso(),
        "updated_at": _now_iso(),
        "turns": [turn] if turn else [],
    }
    _CALL_LOGS.appendleft(entry)
    return entry


def _resolve_ws_base(request: Request) -> str:
    if settings.PUBLIC_BASE_URL:
        base = settings.PUBLIC_BASE_URL.rstrip("/")
        return base.replace("https://", "wss://").replace("http://", "ws://")
    scheme = "wss" if request.url.scheme == "https" else "ws"
    host = request.headers.get("host") or request.url.netloc
    return f"{scheme}://{host}"


def _resolve_http_base(request: Request) -> str:
    if settings.PUBLIC_BASE_URL:
        return settings.PUBLIC_BASE_URL.rstrip("/")
    return f"{request.url.scheme}://{request.headers.get('host') or request.url.netloc}"


def _get_default_clinic_user_id(db: Session) -> int:
    user = db.query(User).order_by(User.id.asc()).first()
    return user.id if user else 1


def _build_telephony_dg_url(encoding: str, sample_rate: int = 8000) -> str:
    params: dict[str, str] = {
        "model": settings.DEEPGRAM_MODEL,
        "encoding": encoding,
        "sample_rate": str(sample_rate),
        "channels": "1",
        "smart_format": "true",
        "punctuate": "true",
        "interim_results": "true",
        "endpointing": str(settings.DEEPGRAM_ENDPOINTING_MS),
        "utterance_end_ms": "1000",
    }
    if settings.DEEPGRAM_LANGUAGE:
        params["language"] = settings.DEEPGRAM_LANGUAGE
    else:
        params["detect_language"] = "true"
    return f"wss://api.deepgram.com/v1/listen?{urlencode(params)}"


class SimulateCallRequest(BaseModel):
    caller_number: str = Field(default="+919876543210", min_length=3, max_length=30)
    utterance: str = Field(min_length=2, max_length=1000)
    conversation_id: str | None = None


class ConfigureTwilioWebhookRequest(BaseModel):
    phone_sid: str = Field(min_length=5, max_length=64)
    public_base_url: str = Field(min_length=8, max_length=500)


class OutboundTwilioCallRequest(BaseModel):
    to_number: str = Field(min_length=5, max_length=30)
    from_number: str | None = Field(default=None, max_length=30)
    public_base_url: str | None = Field(default=None, max_length=500)


class HangupTwilioCallRequest(BaseModel):
    call_sid: str = Field(min_length=5, max_length=64)


def _twilio_configured() -> bool:
    return bool(settings.TWILIO_ACCOUNT_SID and settings.TWILIO_AUTH_TOKEN)


async def _fetch_twilio_numbers() -> tuple[list[dict], str | None]:
    if not _twilio_configured():
        return [], None
    url = (
        f"https://api.twilio.com/2010-04-01/Accounts/"
        f"{settings.TWILIO_ACCOUNT_SID}/IncomingPhoneNumbers.json"
    )
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(
                url,
                auth=(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN),
            )
            resp.raise_for_status()
            data = resp.json()
        numbers = [
            {
                "sid": item.get("sid", ""),
                "phone_number": item.get("phone_number", ""),
                "friendly_name": item.get("friendly_name", ""),
                "voice_url": item.get("voice_url") or "",
            }
            for item in data.get("incoming_phone_numbers", [])
        ]
        return numbers, None
    except Exception as exc:
        return [], str(exc)


def _verify_twilio_signature(request: Request, form_params: dict[str, str]) -> bool:
    if not settings.TWILIO_VALIDATE_SIGNATURE or not settings.TWILIO_AUTH_TOKEN:
        return True
    signature = request.headers.get("X-Twilio-Signature", "")
    if not signature:
        return False
    base = f"{_resolve_http_base(request)}{request.url.path}"
    if request.url.query:
        base = f"{base}?{request.url.query}"
    payload = base + "".join(f"{k}{form_params[k]}" for k in sorted(form_params))
    digest = hmac.new(
        settings.TWILIO_AUTH_TOKEN.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    expected = base64.b64encode(digest).decode("ascii")
    return hmac.compare_digest(signature, expected)


@router.get("/status")
async def get_telephony_status(
    request: Request,
    current_user: User = Depends(get_current_user),
):
    http_base = _resolve_http_base(request)
    ws_base = _resolve_ws_base(request)
    twilio_numbers, twilio_error = await _fetch_twilio_numbers()
    detected_number = (
        settings.CLINIC_PHONE_NUMBER
        or settings.TWILIO_PHONE_NUMBER
        or (twilio_numbers[0]["phone_number"] if twilio_numbers else "")
        or "Not configured"
    )
    return {
        "provider": settings.TELEPHONY_PROVIDER,
        "clinic_phone_number": detected_number,
        "deepgram_ready": bool(settings.DEEPGRAM_API_KEY),
        "twilio_configured": _twilio_configured(),
        "twilio_numbers": twilio_numbers,
        "twilio_error": twilio_error,
        "exotel_configured": bool(settings.EXOTEL_SID and settings.EXOTEL_API_KEY),
        "webhooks": {
            "twilio_voice_url": f"{http_base}/telephony/twilio/voice",
            "twilio_stream_url": f"{ws_base}/telephony/twilio/stream",
            "exotel_voice_url": f"{http_base}/telephony/exotel/voice",
            "exotel_stream_url": f"{ws_base}/telephony/exotel/stream",
        },
    }


@router.post("/twilio/configure-webhook")
async def configure_twilio_webhook(
    payload: ConfigureTwilioWebhookRequest,
    current_user: User = Depends(get_current_user),
):
    if not _twilio_configured():
        raise HTTPException(
            status_code=400,
            detail="TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are not configured.",
        )
    base = payload.public_base_url.rstrip("/")
    voice_url = f"{base}/telephony/twilio/voice"
    url = (
        f"https://api.twilio.com/2010-04-01/Accounts/"
        f"{settings.TWILIO_ACCOUNT_SID}/IncomingPhoneNumbers/{payload.phone_sid}.json"
    )
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                url,
                auth=(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN),
                data={"VoiceUrl": voice_url, "VoiceMethod": "POST"},
            )
            resp.raise_for_status()
            data = resp.json()
        return {
            "status": "updated",
            "phone_number": data.get("phone_number"),
            "voice_url": data.get("voice_url"),
        }
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Twilio webhook update failed: {exc}") from exc


@router.post("/twilio/call")
async def place_twilio_outbound_call(
    payload: OutboundTwilioCallRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    if not _twilio_configured():
        raise HTTPException(
            status_code=400,
            detail="TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are not configured.",
        )

    from_number = payload.from_number or settings.TWILIO_PHONE_NUMBER or settings.CLINIC_PHONE_NUMBER
    if not from_number:
        numbers, _ = await _fetch_twilio_numbers()
        if numbers:
            from_number = numbers[0]["phone_number"]
    if not from_number:
        raise HTTPException(
            status_code=400,
            detail="No Twilio clinic phone number found. Buy/add a number in Twilio Console.",
        )

    base = (payload.public_base_url or _resolve_http_base(request)).rstrip("/")
    voice_url = f"{base}/telephony/twilio/voice"
    url = (
        f"https://api.twilio.com/2010-04-01/Accounts/"
        f"{settings.TWILIO_ACCOUNT_SID}/Calls.json"
    )
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                url,
                auth=(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN),
                data={
                    "To": payload.to_number,
                    "From": from_number,
                    "Url": voice_url,
                    "Method": "POST",
                },
            )
            resp.raise_for_status()
            data = resp.json()
        call_sid = data.get("sid", f"tw-{uuid4().hex[:10]}")
        _upsert_call_log(
            call_sid=call_sid,
            provider="twilio (outbound)",
            caller_number=payload.to_number,
            status=data.get("status", "queued"),
        )
        return {
            "call_sid": call_sid,
            "from_number": from_number,
            "to_number": payload.to_number,
            "status": data.get("status", "queued"),
        }
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Twilio outbound call failed: {exc}") from exc


@router.post("/twilio/hangup")
async def hangup_twilio_call(
    payload: HangupTwilioCallRequest,
    current_user: User = Depends(get_current_user),
):
    if not _twilio_configured():
        raise HTTPException(
            status_code=400,
            detail="TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are not configured.",
        )
    url = (
        f"https://api.twilio.com/2010-04-01/Accounts/"
        f"{settings.TWILIO_ACCOUNT_SID}/Calls/{payload.call_sid}.json"
    )
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                url,
                auth=(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN),
                data={"Status": "completed"},
            )
            resp.raise_for_status()
        _upsert_call_log(payload.call_sid, "twilio", "Outbound", "completed")
        return {"call_sid": payload.call_sid, "status": "completed"}
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Failed to hang up call: {exc}") from exc


@router.get("/calls")
def list_call_logs(current_user: User = Depends(get_current_user)):
    return {"calls": list(_CALL_LOGS)}


@router.post("/simulate")
def simulate_inbound_call(
    payload: SimulateCallRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    call_sid = payload.conversation_id or f"sim-{uuid4().hex[:10]}"
    try:
        result = run_support_agent(
            db=db,
            question=payload.utterance,
            user_id=current_user.id,
            limit=3,
            conversation_id=call_sid,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Call simulation failed: {exc}") from exc

    _upsert_call_log(
        call_sid=call_sid,
        provider=f"{settings.TELEPHONY_PROVIDER} (simulated)",
        caller_number=payload.caller_number,
        status="completed",
        turn={
            "caller": payload.utterance,
            "agent": result["answer"],
            "intent": result.get("intent"),
            "timestamp": _now_iso(),
        },
    )

    return {
        "call_sid": call_sid,
        "caller_number": payload.caller_number,
        "reply": result["answer"],
        "intent": result.get("intent"),
        "mode": result.get("mode"),
    }


@router.post("/twilio/voice")
async def twilio_inbound_voice(request: Request):
    """Twilio webhook when a caller dials the clinic's Twilio number."""
    form = await request.form()
    form_dict = {k: str(v) for k, v in form.items()}
    if not _verify_twilio_signature(request, form_dict):
        raise HTTPException(status_code=403, detail="Invalid Twilio signature.")

    call_sid = str(form.get("CallSid") or f"tw-{uuid4().hex[:10]}")
    caller = str(form.get("From") or "Unknown")

    _upsert_call_log(
        call_sid=call_sid,
        provider="twilio",
        caller_number=caller,
        status="in_progress",
    )

    stream_url = f"{_resolve_ws_base(request)}/telephony/twilio/stream"
    twiml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Aditi">Welcome to AuraVoice Clinic. Please tell me how I can help you today.</Say>
  <Connect>
    <Stream url="{stream_url}">
      <Parameter name="caller" value="{caller}" />
      <Parameter name="callSid" value="{call_sid}" />
    </Stream>
  </Connect>
</Response>"""
    return Response(content=twiml, media_type="application/xml")


@router.websocket("/twilio/stream")
async def twilio_media_stream(websocket: WebSocket):
    """Real-time bidirectional Twilio Media Stream <-> Deepgram STT + Agent + Aura TTS."""
    await websocket.accept()
    if not settings.DEEPGRAM_API_KEY:
        await websocket.close(code=1011, reason="DEEPGRAM_API_KEY is not configured.")
        return

    stream_sid: str | None = None
    call_sid = f"tw-{uuid4().hex[:10]}"
    caller_number = "Unknown"
    dg_url = _build_telephony_dg_url(encoding="mulaw", sample_rate=8000)
    dg_headers = {"Authorization": f"Token {settings.DEEPGRAM_API_KEY}"}
    final_parts: list[str] = []

    try:
        async with websockets.connect(dg_url, additional_headers=dg_headers) as dg_ws:
            async def twilio_to_deepgram():
                nonlocal stream_sid, call_sid, caller_number
                try:
                    while True:
                        raw = await websocket.receive_text()
                        event = json.loads(raw)
                        etype = event.get("event")
                        if etype == "start":
                            start_meta = event.get("start", {})
                            stream_sid = start_meta.get("streamSid")
                            call_sid = start_meta.get("callSid") or call_sid
                            custom = start_meta.get("customParameters") or {}
                            caller_number = custom.get("caller") or caller_number
                            _upsert_call_log(call_sid, "twilio", caller_number, "in_progress")
                        elif etype == "media":
                            payload_b64 = event.get("media", {}).get("payload")
                            if payload_b64:
                                await dg_ws.send(base64.b64decode(payload_b64))
                        elif etype == "stop":
                            _upsert_call_log(call_sid, "twilio", caller_number, "completed")
                            await dg_ws.send(json.dumps({"type": "CloseStream"}))
                            break
                except WebSocketDisconnect:
                    _upsert_call_log(call_sid, "twilio", caller_number, "completed")

            async def deepgram_to_agent_to_twilio():
                nonlocal final_parts
                try:
                    async for raw_msg in dg_ws:
                        data = json.loads(raw_msg)
                        msg_type = data.get("type")
                        if msg_type == "Results":
                            alt = data.get("channel", {}).get("alternatives", [{}])[0]
                            text = (alt.get("transcript") or "").strip()
                            if data.get("is_final") and text:
                                final_parts.append(text)
                            if data.get("speech_final") and final_parts:
                                utterance = " ".join(final_parts).strip()
                                final_parts = []
                                await _handle_phone_turn(
                                    websocket=websocket,
                                    stream_sid=stream_sid,
                                    call_sid=call_sid,
                                    provider="twilio",
                                    caller_number=caller_number,
                                    utterance=utterance,
                                    encoding="mulaw",
                                )
                        elif msg_type == "UtteranceEnd" and final_parts:
                            utterance = " ".join(final_parts).strip()
                            final_parts = []
                            await _handle_phone_turn(
                                websocket=websocket,
                                stream_sid=stream_sid,
                                call_sid=call_sid,
                                provider="twilio",
                                caller_number=caller_number,
                                utterance=utterance,
                                encoding="mulaw",
                            )
                except Exception:
                    pass

            await asyncio.gather(
                twilio_to_deepgram(),
                deepgram_to_agent_to_twilio(),
                return_exceptions=True,
            )
    except Exception:
        pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass


async def _handle_phone_turn(
    websocket: WebSocket,
    stream_sid: str | None,
    call_sid: str,
    provider: str,
    caller_number: str,
    utterance: str,
    encoding: str,
):
    def _run_agent():
        db = SessionLocal()
        try:
            user_id = _get_default_clinic_user_id(db)
            return run_support_agent(
                db=db,
                question=utterance,
                user_id=user_id,
                limit=3,
                conversation_id=call_sid,
            )
        finally:
            db.close()

    result = await run_in_threadpool(_run_agent)
    reply = result.get("answer", "I am sorry, I could not process that.")

    _upsert_call_log(
        call_sid=call_sid,
        provider=provider,
        caller_number=caller_number,
        status="in_progress",
        turn={
            "caller": utterance,
            "agent": reply,
            "intent": result.get("intent"),
            "timestamp": _now_iso(),
        },
    )

    try:
        async for audio_chunk in stream_speech_aura(
            text=reply,
            encoding=encoding,
            sample_rate=8000,
            container="none",
        ):
            frame = {
                "event": "media",
                "media": {
                    "payload": base64.b64encode(audio_chunk).decode("ascii"),
                },
            }
            if stream_sid:
                frame["streamSid"] = stream_sid
            await websocket.send_text(json.dumps(frame))
    except TextToSpeechError:
        pass


@router.api_route("/exotel/voice", methods=["GET", "POST"])
async def exotel_inbound_voice(request: Request):
    """Exotel Passthru / Voicebot webhook for incoming clinic calls."""
    params = dict(request.query_params)
    if request.method == "POST":
        try:
            form = await request.form()
            params.update({k: str(v) for k, v in form.items()})
        except Exception:
            pass

    call_sid = params.get("CallSid") or f"exo-{uuid4().hex[:10]}"
    caller = params.get("From") or params.get("CallFrom") or "Unknown"
    speech = (params.get("SpeechResult") or params.get("text") or "").strip()

    if not speech:
        _upsert_call_log(call_sid, "exotel", caller, "in_progress")
        return {
            "status": "connected",
            "call_sid": call_sid,
            "message": "Welcome to AuraVoice Clinic. Please speak after the beep.",
            "stream_url": f"{_resolve_ws_base(request)}/telephony/exotel/stream",
        }

    def _run():
        db = SessionLocal()
        try:
            return run_support_agent(
                db=db,
                question=speech,
                user_id=_get_default_clinic_user_id(db),
                limit=3,
                conversation_id=call_sid,
            )
        finally:
            db.close()

    result = await run_in_threadpool(_run)
    reply = result.get("answer", "")
    _upsert_call_log(
        call_sid=call_sid,
        provider="exotel",
        caller_number=caller,
        status="in_progress",
        turn={
            "caller": speech,
            "agent": reply,
            "intent": result.get("intent"),
            "timestamp": _now_iso(),
        },
    )
    return {"call_sid": call_sid, "reply": reply, "intent": result.get("intent")}


@router.websocket("/exotel/stream")
async def exotel_voicebot_stream(websocket: WebSocket):
    """Real-time Exotel Voicebot WebSocket (8kHz linear16 PCM) <-> Deepgram STT + Agent + Aura TTS."""
    await websocket.accept()
    if not settings.DEEPGRAM_API_KEY:
        await websocket.close(code=1011, reason="DEEPGRAM_API_KEY is not configured.")
        return

    stream_sid: str | None = None
    call_sid = f"exo-{uuid4().hex[:10]}"
    caller_number = "Unknown"
    dg_url = _build_telephony_dg_url(encoding="linear16", sample_rate=8000)
    dg_headers = {"Authorization": f"Token {settings.DEEPGRAM_API_KEY}"}
    final_parts: list[str] = []

    try:
        async with websockets.connect(dg_url, additional_headers=dg_headers) as dg_ws:
            async def exotel_to_deepgram():
                nonlocal stream_sid, call_sid, caller_number
                try:
                    while True:
                        raw = await websocket.receive_text()
                        event = json.loads(raw)
                        etype = event.get("event")
                        if etype == "start":
                            start_meta = event.get("start", {})
                            stream_sid = start_meta.get("stream_sid") or start_meta.get("streamSid")
                            call_sid = start_meta.get("call_sid") or start_meta.get("callSid") or call_sid
                            caller_number = start_meta.get("from") or caller_number
                            _upsert_call_log(call_sid, "exotel", caller_number, "in_progress")
                        elif etype == "media":
                            payload_b64 = event.get("media", {}).get("payload")
                            if payload_b64:
                                await dg_ws.send(base64.b64decode(payload_b64))
                        elif etype == "stop":
                            _upsert_call_log(call_sid, "exotel", caller_number, "completed")
                            await dg_ws.send(json.dumps({"type": "CloseStream"}))
                            break
                except WebSocketDisconnect:
                    _upsert_call_log(call_sid, "exotel", caller_number, "completed")

            async def deepgram_to_exotel():
                nonlocal final_parts
                try:
                    async for raw_msg in dg_ws:
                        data = json.loads(raw_msg)
                        msg_type = data.get("type")
                        if msg_type == "Results":
                            alt = data.get("channel", {}).get("alternatives", [{}])[0]
                            text = (alt.get("transcript") or "").strip()
                            if data.get("is_final") and text:
                                final_parts.append(text)
                            if (data.get("speech_final") or msg_type == "UtteranceEnd") and final_parts:
                                utterance = " ".join(final_parts).strip()
                                final_parts = []
                                await _handle_phone_turn(
                                    websocket=websocket,
                                    stream_sid=stream_sid,
                                    call_sid=call_sid,
                                    provider="exotel",
                                    caller_number=caller_number,
                                    utterance=utterance,
                                    encoding="linear16",
                                )
                except Exception:
                    pass

            await asyncio.gather(
                exotel_to_deepgram(),
                deepgram_to_exotel(),
                return_exceptions=True,
            )
    except Exception:
        pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass
