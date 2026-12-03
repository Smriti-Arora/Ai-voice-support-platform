import { useMemo, useState, type FormEvent } from "react";
import {
  BookOpen,
  CalendarClock,
  Clock,
  LifeBuoy,
  Mic,
  Plus,
  RefreshCw,
  Search,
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
import { ConfirmDialog } from "./ConfirmDialog";
import type { ToastKind } from "./Toaster";

type Notify = (kind: ToastKind, message: string) => void;
type ApptFilter = "upcoming" | "cancelled" | "all";
type TicketFilter = "all" | "open" | "in_progress" | "closed";

interface PendingAction {
  title: string;
  description: string;
  confirmLabel: string;
  tone: "danger" | "default";
  run: () => Promise<void>;
}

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
  notify: Notify;
}

const TABS: { id: WorkspaceTab; label: string; icon: typeof CalendarClock }[] = [
  { id: "appointments", label: "Appointments", icon: CalendarClock },
  { id: "tickets", label: "Tickets", icon: LifeBuoy },
  { id: "doctors", label: "Doctors", icon: Stethoscope },
  { id: "knowledge", label: "Knowledge", icon: BookOpen },
];

const APPT_FILTERS: { id: ApptFilter; label: string }[] = [
  { id: "upcoming", label: "Upcoming" },
  { id: "cancelled", label: "Cancelled" },
  { id: "all", label: "All" },
];

const TICKET_FILTERS: { id: TicketFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "in_progress", label: "In progress" },
  { id: "closed", label: "Closed" },
];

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

