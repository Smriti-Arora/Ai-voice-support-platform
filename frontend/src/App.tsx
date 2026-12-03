import { useCallback, useEffect, useRef, useState } from "react";
import {
  AudioLines,
  BookOpen,
  CalendarClock,
  LifeBuoy,
  LogOut,
  MessageSquarePlus,
  Moon,
  PhoneCall,
  Search,
  Stethoscope,
  Sun,
} from "lucide-react";
import {
  api,
  ApiError,
  getStoredToken,
  setOnUnauthorized,
  setStoredToken,
} from "./api/client";
import { AuthView } from "./components/AuthView";
import { SettingsMenu } from "./components/SettingsMenu";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { Toaster, type ToastItem, type ToastKind } from "./components/Toaster";
import { VoiceHub } from "./components/VoiceHub";
import { WorkspacePanel } from "./components/WorkspacePanel";
import { PhoneCallsView } from "./components/PhoneCallsView";
import {
  useStreamingVoice,
  useVoiceEngine,
  type VoiceLang,
} from "./hooks/useVoiceEngine";
import type {
  AppPage,
  Appointment,
  ChatMessage,
  Doctor,
  SupportTicket,
  User,
  VoicePhase,
  WorkspaceTab,
} from "./types/api";

function nowClock(): string {
  return new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

type Theme = "light" | "dark";

function initialTheme(): Theme {
  const saved = localStorage.getItem("auravoice_theme");
  return saved === "dark" ? "dark" : "light";
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "U"
  );
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const notify = useCallback((kind: ToastKind, message: string) => {
    const id = makeId();
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3800);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);
  const [backendHealthy, setBackendHealthy] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState(true);

  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [lastTranscript, setLastTranscript] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [processingPhase, setProcessingPhase] = useState<
    "idle" | "transcribing" | "thinking"
  >("idle");

  // Voice settings
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [handsFree, setHandsFree] = useState(false);
  const [voiceLang, setVoiceLang] = useState<VoiceLang>("auto");
  const [speechRate, setSpeechRate] = useState(1.05);

  // Live synced workspace data
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("appointments");
  const [activePage, setActivePage] = useState<AppPage>("voice");
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const conversationIdRef = useRef<string | null>(null);
  conversationIdRef.current = conversationId;

  const handsFreeRef = useRef(handsFree);
  handsFreeRef.current = handsFree;

  const startRecordingRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("auravoice_theme", theme);
  }, [theme]);

  // Ctrl+K / Cmd+K opens the command palette
  useEffect(() => {
    if (!user) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [user]);

  const handleLogout = useCallback(() => {
    setStoredToken(null);
    setUser(null);
    setConversationId(null);
    setMessages([]);
    setAppointments([]);
    setTickets([]);
    setLastTranscript(null);
    setErrorBanner(null);
  }, []);

  useEffect(() => {
    setOnUnauthorized(handleLogout);
    return () => setOnUnauthorized(null);
  }, [handleLogout]);

  useEffect(() => {
    let active = true;
    const checkHealth = async () => {
      try {
        await api.health();
        if (active) setBackendHealthy(true);
      } catch {
        if (active) setBackendHealthy(false);
      }
    };
    checkHealth();
    const timer = window.setInterval(checkHealth, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const refreshWorkspaceData = useCallback(async () => {
    if (!getStoredToken()) return;
    setIsRefreshing(true);
    try {
      const [appts, tix, docs] = await Promise.all([
        api.listAppointments(),
        api.listTickets(),
        api.listDoctors(),
      ]);
      setAppointments(appts);
      setTickets(tix);
      setDoctors(docs);
    } catch {
      // Errors are surfaced on direct actions; avoid noisy background banners
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }

    api
      .me()
      .then((meUser) => {
        setUser(meUser);
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, []);

  useEffect(() => {
    if (user) {
      refreshWorkspaceData();
    }
  }, [user, refreshWorkspaceData]);

  // Forward-declared speak ref so sendAgentMessage can speak replies cleanly
  const speakRef = useRef<
    (text: string, options?: { force?: boolean; onDone?: () => void }) => void
  >(() => {});

  const sendAgentMessage = useCallback(
    async (rawText: string, viaVoice = false) => {
      const text = rawText.trim();
      if (!text) return;

      setErrorBanner(null);

      const userMsg: ChatMessage = {
        id: makeId(),
        role: "user",
        text,
        timestamp: nowClock(),
        viaVoice,
      };

      setMessages((prev) => [...prev, userMsg]);
      const assistantId = makeId();
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: "assistant",
          text: "",
          timestamp: nowClock(),
        },
      ]);
      setProcessingPhase("thinking");

      let sentenceBuffer = "";
      let finalRes: Awaited<ReturnType<typeof api.askAgent>> | null = null;

      try {
        await api.askAgentStream(
          {
            question: text,
            limit: 3,
            conversation_id: conversationIdRef.current,
          },
          {
            onToken: (token) => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, text: m.text + token } : m,
                ),
              );
              if (autoSpeak) {
                sentenceBuffer += token;
                const match = sentenceBuffer.match(/^([\s\S]*?[.!?।\n]+)\s*([\s\S]*)$/);
                if (match) {
                  const completeSentence = match[1].trim();
                  sentenceBuffer = match[2];
                  if (completeSentence) {
                    enqueueAuraSpeech(completeSentence);
                  }
                }
              }
            },
            onDone: (res) => {
              finalRes = res;
              setConversationId(res.conversation_id);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        text: res.answer || m.text,
                        intent: res.intent ?? null,
                        mode: res.mode,
                        sources: res.sources,
                        needsConfirmation: Boolean(res.needs_confirmation),
                      }
                    : m,
                ),
              );
              if (autoSpeak && sentenceBuffer.trim()) {
                enqueueAuraSpeech(sentenceBuffer.trim());
                sentenceBuffer = "";
              }
            },
            onError: (detail) => {
              throw new Error(detail);
            },
          },
        );

        setProcessingPhase("idle");
        if (!finalRes) return;
        const res = finalRes as Awaited<ReturnType<typeof api.askAgent>>;

        // Auto-sync live panels based on intent/ui_action
        const lowerQ = text.toLowerCase();
        if (res.ui_action === "refresh_appointments" || res.intent === "appointment") {
          await refreshWorkspaceData();
          if (
            (lowerQ.includes("doctor") || lowerQ.includes("slot")) &&
            !lowerQ.includes("my appointment") &&
            !lowerQ.includes("cancel") &&
            !lowerQ.includes("reschedule")
          ) {
            setActiveTab("doctors");
          } else {
            setActiveTab("appointments");
          }
        } else if (res.ui_action === "refresh_tickets" || res.intent === "ticket") {
          await refreshWorkspaceData();
          setActiveTab("tickets");
        }

        speakRef.current(res.answer, {
          onDone: () => {
            if (handsFreeRef.current) {
              window.setTimeout(() => {
                startRecordingRef.current();
              }, 350);
            }
          },
        });
      } catch (err) {
        setProcessingPhase("idle");
        const detail =
          err instanceof ApiError
            ? err.detail
            : "Could not reach the support agent.";
        setErrorBanner(detail);
      }
    },
    [refreshWorkspaceData],
  );

  const handleAudioCaptured = useCallback(
    async ({ blob, filename }: { blob: Blob; filename: string }) => {
      setErrorBanner(null);
      setProcessingPhase("transcribing");

      try {
        const result = await api.transcribeAudio(blob, filename);
        const recognized = (result.text ?? result.transcript ?? "").trim();

        if (!recognized) {
          setProcessingPhase("idle");
          setErrorBanner("No speech was detected. Please speak clearly and try again.");
          return;
        }

        setLastTranscript(recognized);
        await sendAgentMessage(recognized, true);
      } catch (err) {
        setProcessingPhase("idle");
        setErrorBanner(
          err instanceof ApiError
            ? err.detail
            : "Voice transcription failed. Is the backend running?",
        );
      }
    },
    [sendAgentMessage],
  );

  const {
    isStreaming,
    isAuraSpeaking,
    startStreaming,
    stopStreaming,
    enqueueAuraSpeech,
  } = useStreamingVoice({
    continuous: true,
    onInterimTranscript: () => {
      // Interim transcript received from Deepgram WebSocket STT
    },
    onFinalTranscript: (text) => {
      void sendAgentMessage(text, true);
    },
    onError: (msg) => setErrorBanner(msg),
  });

  const {
    isRecording,
    isSpeaking,
    audioLevel,
    recordingSeconds,
    startRecording,
    speak,
    stopSpeaking,
  } = useVoiceEngine({
    autoSpeak,
    handsFree,
    voiceLang,
    speechRate,
    onAudioCaptured: handleAudioCaptured,
    onError: (msg) => setErrorBanner(msg),
  });

  speakRef.current = speak;
  startRecordingRef.current = startRecording;

  const phase: VoicePhase = isRecording || isStreaming
    ? "listening"
    : processingPhase !== "idle"
      ? processingPhase
      : isSpeaking || isAuraSpeaking
        ? "speaking"
        : "idle";

  const handleToggleRecord = useCallback(() => {
    if (processingPhase !== "idle") return;
    if (isStreaming) {
      stopStreaming();
    } else {
      void startStreaming();
    }
  }, [isStreaming, processingPhase, startStreaming, stopStreaming]);

  // Spacebar push-to-talk shortcut when focus isn't inside an input
  useEffect(() => {
    if (!user) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
      if (paletteOpen) return;
      event.preventDefault();
      handleToggleRecord();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [user, handleToggleRecord, paletteOpen]);

  const handleNewConversation = () => {
    stopSpeaking();
    setConversationId(null);
    setMessages([]);
    setLastTranscript(null);
    setErrorBanner(null);
  };

  const paletteActions: PaletteAction[] = [
    {
      id: "new-chat",
      group: "Actions",
      label: "Start a new conversation",
      run: handleNewConversation,
    },
    {
      id: "theme",
      group: "Actions",
      label: theme === "light" ? "Switch to dark mode" : "Switch to light mode",
      run: () => setTheme((t) => (t === "light" ? "dark" : "light")),
    },
    {
      id: "refresh",
      group: "Actions",
      label: "Refresh live data",
      run: () => {
        void refreshWorkspaceData();
      },
    },
    {
      id: "record",
      group: "Voice",
      label: isRecording ? "Stop recording" : "Start voice input",
      run: handleToggleRecord,
    },
    {
      id: "hands-free",
      group: "Voice",
      label: handsFree ? "Turn off hands-free mode" : "Turn on hands-free mode",
      run: () => setHandsFree((v) => !v),
    },
    {
      id: "voice-reply",
      group: "Voice",
      label: autoSpeak ? "Turn off voice replies" : "Turn on voice replies",
      run: () => {
        if (autoSpeak) stopSpeaking();
        setAutoSpeak((v) => !v);
      },
    },
    {
      id: "tab-appointments",
      group: "Go to",
      label: "Appointments",
      run: () => setActiveTab("appointments"),
    },
    {
      id: "tab-tickets",
      group: "Go to",
      label: "Support tickets",
      run: () => setActiveTab("tickets"),
    },
    {
      id: "tab-doctors",
      group: "Go to",
      label: "Doctors and slots",
      run: () => setActiveTab("doctors"),
    },
    {
      id: "tab-knowledge",
      group: "Go to",
      label: "Knowledge base",
      run: () => setActiveTab("knowledge"),
    },
    {
      id: "ask-doctors",
      group: "Ask assistant",
      label: "Show available doctors",
      run: () => {
        void sendAgentMessage("Show available doctors", false);
      },
    },
    {
      id: "ask-appointments",
      group: "Ask assistant",
      label: "Show my upcoming appointments",
      run: () => {
        void sendAgentMessage("Show my upcoming appointments", false);
      },
    },
    {
      id: "ask-ticket",
      group: "Ask assistant",
      label: "Raise a support ticket",
      run: () => {
        void sendAgentMessage("I want to raise a support ticket", false);
      },
    },
    {
      id: "ask-refund",
      group: "Ask assistant",
      label: "What is your refund policy?",
      run: () => {
        void sendAgentMessage("What is your clinic refund policy?", false);
      },
    },
    {
      id: "sign-out",
      group: "Account",
      label: "Sign out",
      run: handleLogout,
    },
  ];

  if (authChecking) {
    return (
      <div className="loading-screen">
        <AudioLines size={32} className="spin" />
        <p>Loading your workspace...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        backendHealthy={backendHealthy}
        onAuthenticated={(token, authUser) => {
          setStoredToken(token);
          setUser(authUser);
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="top-brand">
          <div className="brand-mark sm">
            <AudioLines size={18} />
          </div>
          <div>
            <h1>AuraVoice</h1>
            <span>Clinic Support Console</span>
          </div>
        </div>

        <div className="top-controls">
          <div
            className={`health-pill ${backendHealthy ? "ok" : backendHealthy === false ? "down" : ""}`}
          >
            <span className="dot" />
            {backendHealthy === true
              ? "Online"
              : backendHealthy === false
                ? "Offline"
                : "Connecting"}
          </div>

          <button
            type="button"
            className="ghost-btn"
            onClick={handleNewConversation}
            title="Start a fresh conversation"
          >
            <MessageSquarePlus size={15} />
            <span className="hide-sm">New chat</span>
          </button>

          <button
            type="button"
            className="palette-trigger"
            onClick={() => setPaletteOpen(true)}
            title="Command palette"
          >
            <Search size={14} />
            <span className="hide-sm">Search or ask</span>
            <kbd>Ctrl K</kbd>
          </button>

          <SettingsMenu
            autoSpeak={autoSpeak}
            onAutoSpeakChange={(value) => {
              if (!value) stopSpeaking();
              setAutoSpeak(value);
            }}
            handsFree={handsFree}
            onHandsFreeChange={setHandsFree}
            voiceLang={voiceLang}
            onVoiceLangChange={setVoiceLang}
            speechRate={speechRate}
            onSpeechRateChange={setSpeechRate}
          />

          <button
            type="button"
            className="icon-btn"
            onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            aria-label="Toggle color theme"
          >
            {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
          </button>

          <div className="user-chip">
            <span className="user-avatar" aria-hidden="true">
              {initials(user.full_name)}
            </span>
            <span className="user-name">{user.full_name}</span>
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut size={14} />
            </button>
          </div>
        </div>
      </header>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        actions={paletteActions}
        onAsk={(text) => {
          setActivePage("voice");
          void sendAgentMessage(text, false);
        }}
      />
      <Toaster toasts={toasts} onDismiss={dismissToast} />

      <div className="workspace-shell">
        <aside className="side-nav" aria-label="Main navigation">
          <nav className="side-nav-list">
            {(
              [
                { id: "voice", label: "Voice Assistant", icon: AudioLines },
                { id: "calls", label: "Phone Calls", icon: PhoneCall },
                {
                  id: "appointments",
                  label: "Appointments",
                  icon: CalendarClock,
                  badge: appointments.filter((a) => a.status !== "cancelled").length,
                },
                {
                  id: "doctors",
                  label: "Doctors",
                  icon: Stethoscope,
                  badge: doctors.length,
                },
                {
                  id: "tickets",
                  label: "Support Tickets",
                  icon: LifeBuoy,
                  badge: tickets.filter((t) => t.status !== "closed").length,
                },
                { id: "knowledge", label: "Knowledge Base", icon: BookOpen },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isActive = activePage === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`side-nav-item ${isActive ? "active" : ""}`}
                  onClick={() => {
                    setActivePage(item.id);
                    if (
                      item.id === "appointments" ||
                      item.id === "doctors" ||
                      item.id === "tickets" ||
                      item.id === "knowledge"
                    ) {
                      setActiveTab(item.id);
                    }
                  }}
                >
                  <Icon size={17} />
                  <span>{item.label}</span>
                  {"badge" in item && item.badge > 0 && (
                    <span className="nav-badge">{item.badge}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="page-stage">
          {activePage === "voice" && (
            <VoiceHub
              phase={phase}
              audioLevel={audioLevel}
              recordingSeconds={recordingSeconds}
              handsFree={handsFree}
              messages={messages}
              lastTranscript={lastTranscript}
              errorBanner={errorBanner}
              onToggleRecord={handleToggleRecord}
              onStopSpeaking={stopSpeaking}
              onSendMessage={sendAgentMessage}
              onReplayMessage={(text) => speak(text, { force: true })}
              onDismissError={() => setErrorBanner(null)}
            />
          )}

          {activePage === "calls" && <PhoneCallsView notify={notify} />}

          {(activePage === "appointments" ||
            activePage === "doctors" ||
            activePage === "tickets" ||
            activePage === "knowledge") && (
            <WorkspacePanel
              activeTab={activeTab}
              onTabChange={(tab) => {
                setActiveTab(tab);
                setActivePage(tab);
              }}
              user={user}
              appointments={appointments}
              tickets={tickets}
              doctors={doctors}
              isRefreshing={isRefreshing}
              onRefreshAll={refreshWorkspaceData}
              onSendVoicePrompt={(prompt) => {
                setActivePage("voice");
                return sendAgentMessage(prompt, false);
              }}
              notify={notify}
            />
          )}
        </main>
      </div>
    </div>
  );
}
