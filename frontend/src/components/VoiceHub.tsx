import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Bot,
  CalendarClock,
  Check,
  FileText,
  LifeBuoy,
  Mic,
  Send,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import type { ChatMessage, VoicePhase } from "../types/api";
import { VoiceOrb } from "./VoiceOrb";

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

const QUICK_COMMANDS = [
  "Show available doctors",
  "Book an appointment tomorrow at 10 AM",
  "Show my upcoming appointments",
  "Raise a support ticket for billing issue",
  "Show my open tickets",
  "What is your clinic refund policy?",
];

const INTENT_META: Record<
  string,
  { label: string; className: string; icon: typeof CalendarClock }
> = {
  appointment: {
    label: "Appointment Agent",
    className: "intent-appointment",
    icon: CalendarClock,
  },
  ticket: {
    label: "Ticket Agent",
    className: "intent-ticket",
    icon: LifeBuoy,
  },
  knowledge: {
    label: "Knowledge RAG",
    className: "intent-knowledge",
    icon: FileText,
  },
};

export function VoiceHub({
  phase,
  audioLevel,
  recordingSeconds,
  handsFree,
  messages,
  lastTranscript,
  errorBanner,
  onToggleRecord,
  onStopSpeaking,
  onSendMessage,
  onReplayMessage,
  onDismissError,
}: VoiceHubProps) {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const isBusy = phase === "transcribing" || phase === "thinking";
  const lastMessage = messages[messages.length - 1];
  const showConfirmationBar =
    lastMessage?.role === "assistant" && lastMessage.needsConfirmation && !isBusy;

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, phase]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || isBusy) return;
    setDraft("");
    await onSendMessage(text, false);
  };

  return (
    <section className="voice-hub">
      <div className="voice-stage-card">
        {/* Pipeline stepper */}
        <div className="pipeline-stepper">
          <span className={`step ${phase === "listening" ? "active" : ""}`}>
            1. Mic Capture
          </span>
          <span className="step-sep">→</span>
          <span className={`step ${phase === "transcribing" ? "active" : ""}`}>
            2. Whisper STT
          </span>
          <span className="step-sep">→</span>
          <span className={`step ${phase === "thinking" ? "active" : ""}`}>
            3. LangGraph Agent
          </span>
          <span className="step-sep">→</span>
          <span className={`step ${phase === "speaking" ? "active" : ""}`}>
            4. Voice Reply
          </span>
        </div>

        <VoiceOrb
          phase={phase}
          audioLevel={audioLevel}
          recordingSeconds={recordingSeconds}
          handsFree={handsFree}
          onToggleRecord={onToggleRecord}
          onStopSpeaking={onStopSpeaking}
        />

        {lastTranscript && (
          <div className="last-transcript-pill">
            <Mic size={13} />
            <span>Heard: &ldquo;{lastTranscript}&rdquo;</span>
          </div>
        )}

        {errorBanner && (
          <div className="error-banner inline">
            <span>{errorBanner}</span>
            <button type="button" onClick={onDismissError} aria-label="Dismiss error">
              <X size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Conversation Timeline */}
      <div className="conversation-card">
        <div className="conversation-header">
          <div className="conv-title">
            <Sparkles size={16} />
            <span>Voice Agent Conversation</span>
          </div>
          <span className="conv-subtitle">
            Speak naturally in English, Hindi, or Hinglish
          </span>
        </div>

        <div className="messages-scroll" ref={scrollRef}>
          {messages.length === 0 ? (
            <div className="empty-conversation">
              <Bot size={28} />
              <h3>Ready for your voice command</h3>
              <p>
                Ask about clinic policies, check doctor availability, book or
                reschedule appointments, or raise &amp; manage support tickets —
                all hands-free.
              </p>
              <div className="quick-chips">
                {QUICK_COMMANDS.map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    className="chip-btn"
                    disabled={isBusy}
                    onClick={() => onSendMessage(cmd, false)}
                  >
                    {cmd}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              const intentInfo = msg.intent ? INTENT_META[msg.intent] : null;
              const IntentIcon = intentInfo?.icon ?? Bot;

              return (
                <div key={msg.id} className={`msg-row ${msg.role}`}>
                  <div className={`msg-bubble ${msg.role}`}>
                    <div className="msg-meta">
                      <span className="msg-author">
                        {msg.role === "user" ? (
                          <>
                            {msg.viaVoice && <Mic size={12} />}
                            You
                          </>
                        ) : (
                          <>
                            <Bot size={13} />
                            AuraVoice Agent
                          </>
                        )}
                      </span>

                      {msg.role === "assistant" && intentInfo && (
                        <span className={`intent-pill ${intentInfo.className}`}>
                          <IntentIcon size={11} />
                          {intentInfo.label}
                        </span>
                      )}

                      <span className="msg-time">{msg.timestamp}</span>
                    </div>

                    <p className="msg-text">{msg.text}</p>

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
                          <Volume2 size={13} /> Speak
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
              <div className="msg-bubble assistant typing">
                <span className="typing-dot" />
                <span className="typing-dot" />
                <span className="typing-dot" />
              </div>
            </div>
          )}
        </div>

        {showConfirmationBar && (
          <div className="confirm-bar">
            <span>Agent is awaiting your confirmation (say &ldquo;Yes&rdquo; or tap):</span>
            <div className="confirm-actions">
              <button
                type="button"
                className="confirm-yes"
                onClick={() => onSendMessage("Yes, please confirm and proceed.", false)}
              >
                <Check size={14} /> Yes, Confirm
              </button>
              <button
                type="button"
                className="confirm-no"
                onClick={() => onSendMessage("No, cancel that.", false)}
              >
                <X size={14} /> Cancel
              </button>
            </div>
          </div>
        )}

        <form className="chat-input-bar" onSubmit={handleSubmit}>
          <input
            type="text"
            placeholder="Or type a message to the agent (e.g. 'Book Dr. Sharma tomorrow at 10 AM')..."
            value={draft}
            disabled={isBusy}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            type="button"
            className={`icon-btn mic-fallback ${phase === "listening" ? "recording" : ""}`}
            onClick={onToggleRecord}
            disabled={isBusy}
            title="Speak command"
          >
            <Mic size={17} />
          </button>
          <button
            type="submit"
            className="primary-btn send-btn"
            disabled={!draft.trim() || isBusy}
          >
            <Send size={15} />
          </button>
        </form>
      </div>
    </section>
  );
}
