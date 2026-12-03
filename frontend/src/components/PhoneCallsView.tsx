import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Link2,
  Mic,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Volume2,
} from "lucide-react";
import { api } from "../api/client";
import { useStreamingVoice } from "../hooks/useVoiceEngine";
import type { PhoneCallLog, TelephonyStatus } from "../types/api";

interface PhoneCallsViewProps {
  notify: (kind: "success" | "error" | "info", message: string) => void;
}

interface LiveCallTurn {
  speaker: "caller" | "agent";
  text: string;
  time: string;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0");
  const s = (seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function nowTime(): string {
  return new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function PhoneCallsView({ notify }: PhoneCallsViewProps) {
  const [status, setStatus] = useState<TelephonyStatus | null>(null);
  const [calls, setCalls] = useState<PhoneCallLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [showSetup, setShowSetup] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [callMode, setCallMode] = useState<"browser" | "twilio">("browser");

  // Twilio setup & outbound state
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [bindingSid, setBindingSid] = useState<string | null>(null);
  const [outboundTo, setOutboundTo] = useState("");
  const [activeTwilioCallSid, setActiveTwilioCallSid] = useState<string | null>(null);
  const [callingOutbound, setCallingOutbound] = useState(false);

  // Live Browser Calling Agent state
  const [browserCallActive, setBrowserCallActive] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [agentThinking, setAgentThinking] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [liveTurns, setLiveTurns] = useState<LiveCallTurn[]>([]);
  const callConvIdRef = useRef<string | null>(null);
  const browserCallActiveRef = useRef(false);
  browserCallActiveRef.current = browserCallActive;

  const loadData = useCallback(async () => {
    try {
      const [statusRes, callsRes] = await Promise.all([
        api.getTelephonyStatus(),
        api.listCallLogs(),
      ]);
      if (statusRes && statusRes.webhooks) {
        setStatus(statusRes);
      }
      setCalls(Array.isArray(callsRes?.calls) ? callsRes.calls : []);
    } catch {
      notify("error", "Could not reach telephony backend.");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Poll call logs automatically while a Twilio call is active
  useEffect(() => {
    if (!activeTwilioCallSid) return;
    const timer = window.setInterval(() => {
      void loadData();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeTwilioCallSid, loadData]);

  // Call duration timer
  useEffect(() => {
    if (!browserCallActive && !activeTwilioCallSid) {
      setCallSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setCallSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [browserCallActive, activeTwilioCallSid]);

  const handleVoiceTurn = useCallback(
    async (spokenText: string) => {
      const text = spokenText.trim();
      if (!text || !browserCallActiveRef.current) return;

      setInterimText("");
      setLiveTurns((prev) => [
        ...prev,
        { speaker: "caller", text, time: nowTime() },
      ]);
      setAgentThinking(true);

      let sentenceBuffer = "";
      let fullReply = "";

      try {
        await api.askAgentStream(
          {
            question: text,
            limit: 3,
            conversation_id: callConvIdRef.current,
          },
          {
            onToken: (token) => {
              fullReply += token;
              sentenceBuffer += token;
              const match = sentenceBuffer.match(/^([\s\S]*?[.!?।\n]+)\s*([\s\S]*)$/);
              if (match) {
                const sentence = match[1].trim();
                sentenceBuffer = match[2];
                if (sentence) {
                  enqueueAuraSpeech(sentence);
                }
              }
            },
            onDone: (res) => {
              callConvIdRef.current = res.conversation_id;
              const finalText = res.answer || fullReply;
              if (finalText) {
                setLiveTurns((prev) => [
                  ...prev,
                  { speaker: "agent", text: finalText, time: nowTime() },
                ]);
              }
              if (sentenceBuffer.trim()) {
                enqueueAuraSpeech(sentenceBuffer.trim());
                sentenceBuffer = "";
              }
            },
            onError: (detail) => {
              notify("error", detail);
            },
          },
        );
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "Agent failed during call.");
      } finally {
        setAgentThinking(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notify],
  );

  const {
    isStreaming,
    isAuraSpeaking,
    startStreaming,
    stopStreaming,
    enqueueAuraSpeech,
    stopAuraPlayback,
  } = useStreamingVoice({
    continuous: true,
    onInterimTranscript: (text) => {
      setInterimText(text);
    },
    onFinalTranscript: (text) => {
      void handleVoiceTurn(text);
    },
    onError: (msg) => notify("error", msg),
  });

  const handleStartBrowserCall = async () => {
    callConvIdRef.current = `call-${Date.now()}`;
    setLiveTurns([
      {
        speaker: "agent",
        text: "Hello! Welcome to AuraVoice Clinic. How can I help you today?",
        time: nowTime(),
      },
    ]);
    setBrowserCallActive(true);
    setCallSeconds(0);
    enqueueAuraSpeech("Hello! Welcome to AuraVoice Clinic. How can I help you today?");
  };

  const handleEndBrowserCall = () => {
    setBrowserCallActive(false);
    setInterimText("");
    setAgentThinking(false);
    stopStreaming();
    stopAuraPlayback();
  };

  const handleToggleCallMic = () => {
    if (isStreaming) {
      stopStreaming();
    } else {
      void startStreaming();
    }
  };

  const handlePlaceTwilioCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!outboundTo.trim() || callingOutbound) return;
    setCallingOutbound(true);
    try {
      const res = await api.placeTwilioCall({
        to_number: outboundTo.trim(),
        public_base_url: publicBaseUrl.trim() || null,
      });
      setActiveTwilioCallSid(res.call_sid);
      notify("success", `Dialing ${res.to_number} via Twilio...`);
      await loadData();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Twilio call failed.");
    } finally {
      setCallingOutbound(false);
    }
  };

  const handleHangupTwilioCall = async () => {
    if (!activeTwilioCallSid) return;
    try {
      await api.hangupTwilioCall(activeTwilioCallSid);
      notify("info", "Call ended.");
      setActiveTwilioCallSid(null);
      await loadData();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Could not hang up call.");
    }
  };

  const handleBindWebhook = async (phoneSid: string) => {
    const base = publicBaseUrl.trim();
    if (!base.startsWith("http")) {
      notify("error", "Enter your public HTTPS URL (e.g. ngrok) first.");
      return;
    }
    setBindingSid(phoneSid);
    try {
      const res = await api.configureTwilioWebhook({
        phone_sid: phoneSid,
        public_base_url: base,
      });
      notify("success", `Webhook connected to ${res.phone_number}`);
      await loadData();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Webhook update failed.");
    } finally {
      setBindingSid(null);
    }
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      notify("success", "Copied to clipboard.");
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      notify("error", "Failed to copy.");
    }
  };

  const twilioNumbers = status?.twilio_numbers ?? [];

  return (
    <div className="calls-page">
      {/* Compact Header + Status Strip */}
      <div className="calls-header">
        <div>
          <h2>AI Calling Agent</h2>
          <div className="agent-status-strip">
            <span className={`status-chip ${status?.twilio_configured ? "ok" : "warn"}`}>
              <ShieldCheck size={13} />
              Twilio {status?.twilio_configured ? "Connected" : "Not configured"}
            </span>
            <span className="status-chip">
              <Phone size={13} />
              {status?.clinic_phone_number && status.clinic_phone_number !== "Not configured"
                ? status.clinic_phone_number
                : "No Twilio number yet"}
            </span>
            <span className={`status-chip ${status?.deepgram_ready ? "ok" : "warn"}`}>
              <Volume2 size={13} />
              Deepgram Live {status?.deepgram_ready ? "Ready" : "Missing Key"}
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className={`ghost-btn ${showSetup ? "active-outline" : ""}`}
            onClick={() => setShowSetup((v) => !v)}
          >
            <Settings2 size={14} />
            Twilio Setup
          </button>
          <button
            type="button"
            className="ghost-btn"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw size={14} className={loading ? "spin" : ""} />
            Refresh
          </button>
        </div>
      </div>

      {/* Collapsible Twilio Setup Drawer (Hidden by default so main view stays clean) */}
      {showSetup && status && (
        <section className="calls-card setup-drawer">
          <div className="calls-card-title">
            <Settings2 size={17} />
            <h3>Twilio Line & Webhook Setup</h3>
          </div>
          <div className="setup-grid">
            <div>
              <label className="field-label">
                Public HTTPS URL (e.g. ngrok)
                <input
                  type="url"
                  className="text-input"
                  value={publicBaseUrl}
                  onChange={(e) => setPublicBaseUrl(e.target.value)}
                  placeholder="https://your-tunnel.ngrok-free.app"
                />
              </label>

              {twilioNumbers.length > 0 ? (
                <div className="webhook-list" style={{ marginTop: 12 }}>
                  <span className="webhook-label">Detected Twilio Numbers</span>
                  {twilioNumbers.map((num) => (
                    <div className="webhook-value-row" key={num.sid}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <strong>{num.phone_number}</strong>
                        <div className="muted-text" style={{ fontSize: 11.5 }}>
                          {num.voice_url || "Webhook not bound"}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ghost-btn"
                        disabled={bindingSid === num.sid}
                        onClick={() => void handleBindWebhook(num.sid)}
                      >
                        <Link2 size={13} />
                        {bindingSid === num.sid ? "Binding..." : "Bind Webhook"}
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted-text" style={{ marginTop: 10 }}>
                  {status.twilio_error
                    ? `Twilio note: ${status.twilio_error}`
                    : "Claim a phone number in Twilio Console so callers can dial it directly."}
                </p>
              )}
            </div>

            <div className="webhook-list">
              {(
                [
                  ["Twilio Inbound Webhook (POST)", status.webhooks.twilio_voice_url],
                  ["Twilio Media Stream (WSS)", status.webhooks.twilio_stream_url],
                ] as const
              ).map(([label, url]) => (
                <div className="webhook-item" key={label}>
                  <span className="webhook-label">{label}</span>
                  <div className="webhook-value-row">
                    <code>{url}</code>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void handleCopy(label, url)}
                      title="Copy"
                    >
                      {copiedKey === label ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Main Calling Agent Workspace */}
      <div className="calls-grid">
        {/* Left: Live Phone Call Console */}
        <section className="calls-card caller-console">
          <div className="mode-tabs">
            <button
              type="button"
              className={`mode-tab ${callMode === "browser" ? "active" : ""}`}
              onClick={() => setCallMode("browser")}
            >
              <PhoneCall size={14} />
              Voice Call Agent (Live)
            </button>
            <button
              type="button"
              className={`mode-tab ${callMode === "twilio" ? "active" : ""}`}
              onClick={() => setCallMode("twilio")}
            >
              <PhoneOutgoing size={14} />
              Dial Real Phone (Twilio)
            </button>
          </div>

          {callMode === "browser" ? (
            <div className="phone-stage">
              <div className={`phone-avatar ${browserCallActive ? "live" : ""}`}>
                <PhoneCall size={28} />
              </div>
              <h3 className="phone-title">
                {browserCallActive ? "AuraVoice Clinic Agent — On Call" : "Clinic AI Calling Agent"}
              </h3>
              <p className="phone-subtitle">
                {browserCallActive
                  ? isAuraSpeaking
                    ? `Agent speaking • ${formatDuration(callSeconds)}`
                    : agentThinking
                      ? `Thinking... • ${formatDuration(callSeconds)}`
                      : isStreaming
                        ? `Listening to you • ${formatDuration(callSeconds)}`
                        : `Connected • ${formatDuration(callSeconds)}`
                  : "Start a live voice phone call to talk to the AI receptionist naturally."}
              </p>

              {interimText && (
                <div className="live-caption">"{interimText}"</div>
              )}

              <div className="phone-actions">
                {!browserCallActive ? (
                  <button
                    type="button"
                    className="call-start-btn"
                    onClick={() => void handleStartBrowserCall()}
                  >
                    <Phone size={17} />
                    Start Voice Call
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`ghost-btn ${isStreaming ? "active-outline" : ""}`}
                      onClick={handleToggleCallMic}
                    >
                      <Mic size={16} />
                      {isStreaming ? "Pause Mic" : "Resume Mic"}
                    </button>
                    <button
                      type="button"
                      className="call-end-btn"
                      onClick={handleEndBrowserCall}
                    >
                      <PhoneOff size={17} />
                      End Call
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="phone-stage">
              <div className={`phone-avatar ${activeTwilioCallSid ? "live" : ""}`}>
                <PhoneOutgoing size={28} />
              </div>
              <h3 className="phone-title">
                {activeTwilioCallSid ? `On Call with ${outboundTo}` : "Outbound Twilio Call"}
              </h3>
              <p className="phone-subtitle">
                {activeTwilioCallSid
                  ? `Twilio Call Active • ${formatDuration(callSeconds)}`
                  : "Place an outbound AI phone call from your clinic Twilio number."}
              </p>

              {!activeTwilioCallSid ? (
                <form className="dial-form" onSubmit={(e) => void handlePlaceTwilioCall(e)}>
                  <input
                    type="tel"
                    className="text-input dial-input"
                    value={outboundTo}
                    onChange={(e) => setOutboundTo(e.target.value)}
                    placeholder="+919876543210"
                  />
                  <button
                    type="submit"
                    className="call-start-btn"
                    disabled={callingOutbound || !status?.twilio_configured}
                  >
                    <PhoneOutgoing size={16} />
                    {callingOutbound ? "Dialing..." : "Call Now"}
                  </button>
                </form>
              ) : (
                <div className="phone-actions">
                  <button
                    type="button"
                    className="call-end-btn"
                    onClick={() => void handleHangupTwilioCall()}
                  >
                    <PhoneOff size={17} />
                    Hang Up
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right: Live Call Transcript */}
        <section className="calls-card">
          <div className="calls-card-title">
            <PhoneIncoming size={18} />
            <h3>Live Call Transcript</h3>
          </div>
          {liveTurns.length === 0 ? (
            <p className="muted-text">
              Start a voice call on the left to see the real-time conversation between caller and AI agent.
            </p>
          ) : (
            <div className="live-transcript-feed">
              {liveTurns.map((turn, idx) => (
                <div key={idx} className={`transcript-bubble ${turn.speaker}`}>
                  <div className="bubble-meta">
                    <strong>{turn.speaker === "agent" ? "AI Agent" : "Caller"}</strong>
                    <span>{turn.time}</span>
                  </div>
                  <p>{turn.text}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Recent Twilio / Phone Call Logs */}
      <section className="calls-card">
        <div className="calls-card-title">
          <PhoneCall size={18} />
          <h3>Recent Phone Calls ({calls.length})</h3>
        </div>
        {calls.length === 0 ? (
          <p className="muted-text">
            No Twilio phone calls yet. Once a call connects to your Twilio number, its live transcript will appear here.
          </p>
        ) : (
          <div className="call-logs-list">
            {calls.map((call) => (
              <div className="call-log-item" key={call.call_sid}>
                <div className="call-log-head">
                  <div>
                    <strong>{call.caller_number}</strong>
                    <span className="call-provider-tag">{call.provider}</span>
                  </div>
                  <span className={`call-status-tag ${call.status}`}>{call.status}</span>
                </div>
                {call.turns.length > 0 && (
                  <div className="call-turns">
                    {call.turns.map((turn, idx) => (
                      <div className="call-turn" key={idx}>
                        <p>
                          <strong>Caller:</strong> {turn.caller}
                        </p>
                        <p>
                          <strong>Agent:</strong> {turn.agent}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