function EmptyState({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: typeof CalendarClock;
  title: string;
  body: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="empty-state">
      <Icon size={22} />
      <h4>{title}</h4>
      <p>{body}</p>
      {action && (
        <button type="button" className="ghost-btn sm" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}

function SkeletonList() {
  return (
    <div className="card-list" aria-busy="true" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <div key={i} className="skeleton" />
      ))}
    </div>
  );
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
  notify,
}: WorkspacePanelProps) {
  const [selectedDoctorId, setSelectedDoctorId] = useState<number | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(todayIST);
  const [availability, setAvailability] = useState<DoctorAvailability | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [doctorQuery, setDoctorQuery] = useState("");
  const [apptFilter, setApptFilter] = useState<ApptFilter>("upcoming");
  const [ticketFilter, setTicketFilter] = useState<TicketFilter>("all");

  const [showAddDoctor, setShowAddDoctor] = useState(false);
  const [docName, setDocName] = useState("");
  const [docSpecialty, setDocSpecialty] = useState("");
  const [docEmail, setDocEmail] = useState("");

  const [showCreateTicket, setShowCreateTicket] = useState(false);
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketDesc, setTicketDesc] = useState("");
  const [ticketPriority, setTicketPriority] = useState<TicketPriority>("medium");

  const [kbTitle, setKbTitle] = useState("");
  const [kbSource, setKbSource] = useState("");
  const [kbText, setKbText] = useState("");

  const [busyAction, setBusyAction] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);

  const dictationSupported = canUseBrowserDictation();
  const doctorMap = useMemo(() => new Map(doctors.map((d) => [d.id, d])), [doctors]);

  const activeAppointmentCount = appointments.filter((a) => a.status !== "cancelled").length;
  const openTicketCount = tickets.filter((t) => t.status !== "closed").length;

  const visibleAppointments = appointments.filter((a) => {
    if (apptFilter === "all") return true;
    if (apptFilter === "cancelled") return a.status === "cancelled";
    return a.status !== "cancelled";
  });
  const visibleTickets =
    ticketFilter === "all" ? tickets : tickets.filter((t) => t.status === ticketFilter);
  const visibleDoctors = doctors.filter((d) => {
    const q = doctorQuery.trim().toLowerCase();
    if (!q) return true;
    return d.name.toLowerCase().includes(q) || d.specialty.toLowerCase().includes(q);
  });

  const countFor = (tab: WorkspaceTab): number | undefined => {
    if (tab === "appointments") return activeAppointmentCount;
    if (tab === "tickets") return openTicketCount;
    if (tab === "doctors") return doctors.length;
    return undefined;
  };

  const runBusy = async (task: () => Promise<void>, fallback: string) => {
    setBusyAction(true);
    try {
      await task();
    } catch (err) {
      notify("error", err instanceof ApiError ? err.detail : fallback);
    } finally {
      setBusyAction(false);
    }
  };

  const handleLoadSlots = async (doctorId: number, dateStr: string) => {
    setSelectedDoctorId(doctorId);
    setLoadingSlots(true);
    try {
      setAvailability(await api.getDoctorAvailability(doctorId, dateStr));
    } catch (err) {
      setAvailability(null);
      notify("error", err instanceof ApiError ? err.detail : "Failed to load slots.");
    } finally {
      setLoadingSlots(false);
    }
  };

  const cancelAppointment = (appointmentId: number) =>
    runBusy(async () => {
      await api.cancelAppointment(appointmentId);
      notify("success", `Appointment #${appointmentId} cancelled.`);
      await onRefreshAll();
    }, "Cancel failed.");

  const updateTicket = (
    ticketId: number,
    updates: { status?: TicketStatus; priority?: TicketPriority },
  ) =>
    runBusy(async () => {
      await api.updateTicket(ticketId, updates);
      notify("success", `Ticket #${ticketId} updated.`);
      await onRefreshAll();
    }, "Ticket update failed.");

  const deleteTicket = (ticketId: number) =>
    runBusy(async () => {
      await api.deleteTicket(ticketId);
      notify("success", `Ticket #${ticketId} deleted.`);
      await onRefreshAll();
    }, "Ticket deletion failed.");

  const handleCreateTicketSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runBusy(async () => {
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
      notify("success", "Support ticket created.");
      await onRefreshAll();
    }, "Could not create ticket.");
  };

  const handleAddDoctorSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runBusy(async () => {
      await api.createDoctor({
        name: docName.trim(),
        specialty: docSpecialty.trim(),
        email: docEmail.trim() || null,
      });
      setDocName("");
      setDocSpecialty("");
      setDocEmail("");
      setShowAddDoctor(false);
      notify("success", "Doctor added to the clinic directory.");
      await onRefreshAll();
    }, "Could not add doctor.");
  };

  const handleIngestSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runBusy(async () => {
      const res = await api.ingestKnowledge({
        title: kbTitle.trim(),
        source: kbSource.trim() || null,
        text: kbText.trim(),
      });
      notify(
        "success",
        `"${res.title}" added (${res.chunks_created} chunks). The assistant can answer from it now.`,
      );
      setKbTitle("");
      setKbSource("");
      setKbText("");
    }, "Knowledge ingestion failed.");
  };

  const confirmPending = async () => {
    const action = pending;
    setPending(null);
    if (action) await action.run();
  };

  return (
    <aside className="workspace-panel">
      <div className="workspace-header">
        <div>
          <h2>Live workspace</h2>
          <p>Updates automatically when the assistant acts</p>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={() => void onRefreshAll()}
          disabled={isRefreshing}
          title="Refresh"
          aria-label="Refresh live data"
        >
          <RefreshCw size={15} className={isRefreshing ? "spin" : ""} />
        </button>
      </div>

      <div className="workspace-tabs" role="tablist">
        {TABS.map(({ id, label, icon: Icon }) => {
          const count = countFor(id);
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={isActive ? "active" : ""}
              onClick={() => onTabChange(id)}
            >
              <Icon size={15} />
              <span>{label}</span>
              {count !== undefined && <span className="count-badge">{count}</span>}
            </button>
          );
        })}
      </div>

      <div className="workspace-body">
        {activeTab === "appointments" && (
          <div className="tab-content">
            <div className="toolbar-row">
              <div className="segmented" role="group" aria-label="Filter appointments">
                {APPT_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={apptFilter === f.id}
                    onClick={() => setApptFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="ghost-btn sm"
                onClick={() => void onSendVoicePrompt("Show my upcoming appointments")}
              >
                Ask assistant
              </button>
            </div>

            {isRefreshing && appointments.length === 0 ? (
              <SkeletonList />
            ) : visibleAppointments.length === 0 ? (
              <EmptyState
                icon={CalendarClock}
                title={appointments.length === 0 ? "No appointments yet" : "Nothing in this view"}
                body={
                  appointments.length === 0
                    ? "Book a visit by voice or pick a doctor from the Doctors tab."
                    : "Try a different filter to see more appointments."
                }
                action={
                  appointments.length === 0
                    ? {
                        label: "Book with assistant",
                        onClick: () =>
                          void onSendVoicePrompt("I want to book a doctor appointment"),
                      }
                    : undefined
                }
              />
            ) : (
              <div className="card-list">
                {visibleAppointments.map((appt) => {
                  const doc = appt.doctor_id ? doctorMap.get(appt.doctor_id) : null;
                  const isCancelled = appt.status === "cancelled";
                  const when = formatISTDateTime(appt.appointment_at);

                  return (
                    <div key={appt.id} className={`data-card ${isCancelled ? "muted" : ""}`}>
                      <div className="card-top">
                        <div>
                          <strong>
                            {doc ? doc.name : `Doctor #${appt.doctor_id ?? "unassigned"}`}
                          </strong>
                          {doc && <div className="specialty-text">{doc.specialty}</div>}
                        </div>
                        <span className={`status-pill status-${appt.status}`}>
                          {appt.status}
                        </span>
                      </div>
                      <div className="card-meta">
                        <span>
                          <Clock size={12} /> {when} IST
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
                              void onSendVoicePrompt(`Reschedule my appointment ${appt.id}`)
                            }
                          >
                            Reschedule
                          </button>
                          <button
                            type="button"
                            className="danger-btn sm"
                            disabled={busyAction}
                            onClick={() =>
                              setPending({
                                title: "Cancel this appointment?",
                                description: `${doc ? doc.name : "This appointment"} on ${when} will be cancelled.`,
                                confirmLabel: "Cancel appointment",
                                tone: "danger",
                                run: () => cancelAppointment(appt.id),
                              })
                            }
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
            <div className="toolbar-row">
              <div className="segmented" role="group" aria-label="Filter tickets">
                {TICKET_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={ticketFilter === f.id}
                    onClick={() => setTicketFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="ghost-btn sm"
                onClick={() => setShowCreateTicket((v) => !v)}
                aria-expanded={showCreateTicket}
              >
                <Plus size={14} /> New ticket
              </button>
            </div>

            {showCreateTicket && (
              <form className="inline-form" onSubmit={handleCreateTicketSubmit}>
                <input
                  type="text"
                  required
                  placeholder="Subject, e.g. Billing issue on last visit"
                  value={ticketSubject}
                  onChange={(e) => setTicketSubject(e.target.value)}
                />
                <textarea
                  required
                  rows={3}
                  placeholder="Describe the issue..."
                  value={ticketDesc}
                  onChange={(e) => setTicketDesc(e.target.value)}
                />
                <div className="inline-row">
                  <select
                    value={ticketPriority}
                    onChange={(e) => setTicketPriority(e.target.value as TicketPriority)}
                    aria-label="Priority"
                  >
                    <option value="low">Low priority</option>
                    <option value="medium">Medium priority</option>
                    <option value="high">High priority</option>
                    <option value="urgent">Urgent priority</option>
                  </select>
                  <button type="submit" className="primary-btn sm" disabled={busyAction}>
                    Create ticket
                  </button>
                </div>
              </form>
            )}

            {isRefreshing && tickets.length === 0 ? (
              <SkeletonList />
            ) : visibleTickets.length === 0 ? (
              <EmptyState
                icon={LifeBuoy}
                title={tickets.length === 0 ? "No support tickets" : "Nothing in this view"}
                body={
                  tickets.length === 0
                    ? "Raise a request here, or describe the issue to the assistant."
                    : "Try a different status filter."
                }
                action={
                  tickets.length === 0
                    ? {
                        label: "Raise via assistant",
                        onClick: () => void onSendVoicePrompt("I want to raise a support ticket"),
                      }
                    : undefined
                }
              />
            ) : (
              <div className="card-list">
                {visibleTickets.map((ticket) => (
                  <div key={ticket.id} className="data-card">
                    <div className="card-top">
                      <strong>
                        #{ticket.id} · {ticket.subject}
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
                        aria-label={`Status for ticket ${ticket.id}`}
                        onChange={(e) =>
                          void updateTicket(ticket.id, {
                            status: e.target.value as TicketStatus,
                          })
                        }
                      >
                        <option value="open">Open</option>
                        <option value="in_progress">In progress</option>
                        <option value="closed">Closed</option>
                      </select>

                      <button
                        type="button"
                        className="danger-btn sm"
                        disabled={busyAction}
                        title="Delete ticket"
                        onClick={() =>
                          setPending({
                            title: `Delete ticket #${ticket.id}?`,
                            description:
                              "This permanently removes the ticket and its history. This can't be undone.",
                            confirmLabel: "Delete ticket",
                            tone: "danger",
                            run: () => deleteTicket(ticket.id),
                          })
                        }
                      >
                        <Trash2 size={13} /> Delete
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
            <div className="toolbar-row">
              <div className="search-box">
                <Search size={14} />
                <input
                  type="search"
                  placeholder="Search by name or specialty"
                  aria-label="Search doctors"
                  value={doctorQuery}
                  onChange={(e) => setDoctorQuery(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="ghost-btn sm"
                onClick={() => setShowAddDoctor((v) => !v)}
                aria-expanded={showAddDoctor}
              >
                <Plus size={14} /> Add doctor
              </button>
            </div>

            <div className="date-picker-wrap">
              <label htmlFor="slot-date">Slots for (IST)</label>
              <input
                id="slot-date"
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  setSelectedDate(nextDate);
                  if (selectedDoctorId !== null) {
                    void handleLoadSlots(selectedDoctorId, nextDate);
                  }
                }}
              />
            </div>

            {showAddDoctor && (
              <form className="inline-form" onSubmit={handleAddDoctorSubmit}>
                <input
                  type="text"
                  required
                  minLength={2}
                  placeholder="Doctor name, e.g. Dr. Meera Nair"
                  value={docName}
                  onChange={(e) => setDocName(e.target.value)}
                />
                <input
                  type="text"
                  required
                  minLength={2}
                  placeholder="Specialty, e.g. Cardiology"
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
                  Save doctor
                </button>
              </form>
            )}

            {isRefreshing && doctors.length === 0 ? (
              <SkeletonList />
            ) : visibleDoctors.length === 0 ? (
              <EmptyState
                icon={Stethoscope}
                title={doctors.length === 0 ? "No doctors yet" : "No matches"}
                body={
                  doctors.length === 0
                    ? "Add a doctor to start taking bookings."
                    : "No doctor matches that search."
                }
              />
            ) : (
              <div className="card-list">
                {visibleDoctors.map((doc) => {
                  const isSelected = selectedDoctorId === doc.id;
                  return (
                    <div key={doc.id} className={`data-card ${isSelected ? "selected" : ""}`}>
                      <div className="card-top">
                        <div>
                          <strong>{doc.name}</strong>
                          <div className="specialty-text">{doc.specialty}</div>
                        </div>
                        <button
                          type="button"
                          className="ghost-btn sm"
                          aria-expanded={isSelected}
                          onClick={() => void handleLoadSlots(doc.id, selectedDate)}
                        >
                          {isSelected ? "Refresh slots" : "Check slots"}
                        </button>
                      </div>

                      {isSelected && (
                        <div className="slots-box">
                          {loadingSlots ? (
                            <span className="hint-text">Loading slots...</span>
                          ) : availability && availability.available_slots.length > 0 ? (
                            <>
                              <span className="slots-caption">
                                {availability.available_slots.length} free slots. Select one to
                                book it with the assistant.
                              </span>
                              <div className="slots-grid">
                                {availability.available_slots.map((slot) => (
                                  <button
                                    key={slot}
                                    type="button"
                                    className="slot-chip"
                                    onClick={() =>
                                      void onSendVoicePrompt(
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
                            <span className="hint-text">No free slots on {selectedDate}.</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === "knowledge" && (
          <div className="tab-content">
            <div className="section-intro">
              <BookOpen size={18} />
              <div>
                <strong>Teach the assistant</strong>
                <p>
                  Add clinic policies, pricing or FAQs. They are indexed right away and the
                  assistant uses them to answer questions.
                </p>
              </div>
            </div>
            <form className="inline-form" onSubmit={handleIngestSubmit}>
              <div className="input-with-mic">
                <input
                  type="text"
                  required
                  placeholder="Document title, e.g. Refund policy"
                  value={kbTitle}
                  onChange={(e) => setKbTitle(e.target.value)}
                />
                {dictationSupported && (
                  <button
                    type="button"
                    className="mic-inline-btn"
                    title="Dictate title"
                    aria-label="Dictate title"
                    onClick={() => dictateOnce((text) => setKbTitle(text))}
                  >
                    <Mic size={14} />
                  </button>
                )}
              </div>

              <input
                type="text"
                placeholder="Source label (optional), e.g. policy-v2.pdf"
                value={kbSource}
                onChange={(e) => setKbSource(e.target.value)}
              />

              <div className="textarea-with-mic">
                <textarea
                  required
                  rows={6}
                  placeholder="Paste or dictate the policy or FAQ text here..."
                  value={kbText}
                  onChange={(e) => setKbText(e.target.value)}
                />
                {dictationSupported && (
                  <button
                    type="button"
                    className="mic-inline-btn corner"
                    title="Dictate text"
                    aria-label="Dictate text"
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
                Add to knowledge base
              </button>
            </form>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={pending !== null}
        title={pending?.title ?? ""}
        description={pending?.description ?? ""}
        confirmLabel={pending?.confirmLabel ?? "Confirm"}
        tone={pending?.tone ?? "default"}
        onConfirm={() => void confirmPending()}
        onCancel={() => setPending(null)}
      />
    </aside>
  );
}
