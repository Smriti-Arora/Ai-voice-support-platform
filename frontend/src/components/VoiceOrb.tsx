import { Loader2, Mic, Square, Volume2 } from "lucide-react";
import type { VoicePhase } from "../types/api";

interface VoiceOrbProps {
  phase: VoicePhase;
  audioLevel: number;
  recordingSeconds: number;
  handsFree: boolean;
  onToggleRecord: () => void;
  onStopSpeaking: () => void;
}

const PHASE_COPY: Record<VoicePhase, { label: string; hint: string }> = {
  idle: {
    label: "Tap mic or press Space to speak",
    hint: "Supports English, Hindi & Hinglish via Whisper AI",
  },
  listening: {
    label: "Listening to your voice...",
    hint: "Tap again or pause speaking (Hands-Free) to send",
  },
  transcribing: {
    label: "Whisper AI is transcribing...",
    hint: "Converting speech to text",
  },
  thinking: {
    label: "LangGraph Agent is thinking...",
    hint: "Running RAG, Appointment or Ticket tools",
  },
  speaking: {
    label: "Assistant is speaking...",
    hint: "Tap to interrupt or wait for next turn",
  },
};

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function VoiceOrb({
  phase,
  audioLevel,
  recordingSeconds,
  handsFree,
  onToggleRecord,
  onStopSpeaking,
}: VoiceOrbProps) {
  const isBusy = phase === "transcribing" || phase === "thinking";
  const dynamicScale = phase === "listening" ? 1 + audioLevel * 0.32 : 1;
  const copy = PHASE_COPY[phase];

  const handleClick = () => {
    if (isBusy) return;
    if (phase === "speaking") {
      onStopSpeaking();
      return;
    }
    onToggleRecord();
  };

  return (
    <div className={`voice-orb-stage phase-${phase}`}>
      <div className="orb-wrapper">
        <div
          className="orb-glow-ring outer"
          style={{
            transform: `scale(${phase === "listening" ? 1.12 + audioLevel * 0.45 : 1})`,
          }}
        />
        <div
          className="orb-glow-ring inner"
          style={{
            transform: `scale(${dynamicScale})`,
          }}
        />

        <button
          type="button"
          className="orb-core-btn"
          onClick={handleClick}
          disabled={isBusy}
          aria-label={
            phase === "listening"
              ? "Stop recording"
              : phase === "speaking"
                ? "Stop speaking"
                : "Start voice command"
          }
        >
          {phase === "listening" ? (
            <Square size={30} className="orb-icon" />
          ) : phase === "transcribing" || phase === "thinking" ? (
            <Loader2 size={32} className="orb-icon spin" />
          ) : phase === "speaking" ? (
            <Volume2 size={32} className="orb-icon" />
          ) : (
            <Mic size={32} className="orb-icon" />
          )}
        </button>
      </div>

      {/* Live audio bars */}
      <div className="waveform-bars" aria-hidden="true">
        {[0.35, 0.65, 1, 0.8, 0.5, 0.9, 0.6, 0.4].map((weight, idx) => {
          const heightPct =
            phase === "listening"
              ? Math.max(18, Math.min(100, 18 + audioLevel * 95 * weight))
              : phase === "speaking"
                ? 30 + ((idx % 3) + 1) * 18
                : phase === "thinking" || phase === "transcribing"
                  ? 28 + (idx % 2) * 24
                  : 18;
          return (
            <span
              key={idx}
              className="wave-bar"
              style={{ height: `${heightPct}%` }}
            />
          );
        })}
      </div>

      <div className="orb-status-text">
        <div className="orb-label-row">
          <span className="orb-label">{copy.label}</span>
          {phase === "listening" && (
            <span className="rec-timer">{formatDuration(recordingSeconds)}</span>
          )}
          {handsFree && phase === "idle" && (
            <span className="badge badge-cyan">Hands-Free Ready</span>
          )}
        </div>
        <p className="orb-hint">{copy.hint}</p>
      </div>
    </div>
  );
}
