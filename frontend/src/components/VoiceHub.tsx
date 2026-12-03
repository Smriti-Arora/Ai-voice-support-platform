import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowDown,
  Copy,
  Bot,
  CalendarClock,
  Check,
  FileText,
  LifeBuoy,
  Mic,
  Send,
  Stethoscope,
  Volume2,
  X,
} from "lucide-react";
import type { ChatMessage, VoicePhase } from "../types/api";
import { VoiceDock } from "./VoiceDock";

interface VoiceHubProps {
  phase: VoicePhase;
  audioLevel: number;
  recordingSeconds: number;
  handsFree: boolean;
  messages: ChatMessage[];
  lastTranscript: string | null;
  errorBanner: string | null;
  onToggleRecord: () => void;
  onStopSpeaking: () => void;
  onSendMessage: (text: string, viaVoice?: boolean) => Promise<void>;
  onReplayMessage: (text: string) => void;
  onDismissError: () => void;
}

const QUICK_COMMANDS: { label: string; hint: string; icon: typeof Mic }[] = [
  {
    label: "Show available doctors",
    hint: "Browse the clinic directory",
    icon: Stethoscope,
  },
  {
    label: "Book an appointment tomorrow at 10 AM",
    hint: "Schedule a visit",
    icon: CalendarClock,
  },
  {
    label: "Show my upcoming appointments",
    hint: "Review your bookings",
    icon: CalendarClock,
  },
  {
    label: "Raise a support ticket for billing issue",
    hint: "Open a new request",
    icon: LifeBuoy,
  },
  {
    label: "Show my open tickets",
    hint: "Track ticket status",
    icon: LifeBuoy,
  },
  {
    label: "What is your clinic refund policy?",
    hint: "Search the knowledge base",
    icon: FileText,
  },
];

const INTENT_META: Record<
  string,
  { label: string; className: string; icon: typeof CalendarClock }
> = {
  appointment: {
    label: "Appointments",
    className: "intent-appointment",
    icon: CalendarClock,
  },
  ticket: {
    label: "Support tickets",
    className: "intent-ticket",
    icon: LifeBuoy,
  },
  knowledge: {
    label: "Knowledge base",
    className: "intent-knowledge",
    icon: FileText,
  },
};

const STATUS_LABEL: Record<VoicePhase, string> = {
  idle: "Ready",
  listening: "Listening",
  transcribing: "Transcribing",
  thinking: "Thinking",
  speaking: "Speaking",
};

