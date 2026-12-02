import { useState, type FormEvent } from "react";
import {
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Clock,
  LifeBuoy,
  Mic,
  Plus,
  RefreshCw,
  Stethoscope,
  Trash2,
  XCircle,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { canUseBrowserDictation, dictateOnce } from "../hooks/useVoiceEngine";
import type {
  Appointment,
  Doctor,
  DoctorAvailability,
  SupportTicket,
  TicketPriority,
  TicketStatus,
  User,
  WorkspaceTab,
} from "../types/api";

interface WorkspacePanelProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  user: User;
  appointments: Appointment[];
  tickets: SupportTicket[];
  doctors: Doctor[];
  isRefreshing: boolean;
  onRefreshAll: () => Promise<void>;
  onSendVoicePrompt: (prompt: string) => Promise<void>;
}

function todayIST(): string {
  const now = new Date();
  const ist = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, "0");
  const d = String(ist.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatISTDateTime(iso: string): string {
  const dt = new Date(iso);
  return dt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export function WorkspacePanel({
  activeTab,
  onTabChange,
  user,
  appointments,
  tickets,
  doctors,
  isRefreshing,
  onRefreshAll,
  onSendVoicePrompt,
}: WorkspacePanelProps) {
  const [selectedDoctorId, setSelectedDoctorId] = useState<number | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(todayIST);
  const [availability, setAvailability] = useState<DoctorAvailability | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);

  // Add Doctor state
  const [showAddDoctor, setShowAddDoctor] = useState(false);
  const [docName, setDocName] = useState("");
  const [docSpecialty, setDocSpecialty] = useState("");
  const [docEmail, setDocEmail] = useState("");

  // Quick Ticket state
  const [showCreateTicket, setShowCreateTicket] = useState(false);
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketDesc, setTicketDesc] = useState("");
  const [ticketPriority, setTicketPriority] = useState<TicketPriority>("medium");

  // Knowledge Ingest state
  const [kbTitle, setKbTitle] = useState("");
  const [kbSource, setKbSource] = useState("");
  const [kbText, setKbText] = useState("");

  const [panelFeedback, setPanelFeedback] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const dictationSupported = canUseBrowserDictation();
  const doctorMap = new Map(doctors.map((d) => [d.id, d]));

  const clearAlerts = () => {
    setPanelFeedback(null);
    setPanelError(null);
  };

  const handleLoadSlots = async (doctorId: number, dateStr: string) => {
    clearAlerts();
    setSelectedDoctorId(doctorId);
    setLoadingSlots(true);
    try {
      const data = await api.getDoctorAvailability(doctorId, dateStr);
      setAvailability(data);
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.detail : "Failed to load slots.");
      setAvailability(null);
    } finally {
      setLoadingSlots(false);
    }
  };

  const handleCancelAppointment = async (appointmentId: number) => {
    clearAlerts();
    setBusyAction(true);
    try {
      await api.cancelAppointment(appointmentId);
      setPanelFeedback(`Appointment #${appointmentId} cancelled.`);
      await onRefreshAll();
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.detail : "Cancel failed.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleUpdateTicket = async (
    ticketId: number,
    updates: { status?: TicketStatus; priority?: TicketPriority },
  ) => {
    clearAlerts();
    setBusyAction(true);
    try {
      await api.updateTicket(ticketId, updates);
      setPanelFeedback(`Ticket #${ticketId} updated.`);
      await onRefreshAll();
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.detail : "Ticket update failed.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteTicket = async (ticketId: number) => {
    clearAlerts();
    setBusyAction(true);
    try {
      await api.deleteTicket(ticketId);
      setPanelFeedback(`Ticket #${ticketId} deleted.`);
      await onRefreshAll();
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.detail : "Ticket deletion failed.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateTicketSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearAlerts();
    setBusyAction(true);
    try {
      await api.createTicket({
        customer_name: user.full_name,
        customer_email: user.email,
        subject: ticketSubject.trim(),
        description: ticketDesc.trim(),
        priority: ticketPriority,
      });
      setTicketSubject("");
      setTicketDesc("");
      setTicketPriority("medium");
      setShowCreateTicket(false);
      setPanelFeedback("Support ticket created.");
      await onRefreshAll();
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.detail : "Could not create ticket.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleAddDoctorSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearAlerts();
    setBusyAction(true);
    try {
      await api.createDoctor({
        name: docName.trim(),
        specialty: docSpecialty.trim(),
        email: docEmail.trim() || null,
      });
      setDocName("");
      setDocSpecialty("");
      setDocEmail("");
      setShowAddDoctor(false);
      setPanelFeedback("Doctor added to clinic directory.");
      await onRefreshAll();
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.detail : "Could not add doctor.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleIngestSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearAlerts();
    setBusyAction(true);
    try {
      const res = await api.ingestKnowledge({
        title: kbTitle.trim(),
        source: kbSource.trim() || null,
        text: kbText.trim(),
      });
      setPanelFeedback(
        `Ingested "${res.title}" (${res.chunks_created} vector chunks). You can now ask the Voice Agent about it!`,
      );
      setKbTitle("");
      setKbSource("");
      setKbText("");
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.detail : "Knowledge ingestion failed.");
    } finally {
      setBusyAction(false);
    }
  };

  const activeAppointmentsCount = appointments.filter(
    (a) => a.status !== "cancelled",
  ).length;
  const openTicketsCount = tickets.filter((t) => t.status !== "closed").length;

  return (
    <aside className="workspace-panel">
      <div className="workspace-header">
        <div>
          <h2>Live Workspace</h2>
          <p>Auto-synced with Voice Agent actions</p>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onRefreshAll}
          disabled={isRefreshing}
          title="Refresh live data"
        >
          <RefreshCw size={15} className={isRefreshing ? "spin" : ""} />
        </button>
      </div>

      <div className="workspace-tabs" role="tablist">
        <button
          type="button"
          className={activeTab === "appointments" ? "active" : ""}
          onClick={() => onTabChange("appointments")}
        >
          <CalendarClock size={15} />
          <span>Appointments</span>
          <span className="count-badge">{activeAppointmentsCount}</span>
        </button>

        <button
          type="button"
          className={activeTab === "tickets" ? "active" : ""}
          onClick={() => onTabChange("tickets")}
        >
          <LifeBuoy size={15} />
          <span>Tickets</span>
          <span className="count-badge">{openTicketsCount}</span>
        </button>

        <button
          type="button"
          className={activeTab === "doctors" ? "active" : ""}
          onClick={() => onTabChange("doctors")}
        >
          <Stethoscope size={15} />
          <span>Doctors</span>
          <span className="count-badge">{doctors.length}</span>
        </button>

        <button
          type="button"
          className={activeTab === "knowledge" ? "active" : ""}
          onClick={() => onTabChange("knowledge")}
        >
          <BookOpen size={15} />
          <span>Knowledge</span>
        </button>
      </div>

      {panelFeedback && (
        <div className="success-banner">
          <CheckCircle2 size={14} />
          <span>{panelFeedback}</span>
        </div>
      )}
      {panelError && <div className="error-banner">{panelError}</div>}

      <div className="workspace-body">
        {activeTab === "appointments" && (
          <div className="tab-content">
            <div className="section-toolbar">
              <span className="hint-text">
                Try saying: &ldquo;Book an appointment tomorrow at 10 AM&rdquo;
              </span>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => onSendVoicePrompt("Show my upcoming appointments")}
              >
                Ask Agent
              </button>
            </div>

            {appointments.length === 0 ? (
              <div className="empty-state">
                <CalendarClock size={26} />
                <p>No appointments yet.</p>
                <button
                  type="button"
                  className="primary-btn sm"
                  onClick={() =>
                    onSendVoicePrompt("I want to book a doctor appointment")
                  }
                >
                  Start Voice Booking
                </button>
              </div>
            ) : (
              <div className="card-list">
                {appointments.map((appt) => {
                  const doc = appt.doctor_id ? doctorMap.get(appt.doctor_id) : null;
                  const isCancelled = appt.status === "cancelled";

                  return (
                    <div
                      key={appt.id}
                      className={`data-card ${isCancelled ? "muted" : ""}`}
                    >
                      <div className="card-top">
                        <strong>
                          {doc ? doc.name : `Doctor #${appt.doctor_id ?? "Unassigned"}`}
                        </strong>
                        <span className={`status-pill status-${appt.status}`}>
                          {appt.status}
                        </span>
                      </div>
                      <div className="card-meta">
                        <span>
                          <Clock size={12} /> {formatISTDateTime(appt.appointment_at)} IST
                        </span>
                        <span>Patient: {appt.patient_name}</span>
                        {appt.reason && <span>Reason: {appt.reason}</span>}
                      </div>
                      {!isCancelled && (
                        <div className="card-actions">
                          <button
                            type="button"
                            className="ghost-btn sm"
                            onClick={() =>
                              onSendVoicePrompt(
                                `Reschedule my appointment ${appt.id}`,
                              )
                            }
                          >
                            Reschedule via Agent
                          </button>
                          <button
                            type="button"
                            className="danger-btn sm"
                            disabled={busyAction}
                            onClick={() => handleCancelAppointment(appt.id)}
                          >
                            <XCircle size={13} /> Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === "tickets" && (
          <div className="tab-content">
            <div className="section-toolbar">
              <span className="hint-text">
                Try saying: &ldquo;Raise a ticket for billing issue&rdquo;
              </span>
              <button
                type="button"
                className="ghost-btn sm"
                onClick={() => setShowCreateTicket((v) => !v)}
              >
                <Plus size={14} /> New Ticket
              </button>
            </div>

            {showCreateTicket && (
              <form className="inline-form" onSubmit={handleCreateTicketSubmit}>
                <input
                  type="text"
                  required
                  placeholder="Ticket subject"
                  value={ticketSubject}
                  onChange={(e) => setTicketSubject(e.target.value)}
                />
                <textarea
                  required
                  rows={2}
                  placeholder="Describe the issue..."
                  value={ticketDesc}
                  onChange={(e) => setTicketDesc(e.target.value)}
                />
                <div className="inline-row">
                  <select
                    value={ticketPriority}
                    onChange={(e) =>
                      setTicketPriority(e.target.value as TicketPriority)
                    }
                  >
                    <option value="low">Low Priority</option>
                    <option value="medium">Medium Priority</option>
                    <option value="high">High Priority</option>
                    <option value="urgent">Urgent Priority</option>
                  </select>
                  <button type="submit" className="primary-btn sm" disabled={busyAction}>
                    Create
                  </button>
                </div>
              </form>
            )}

            {tickets.length === 0 ? (
              <div className="empty-state">
                <LifeBuoy size={26} />
                <p>No support tickets yet.</p>
                <button
                  type="button"
                  className="primary-btn sm"
                  onClick={() =>
                    onSendVoicePrompt("I want to raise a support ticket")
                  }
                >
                  Create via Voice Agent
                </button>
              </div>
            ) : (
              <div className="card-list">
                {tickets.map((ticket) => (
                  <div key={ticket.id} className="data-card">
                    <div className="card-top">
                      <strong>
                        #{ticket.id} — {ticket.subject}
                      </strong>
                      <span className={`priority-pill prio-${ticket.priority}`}>
                        {ticket.priority}
                      </span>
                    </div>
                    <p className="card-desc">{ticket.description}</p>
                    <div className="card-actions spread">
                      <select
                        className="compact-select"
                        value={ticket.status}
                        disabled={busyAction}
                        onChange={(e) =>
                          handleUpdateTicket(ticket.id, {
                            status: e.target.value as TicketStatus,
                          })
                        }
                      >
                        <option value="open">open</option>
                        <option value="in_progress">in_progress</option>
                        <option value="closed">closed</option>
                      </select>

                      <button
                        type="button"
                        className="danger-btn sm"
                        disabled={busyAction}
                        onClick={() => handleDeleteTicket(ticket.id)}
                        title="Delete ticket"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === "doctors" && (
          <div className="tab-content">
            <div className="section-toolbar">
              <div className="date-picker-wrap">
                <label htmlFor="slot-date">Slot Date (IST)</label>
                <input
                  id="slot-date"
                  type="date"
                  value={selectedDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setSelectedDate(nextDate);
                    if (selectedDoctorId !== null) {
                      handleLoadSlots(selectedDoctorId, nextDate);
                    }
                  }}
                />
              </div>
              <button
                type="button"
                className="ghost-btn sm"
                onClick={() => setShowAddDoctor((v) => !v)}
              >
                <Plus size={14} /> Add Doctor
              </button>
            </div>

            {showAddDoctor && (
              <form className="inline-form" onSubmit={handleAddDoctorSubmit}>
                <input
                  type="text"
                  required
                  minLength={2}
                  placeholder="Doctor Name (e.g. Dr. Meera Nair)"
                  value={docName}
                  onChange={(e) => setDocName(e.target.value)}
                />
                <input
                  type="text"
                  required
                  minLength={2}
                  placeholder="Specialty (e.g. Cardiology)"
                  value={docSpecialty}
                  onChange={(e) => setDocSpecialty(e.target.value)}
                />
                <input
                  type="email"
                  placeholder="Email (optional)"
                  value={docEmail}
                  onChange={(e) => setDocEmail(e.target.value)}
                />
                <button type="submit" className="primary-btn sm" disabled={busyAction}>
                  Save Doctor
                </button>
              </form>
            )}

            {doctors.length === 0 ? (
              <div className="empty-state">
                <Stethoscope size={26} />
                <p>No doctors registered yet. Add one above to test booking!</p>
              </div>
            ) : (
              <div className="card-list">
                {doctors.map((doc) => (
                  <div
                    key={doc.id}
                    className={`data-card ${selectedDoctorId === doc.id ? "selected" : ""}`}
                  >
                    <div className="card-top">
                      <div>
                        <strong>{doc.name}</strong>
                        <div className="specialty-text">{doc.specialty}</div>
                      </div>
                      <button
                        type="button"
                        className="ghost-btn sm"
                        onClick={() => handleLoadSlots(doc.id, selectedDate)}
                      >
                        Check Slots
                      </button>
                    </div>

                    {selectedDoctorId === doc.id && (
                      <div className="slots-box">
                        {loadingSlots ? (
                          <span className="hint-text">Loading IST slots...</span>
                        ) : availability && availability.available_slots.length > 0 ? (
                          <>
                            <span className="slots-caption">
                              Tap a free slot to ask the Voice Agent to book it:
                            </span>
                            <div className="slots-grid">
                              {availability.available_slots.map((slot) => (
                                <button
                                  key={slot}
                                  type="button"
                                  className="slot-chip"
                                  onClick={() =>
                                    onSendVoicePrompt(
                                      `Book an appointment with ${doc.name} on ${selectedDate} at ${slot}`,
                                    )
                                  }
                                >
                                  {slot}
                                </button>
                              ))}
                            </div>
                          </>
                        ) : (
                          <span className="hint-text">
                            No free slots on {selectedDate}.
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === "knowledge" && (
          <div className="tab-content">
            <p className="hint-text">
              Upload clinic policies, pricing, or FAQs into pgvector. Your Voice
              Agent uses these immediately via RAG.
            </p>
            <form className="inline-form" onSubmit={handleIngestSubmit}>
              <div className="input-with-mic">
                <input
                  type="text"
                  required
                  placeholder="Document Title (e.g. Clinic Refund Policy)"
                  value={kbTitle}
                  onChange={(e) => setKbTitle(e.target.value)}
                />
                {dictationSupported && (
                  <button
                    type="button"
                    className="mic-inline-btn"
                    title="Dictate title"
                    onClick={() =>
                      dictateOnce((text) => setKbTitle(text))
                    }
                  >
                    <Mic size={14} />
                  </button>
                )}
              </div>

              <input
                type="text"
                placeholder="Source label (optional, e.g. policy-v2.pdf)"
                value={kbSource}
                onChange={(e) => setKbSource(e.target.value)}
              />

              <div className="textarea-with-mic">
                <textarea
                  required
                  rows={5}
                  placeholder="Paste or dictate policy/FAQ content here..."
                  value={kbText}
                  onChange={(e) => setKbText(e.target.value)}
                />
                {dictationSupported && (
                  <button
                    type="button"
                    className="mic-inline-btn corner"
                    title="Dictate document text"
                    onClick={() =>
                      dictateOnce((text) =>
                        setKbText((prev) => (prev ? `${prev} ${text}` : text)),
                      )
                    }
                  >
                    <Mic size={14} />
                  </button>
                )}
              </div>

              <button type="submit" className="primary-btn" disabled={busyAction}>
                Ingest into Vector Knowledge Base
              </button>
            </form>
          </div>
        )}
      </div>
    </aside>
  );
}
