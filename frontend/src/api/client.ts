import type {
  Appointment,
  Doctor,
  DoctorAvailability,
  KnowledgeAskResponse,
  KnowledgeIngestResponse,
  SupportTicket,
  TicketPriority,
  TicketStatus,
  TokenResponse,
  User,
  VoiceTranscribeResponse,
} from "../types/api";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");
const TOKEN_KEY = "auravoice_access_token";

let onUnauthorizedHandler: (() => void) | null = null;

export function setOnUnauthorized(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  requiresAuth = true,
): Promise<T> {
  const headers = new Headers(options.headers ?? {});
  const isFormData = options.body instanceof FormData;

  if (!isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (requiresAuth) {
    const token = getStoredToken();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (response.status === 401 && requiresAuth && onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }

  let data: unknown = null;
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    data = await response.json();
  } else {
    const text = await response.text();
    data = text ? { detail: text } : null;
  }

  if (!response.ok) {
    const detail =
      typeof data === "object" && data !== null && "detail" in data
        ? formatDetail((data as { detail: unknown }).detail)
        : `Request failed with status ${response.status}`;
    throw new ApiError(response.status, detail);
  }

  return data as T;
}

function formatDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === "object" && item !== null && "msg" in item) {
          const loc = Array.isArray((item as { loc?: unknown[] }).loc)
            ? (item as { loc: unknown[] }).loc.slice(1).join(".")
            : "";
          const msg = String((item as { msg: unknown }).msg);
          return loc ? `${loc}: ${msg}` : msg;
        }
        return JSON.stringify(item);
      })
      .join("; ");
  }
  return "Request failed";
}

