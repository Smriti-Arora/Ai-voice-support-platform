import { useState, type FormEvent } from "react";
import { ArrowRight, AudioLines, CheckCircle2, Lock, Mail, Mic, User as UserIcon } from "lucide-react";
import { api, ApiError } from "../api/client";
import { canUseBrowserDictation, dictateOnce } from "../hooks/useVoiceEngine";
import type { User } from "../types/api";

interface AuthViewProps {
  backendHealthy: boolean | null;
  onAuthenticated: (token: string, user: User) => void;
}

export function AuthView({ backendHealthy, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dictatingField, setDictatingField] = useState<string | null>(null);

  const dictationSupported = canUseBrowserDictation();

  const handleDictate = (field: "fullName" | "email") => {
    setError(null);
    setDictatingField(field);
    dictateOnce(
      (transcript) => {
        setDictatingField(null);
        if (field === "fullName") {
          setFullName(transcript);
        } else {
          const normalizedEmail = transcript
            .toLowerCase()
            .replace(/\s+at\s+/g, "@")
            .replace(/\s+dot\s+/g, ".")
            .replace(/\s+/g, "");
          setEmail(normalizedEmail);
        }
      },
      (err) => {
        setDictatingField(null);
        setError(err);
      },
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      if (mode === "register") {
        await api.register({
          full_name: fullName.trim(),
          email: email.trim(),
          password,
        });
      }

      const tokenRes = await api.login({
        email: email.trim(),
        password,
      });

      localStorage.setItem("auravoice_access_token", tokenRes.access_token);
      const user = await api.me();
      onAuthenticated(tokenRes.access_token, user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.detail);
      } else {
        setError("Could not connect to the backend server.");
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-backdrop-glow" />
      <div className="auth-card">
        <div className="auth-brand">
          <div className="brand-mark">
            <AudioLines size={24} />
          </div>
          <div>
            <h1>AuraVoice AI</h1>
            <p>Voice-First Clinic & Support Command Center</p>
          </div>
          <div className={`health-pill ${backendHealthy ? "ok" : backendHealthy === false ? "down" : ""}`}>
            <span className="dot" />
            {backendHealthy === true
              ? "API Online"
              : backendHealthy === false
                ? "API Offline"
                : "Checking..."}
          </div>
        </div>

        <div className="auth-feature-strip">
          <span>
            <CheckCircle2 size={14} /> Whisper Multilingual STT
          </span>
          <span>
            <CheckCircle2 size={14} /> Appointments & Slots
          </span>
          <span>
            <CheckCircle2 size={14} /> Support Tickets & RAG
          </span>
        </div>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            className={mode === "login" ? "active" : ""}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            className={mode === "register" ? "active" : ""}
            onClick={() => {
              setMode("register");
              setError(null);
            }}
          >
            Create Account
          </button>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          {mode === "register" && (
            <label className="field">
              <span>Full Name</span>
              <div className="input-wrap">
                <UserIcon size={16} />
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder="Shivam Arora"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
                {dictationSupported && (
                  <button
                    type="button"
                    className={`mic-inline-btn ${dictatingField === "fullName" ? "active" : ""}`}
                    onClick={() => handleDictate("fullName")}
                    title="Dictate full name"
                  >
                    <Mic size={14} />
                  </button>
                )}
              </div>
            </label>
          )}

          <label className="field">
            <span>Email Address</span>
            <div className="input-wrap">
              <Mail size={16} />
              <input
                type="email"
                required
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              {dictationSupported && (
                <button
                  type="button"
                  className={`mic-inline-btn ${dictatingField === "email" ? "active" : ""}`}
                  onClick={() => handleDictate("email")}
                  title="Dictate email"
                >
                  <Mic size={14} />
                </button>
              )}
            </div>
          </label>

          <label className="field">
            <span>Password</span>
            <div className="input-wrap">
              <Lock size={16} />
              <input
                type="password"
                required
                minLength={8}
                maxLength={128}
                placeholder="Minimum 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </label>

          {error && <div className="error-banner">{error}</div>}

          <button type="submit" className="primary-btn full" disabled={loading}>
            {loading
              ? "Connecting..."
              : mode === "login"
                ? "Enter Voice Command Center"
                : "Create Account & Enter"}
            <ArrowRight size={16} />
          </button>
        </form>
      </div>
    </div>
  );
}
