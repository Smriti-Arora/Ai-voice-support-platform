import { Loader2, Mic, Square, Volume2 } from "lucide-react";
import type { VoicePhase } from "../types/api";

interface VoiceDockProps {
  phase: VoicePhase;
  audioLevel: number;
  recordingSeconds: number;
  handsFree: boolean;
  onToggleRecord: () => void;
  onStopSpeaking: () => void;
}

const PHASE_COPY: Record<VoicePhase, { label: string; hint: string }> = {
  idle: {
    label: "Tap the microphone to speak",
    hint: "Or press Space. English, Hindi and Hinglish supported.",
  },
  listening: {
    label: "Listening",
    hint: "Tap again when you are done speaking.",
  },
  transcribing: {
    label: "Transcribing your message",
    hint: "Converting speech to text.",
  },
  thinking: {
    label: "Working on your request",
    hint: "Checking records and preparing a reply.",
  },
  speaking: {
    label: "Assistant is speaking",
    hint: "Tap to interrupt.",
  },
};

const BAR_WEIGHTS = [
  0.4, 0.65, 0.5, 0.85, 1, 0.7, 0.9, 0.55, 0.75, 1, 0.8, 0.6, 0.9, 0.5, 0.7, 0.45,
];

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function VoiceDock({
  phase,
  audioLevel,
  recordingSeconds,
  handsFree,
  onToggleRecord,
  onStopSpeaking,
}: VoiceDockProps) {
  const isBusy = phase === "transcribing" || phase === "thinking";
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
    <div className={`voice-dock phase-${phase}`}>
      <button
        type="button"
        className="dock-mic"
        onClick={handleClick}
        disabled={isBusy}
        aria-label={
          phase === "listening"
            ? "Stop recording"
            : phase === "speaking"
              ? "Stop speaking"
              : "Start voice input"
        }
      >
        {phase === "listening" ? (
          <Square size={18} fill="currentColor" />
        ) : isBusy ? (
          <Loader2 size={20} className="spin" />
        ) : phase === "speaking" ? (
          <Volume2 size={20} />
        ) : (
          <Mic size={20} />
        )}
      </button>

      <div className="dock-info" aria-live="polite">
        <div className="dock-title">
          <span>{copy.label}</span>
          {phase === "listening" && (
            <span className="rec-timer">{formatDuration(recordingSeconds)}</span>
          )}
          {handsFree && phase === "idle" && (
            <span className="badge">Hands-free on</span>
          )}
        </div>
        <div className="dock-hint">{copy.hint}</div>
      </div>

      <div className="dock-wave" aria-hidden="true">
        {BAR_WEIGHTS.map((weight, idx) => {
          const heightPct =
            phase === "listening"
              ? Math.max(12, Math.min(100, 12 + audioLevel * 100 * weight))
              : phase === "speaking"
                ? 28 + weight * 55
                : isBusy
                  ? 20 + weight * 30
                  : 12;
          return (
            <span
              key={idx}
              className="wave-bar"
              style={{
                height: `${heightPct}%`,
                animationDelay: `${idx * 70}ms`,
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