export const api = {
  health(): Promise<{ status: string }> {
    return request("/health", { method: "GET" }, false);
  },

  register(payload: {
    full_name: string;
    email: string;
    password: string;
  }): Promise<User> {
    return request(
      "/auth/register",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      false,
    );
  },

  login(payload: { email: string; password: string }): Promise<TokenResponse> {
    return request(
      "/auth/login",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      false,
    );
  },

  me(): Promise<User> {
    return request("/auth/me", { method: "GET" });
  },

  transcribeAudio(audioBlob: Blob, filename = "recording.webm"): Promise<VoiceTranscribeResponse> {
    const formData = new FormData();
    formData.append("audio", audioBlob, filename);
    return request("/voice/transcribe", {
      method: "POST",
      body: formData,
    });
  },

  getVoiceStreamUrl(endpointingMs?: number): string {
    const token = getStoredToken() ?? "";
    const base = API_BASE || window.location.origin;
    const wsBase = base.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    const params = new URLSearchParams({ token });
    if (endpointingMs) {
      params.set("endpointing", String(endpointingMs));
    }
    return `${wsBase}/voice/stream?${params.toString()}`;
  },

  async synthesizeSpeech(text: string, model?: string): Promise<Blob> {
    const token = getStoredToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    const response = await fetch(`${API_BASE}/voice/tts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text, model: model ?? null }),
    });
    if (!response.ok) {
      throw new ApiError(response.status, "Text-to-speech request failed.");
    }
    return response.blob();
  },

  askAgent(payload: {
    question: string;
    limit?: number;
    conversation_id?: string | null;
  }): Promise<KnowledgeAskResponse> {
    return request("/knowledge/ask", {
      method: "POST",
      body: JSON.stringify({
        question: payload.question,
        limit: payload.limit ?? 3,
        conversation_id: payload.conversation_id ?? null,
      }),
    });
  },

  async askAgentStream(
    payload: {
      question: string;
      limit?: number;
      conversation_id?: string | null;
    },
    callbacks: {
      onToken: (token: string) => void;
      onDone: (res: KnowledgeAskResponse) => void;
      onError?: (detail: string) => void;
    },
  ): Promise<void> {
    const token = getStoredToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const response = await fetch(`${API_BASE}/knowledge/ask/stream`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        question: payload.question,
        limit: payload.limit ?? 3,
        conversation_id: payload.conversation_id ?? null,
      }),
    });

    if (!response.ok || !response.body) {
      throw new ApiError(response.status, "Streaming request failed.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";

      for (const part of parts) {
        let eventName = "message";
        let dataLine = "";
        for (const line of part.split("\n")) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLine += line.slice(5).trim();
          }
        }
        if (!dataLine) continue;
        const parsed = JSON.parse(dataLine);
        if (eventName === "token" && parsed.token) {
          callbacks.onToken(parsed.token);
        } else if (eventName === "done") {
          callbacks.onDone(parsed as KnowledgeAskResponse);
        } else if (eventName === "error") {
          callbacks.onError?.(parsed.detail || "Streaming error");
        }
      }
    }
  },

  ingestKnowledge(payload: {
    title: string;
    text: string;
    source?: string | null;
  }): Promise<KnowledgeIngestResponse> {
    return request("/knowledge/ingest", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  listDoctors(): Promise<Doctor[]> {
    return request("/doctors/", { method: "GET" }, false);
  },

  createDoctor(payload: {
    name: string;
    specialty: string;
    email?: string | null;
  }): Promise<Doctor> {
    return request("/doctors/", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  getDoctorAvailability(
    doctorId: number,
    selectedDate: string,
  ): Promise<DoctorAvailability> {
    const params = new URLSearchParams({ selected_date: selectedDate });
    return request(`/doctors/${doctorId}/availability?${params.toString()}`, {
      method: "GET",
    });
  },

  listAppointments(): Promise<Appointment[]> {
    return request("/appointments/", { method: "GET" });
  },

  cancelAppointment(appointmentId: number): Promise<Appointment> {
    return request(`/appointments/${appointmentId}/cancel`, {
      method: "PATCH",
    });
  },

  rescheduleAppointment(
    appointmentId: number,
    payload: { appointment_at: string; duration_minutes?: number },
  ): Promise<Appointment> {
    return request(`/appointments/${appointmentId}/reschedule`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  listTickets(): Promise<SupportTicket[]> {
    return request("/tickets", { method: "GET" });
  },

  createTicket(payload: {
    customer_name: string;
    customer_email: string;
    subject: string;
    description: string;
    priority: TicketPriority;
  }): Promise<SupportTicket> {
    return request("/tickets", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateTicket(
    ticketId: number,
    payload: { status?: TicketStatus; priority?: TicketPriority },
  ): Promise<SupportTicket> {
    return request(`/tickets/${ticketId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  deleteTicket(ticketId: number): Promise<{ message: string; ticket_id: number }> {
    return request(`/tickets/${ticketId}`, {
      method: "DELETE",
    });
  },

  getTelephonyStatus(): Promise<import("../types/api").TelephonyStatus> {
    return request("/telephony/status", { method: "GET" });
  },

  listCallLogs(): Promise<{ calls: import("../types/api").PhoneCallLog[] }> {
    return request("/telephony/calls", { method: "GET" });
  },

  simulateCall(payload: {
    caller_number: string;
    utterance: string;
    conversation_id?: string | null;
  }): Promise<import("../types/api").SimulateCallResponse> {
    return request("/telephony/simulate", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  configureTwilioWebhook(payload: {
    phone_sid: string;
    public_base_url: string;
  }): Promise<{ status: string; phone_number: string; voice_url: string }> {
    return request("/telephony/twilio/configure-webhook", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  placeTwilioCall(payload: {
    to_number: string;
    from_number?: string | null;
    public_base_url?: string | null;
  }): Promise<{
    call_sid: string;
    from_number: string;
    to_number: string;
    status: string;
  }> {
    return request("/telephony/twilio/call", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  hangupTwilioCall(call_sid: string): Promise<{ call_sid: string; status: string }> {
    return request("/telephony/twilio/hangup", {
      method: "POST",
      body: JSON.stringify({ call_sid }),
    });
  },
};
