export interface User {
  id: number;
  full_name: string;
  email: string;
  is_active: boolean;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface KnowledgeSource {
  title: string;
  source: string | null;
  chunk_index: number;
}

export interface KnowledgeAskResponse {
  answer: string;
  sources: KnowledgeSource[];
  mode: string;
  conversation_id: string;
  intent?: "appointment" | "ticket" | "knowledge" | string | null;
  needs_confirmation?: boolean;
  ui_action?: string | null;
}

export interface KnowledgeIngestResponse {
  message: string;
  title: string;
  chunks_created: number;
}

export interface VoiceTranscribeResponse {
  text?: string;
  transcript?: string;
  filename?: string;
}

export interface Doctor {
  id: number;
  name: string;
  specialty: string;
  email: string | null;
  is_active: boolean;
}

export interface DoctorAvailability {
  doctor_id: number;
  doctor_name: string;
  specialty: string;
  date: string;
  clinic_hours: string;
  slot_duration_minutes: number;
  available_slots: string[];
}

export interface Appointment {
  id: number;
  user_id: number | null;
  doctor_id: number | null;
  patient_name: string;
  patient_phone: string;
  patient_email: string | null;
  appointment_at: string;
  duration_minutes: number;
  reason: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export type TicketStatus = "open" | "in_progress" | "closed";
export type TicketPriority = "low" | "medium" | "high" | "urgent";

export interface SupportTicket {
  id: number;
  customer_name: string;
  customer_email: string;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: string;
  viaVoice?: boolean;
  intent?: string | null;
  mode?: string;
  sources?: KnowledgeSource[];
  needsConfirmation?: boolean;
}

export type VoicePhase =
  | "idle"
  | "listening"
  | "transcribing"
  | "thinking"
  | "speaking";

export type WorkspaceTab = "appointments" | "tickets" | "doctors" | "knowledge";