export function VoiceHub({
  phase,
  audioLevel,
  recordingSeconds,
  handsFree,
  messages,
  errorBanner,
  onToggleRecord,
  onStopSpeaking,
  onSendMessage,
  onReplayMessage,
  onDismissError,
}: VoiceHubProps) {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);

  const isBusy = phase === "transcribing" || phase === "thinking";
  const lastMessage = messages[messages.length - 1];
  const showConfirmationBar =
    lastMessage?.role === "assistant" && lastMessage.needsConfirmation && !isBusy;

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, phase]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJump(distanceFromBottom > 140);
  };

  const jumpToLatest = () => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  };

  const copyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 1600);
    } catch {
      // Clipboard can be blocked by the browser; the text stays selectable.
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || isBusy) return;
    setDraft("");
    await onSendMessage(text, false);
  };

  return (
    <section className="voice-hub card">
      <header className="panel-header">
        <div>
          <h2>Conversation</h2>
          <p>Speak or type. Replies are grounded in your clinic data.</p>
        </div>
        <span className={`status-badge status-${phase}`}>
          <span className="dot" />
          {STATUS_LABEL[phase]}
        </span>
      </header>

      {errorBanner && (
        <div className="error-banner inline" role="alert">
          <AlertCircle size={16} />
          <span>{errorBanner}</span>
          <button type="button" onClick={onDismissError} aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}

      <div className="messages-scroll" ref={scrollRef} onScroll={handleScroll}>
        {messages.length === 0 ? (
          <div className="empty-conversation">
            <div className="empty-icon">
              <Bot size={24} />
            </div>
            <h3>How can I help today?</h3>
            <p>
              Ask about clinic policies, check doctor availability, manage
              appointments or raise a support ticket.
            </p>
            <div className="suggestion-grid">
              {QUICK_COMMANDS.map((cmd) => {
                const Icon = cmd.icon;
                return (
                  <button
                    key={cmd.label}
                    type="button"
                    className="suggestion-card"
                    disabled={isBusy}
                    onClick={() => onSendMessage(cmd.label, false)}
                  >
                    <span className="suggestion-icon">
                      <Icon size={16} />
                    </span>
                    <span className="suggestion-text">
                      <strong>{cmd.label}</strong>
                      <small>{cmd.hint}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const intentInfo = msg.intent ? INTENT_META[msg.intent] : null;
            const IntentIcon = intentInfo?.icon ?? Bot;

            return (
              <div key={msg.id} className={`msg-row ${msg.role}`}>
                {msg.role === "assistant" && (
                  <div className="avatar" aria-hidden="true">
                    <Bot size={16} />
                  </div>
                )}

                <div className="msg-content">
                  <div className="msg-meta">
                    <span className="msg-author">
                      {msg.role === "user" ? (
                        <>
                          {msg.viaVoice && <Mic size={11} />}
                          You
                        </>
                      ) : (
                        "AuraVoice Assistant"
                      )}
                    </span>
                    <span className="msg-time">{msg.timestamp}</span>
                    {msg.role === "assistant" && intentInfo && (
                      <span className={`intent-pill ${intentInfo.className}`}>
                        <IntentIcon size={11} />
                        {intentInfo.label}
                      </span>
                    )}
                  </div>

                  <div className={`msg-bubble ${msg.role}`}>
                    <p className="msg-text">{msg.text}</p>
                  </div>

                  {msg.sources && msg.sources.length > 0 && (
                    <div className="sources-row">
                      {msg.sources.map((src, i) => (
                        <span key={`${src.title}-${i}`} className="source-chip">
                          <FileText size={11} />
                          {src.title} #{src.chunk_index + 1}
                        </span>
                      ))}
                    </div>
                  )}

                  {msg.role === "assistant" && (
                    <div className="msg-actions">
                      <button
                        type="button"
                        className="replay-btn"
                        onClick={() => onReplayMessage(msg.text)}
                        title="Read aloud"
                      >
                        <Volume2 size={13} /> Listen
                      </button>
                      <button
                        type="button"
                        className={`replay-btn ${copiedId === msg.id ? "copied" : ""}`}
                        onClick={() => void copyMessage(msg.id, msg.text)}
                        title="Copy reply"
                      >
                        {copiedId === msg.id ? <Check size={13} /> : <Copy size={13} />}
                        {copiedId === msg.id ? "Copied" : "Copy"}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {phase === "thinking" && (
          <div className="msg-row assistant">
            <div className="avatar" aria-hidden="true">
              <Bot size={16} />
            </div>
            <div className="msg-content">
              <div className="msg-bubble assistant typing" aria-label="Assistant is typing">
                <span className="typing-dot" />
                <span className="typing-dot" />
                <span className="typing-dot" />
              </div>
            </div>
          </div>
        )}
      </div>

      {showJump && (
        <button type="button" className="jump-btn" onClick={jumpToLatest}>
          <ArrowDown size={14} /> Latest
        </button>
      )}

      {showConfirmationBar && (
        <div className="confirm-bar">
          <span>The assistant needs your confirmation to continue.</span>
          <div className="confirm-actions">
            <button
              type="button"
              className="confirm-no"
              onClick={() => onSendMessage("No, cancel that.", false)}
            >
              <X size={14} /> Cancel
            </button>
            <button
              type="button"
              className="confirm-yes"
              onClick={() => onSendMessage("Yes, please confirm and proceed.", false)}
            >
              <Check size={14} /> Confirm
            </button>
          </div>
        </div>
      )}

      <VoiceDock
        phase={phase}
        audioLevel={audioLevel}
        recordingSeconds={recordingSeconds}
        handsFree={handsFree}
        onToggleRecord={onToggleRecord}
        onStopSpeaking={onStopSpeaking}
      />

      <form className="composer" onSubmit={handleSubmit}>
        <input
          type="text"
          placeholder="Type a message, e.g. Book Dr. Sharma tomorrow at 10 AM"
          aria-label="Message"
          value={draft}
          disabled={isBusy}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          type="submit"
          className="primary-btn send-btn"
          disabled={!draft.trim() || isBusy}
        >
          <Send size={15} />
          <span>Send</span>
        </button>
      </form>
    </section>
  );
}
