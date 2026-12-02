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
};
