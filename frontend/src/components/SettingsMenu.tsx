import { useEffect, useRef, useState } from "react";
import { Settings } from "lucide-react";
import type { VoiceLang } from "../hooks/useVoiceEngine";

interface SettingsMenuProps {
  autoSpeak: boolean;
  onAutoSpeakChange: (value: boolean) => void;
  handsFree: boolean;
  onHandsFreeChange: (value: boolean) => void;
  voiceLang: VoiceLang;
  onVoiceLangChange: (value: VoiceLang) => void;
  speechRate: number;
  onSpeechRateChange: (value: number) => void;
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`switch ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function SettingsMenu({
  autoSpeak,
  onAutoSpeakChange,
  handsFree,
  onHandsFreeChange,
  voiceLang,
  onVoiceLangChange,
  speechRate,
  onSpeechRateChange,
}: SettingsMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="settings-menu" ref={rootRef}>
      <button
        type="button"
        className={`icon-btn ${open ? "active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Voice settings"
      >
        <Settings size={16} />
      </button>

      {open && (
        <div className="popover" role="dialog" aria-label="Voice settings">
          <div className="popover-title">Voice settings</div>

          <div className="settings-row">
            <div>
              <strong>Voice replies</strong>
              <span>Read assistant answers aloud</span>
            </div>
            <Switch
              checked={autoSpeak}
              onChange={onAutoSpeakChange}
              label="Voice replies"
            />
          </div>

          <div className="settings-row">
            <div>
              <strong>Hands-free mode</strong>
              <span>Listen again after each reply</span>
            </div>
            <Switch
              checked={handsFree}
              onChange={onHandsFreeChange}
              label="Hands-free mode"
            />
          </div>

          <div className="settings-row">
            <div>
              <strong>Reply language</strong>
              <span>Voice used for playback</span>
            </div>
            <select
              className="select"
              value={voiceLang}
              onChange={(e) => onVoiceLangChange(e.target.value as VoiceLang)}
            >
              <option value="auto">Auto</option>
              <option value="en-IN">English (India)</option>
              <option value="hi-IN">Hindi (India)</option>
              <option value="en-US">English (US)</option>
            </select>
          </div>

          <div className="settings-row">
            <div>
              <strong>Playback speed</strong>
              <span>How fast replies are spoken</span>
            </div>
            <select
              className="select"
              value={speechRate}
              onChange={(e) => onSpeechRateChange(Number(e.target.value))}
            >
              <option value={0.9}>0.9x</option>
              <option value={1.05}>1.0x</option>
              <option value={1.2}>1.2x</option>
            </select>
          </div>
        </div>
      )}
    </div>
  );
}
