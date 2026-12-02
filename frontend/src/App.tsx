import { useCallback, useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Headphones,
  LogOut,
  MessageSquarePlus,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  api,
  ApiError,
  getStoredToken,
  setOnUnauthorized,
  setStoredToken,
} from "./api/client";
import { AuthView } from "./components/AuthView";
import { VoiceHub } from "./components/VoiceHub";
import { WorkspacePanel } from "./components/WorkspacePanel";
import { useVoiceEngine, type VoiceLang } from "./hooks/useVoiceEngine";
import type {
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

export default function App() {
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
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const conversationIdRef = useRef<string | null>(null);
  conversationIdRef.current = conversationId;

  const handsFreeRef = useRef(handsFree);
  handsFreeRef.current = handsFree;

  const startRecordingRef = useRef<() => Promise<void>>(async () => {});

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
      setProcessingPhase("thinking");

      try {
        const res = await api.askAgent({
          question: text,
          limit: 3,
          conversation_id: conversationIdRef.current,
        });

        setConversationId(res.conversation_id);

        const assistantMsg: ChatMessage = {
          id: makeId(),
          role: "assistant",
          text: res.answer,
          timestamp: nowClock(),
          intent: res.intent ?? null,
          mode: res.mode,
          sources: res.sources,
          needsConfirmation: Boolean(res.needs_confirmation),
        };

        setMessages((prev) => [...prev, assistantMsg]);
        setProcessingPhase("idle");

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
    isRecording,
    isSpeaking,
    audioLevel,
    recordingSeconds,
    startRecording,
    stopRecording,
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

  const phase: VoicePhase = isRecording
    ? "listening"
    : processingPhase !== "idle"
      ? processingPhase
      : isSpeaking
        ? "speaking"
        : "idle";

  const handleToggleRecord = useCallback(() => {
    if (processingPhase !== "idle") return;
    if (isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  }, [isRecording, processingPhase, startRecording, stopRecording]);

  // Spacebar push-to-talk shortcut when focus isn't inside an input
  useEffect(() => {
    if (!user) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      event.preventDefault();
      handleToggleRecord();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [user, handleToggleRecord]);

  const handleNewConversation = () => {
    stopSpeaking();
    setConversationId(null);
    setMessages([]);
    setLastTranscript(null);
    setErrorBanner(null);
  };

  if (authChecking) {
    return (
      <div className="loading-screen">
        <AudioLines size={32} className="spin" />
        <p>Connecting to AuraVoice...</p>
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
            <AudioLines size={19} />
          </div>
          <div>
            <h1>AuraVoice</h1>
            <span>AI Voice Support Command Center</span>
          </div>
        </div>

        <div className="top-controls">
          <div
            className={`health-pill ${backendHealthy ? "ok" : backendHealthy === false ? "down" : ""}`}
          >
            <span className="dot" />
            {backendHealthy === true ? "API Online" : "API Offline"}
          </div>

          <button
            type="button"
            className={`toggle-pill ${handsFree ? "active" : ""}`}
            onClick={() => setHandsFree((v) => !v)}
            title="Automatically listen again after AI finishes speaking"
          >
            <Headphones size={14} />
            <span>Hands-Free {handsFree ? "ON" : "OFF"}</span>
          </button>

          <button
            type="button"
            className={`toggle-pill ${autoSpeak ? "active" : ""}`}
            onClick={() => {
              if (autoSpeak) stopSpeaking();
              setAutoSpeak((v) => !v);
            }}
            title="Toggle automatic voice replies (TTS)"
          >
            {autoSpeak ? <Volume2 size={14} /> : <VolumeX size={14} />}
            <span>Voice Reply</span>
          </button>

          <select
            className="lang-select"
            value={voiceLang}
            onChange={(e) => setVoiceLang(e.target.value as VoiceLang)}
            title="Preferred TTS voice language"
          >
            <option value="auto">Lang: Auto</option>
            <option value="en-IN">English (IN)</option>
            <option value="hi-IN">Hindi (IN)</option>
            <option value="en-US">English (US)</option>
          </select>

          <select
            className="lang-select"
            value={speechRate}
            onChange={(e) => setSpeechRate(Number(e.target.value))}
            title="Voice playback speed"
          >
            <option value={0.9}>0.9x</option>
            <option value={1.05}>1.0x</option>
            <option value={1.2}>1.2x</option>
          </select>

          <button
            type="button"
            className="ghost-btn sm"
            onClick={handleNewConversation}
            title="Start a fresh conversation thread"
          >
            <MessageSquarePlus size={14} />
            <span>New Chat</span>
          </button>

          <div className="user-chip">
            <span>{user.full_name}</span>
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

      <main className="main-grid">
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

        <WorkspacePanel
          activeTab={activeTab}
          onTabChange={setActiveTab}
          user={user}
          appointments={appointments}
          tickets={tickets}
          doctors={doctors}
          isRefreshing={isRefreshing}
          onRefreshAll={refreshWorkspaceData}
          onSendVoicePrompt={(prompt) => sendAgentMessage(prompt, false)}
        />
      </main>
    </div>
  );
}
