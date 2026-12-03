import { useState, type FormEvent } from "react";
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  CalendarClock,
  Languages,
  LifeBuoy,
  Loader2,
  Lock,
  Mail,
  Mic,
  User as UserIcon,
  Eye,
  EyeOff,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { canUseBrowserDictation, dictateOnce } from "../hooks/useVoiceEngine";
import type { User } from "../types/api";

interface AuthViewProps {
  backendHealthy: boolean | null;
  onAuthenticated: (token: string, user: User) => void;
}

const HIGHLIGHTS = [
  { icon: CalendarClock, text: "Appointment booking with live slot availability" },
  { icon: LifeBuoy, text: "Support tickets with priority and status tracking" },
  { icon: BookOpen, text: "Answers grounded in your clinic knowledge base" },
  { icon: Languages, text: "Voice input in English, Hindi and Hinglish" },
];

export function AuthView({ backendHealthy, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dictatingField, setDictatingField] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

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

  const switchMode = (next: "login" | "register") => {
    setMode(next);
    setError(null);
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
      <aside className="auth-hero">
        <div className="auth-hero-brand">
          <div className="brand-mark">
            <AudioLines size={20} />
          </div>
          <span>AuraVoice</span>
        </div>

        <div className="auth-hero-body">
          <h2>Voice-first support for modern clinics</h2>
          <p>
            Let patients and staff book appointments, manage tickets and get
            answers just by talking.
          </p>
          <ul className="auth-points">
            {HIGHLIGHTS.map(({ icon: Icon, text }) => (
              <li key={text}>
                <span className="auth-point-icon">
                  <Icon size={16} />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>

        <div className="auth-hero-foot">&copy; 2026 AuraVoice. All rights reserved.</div>
      </aside>

      <main className="auth-panel">
        <div className="auth-card">
          <div className="auth-card-head">
            <div className="brand-mark sm auth-mobile-brand">
              <AudioLines size={18} />
            </div>
            <div
              className={`health-pill ${backendHealthy ? "ok" : backendHealthy === false ? "down" : ""}`}
            >
              <span className="dot" />
              {backendHealthy === true
                ? "All systems operational"
                : backendHealthy === false
                  ? "Service unavailable"
                  : "Checking status"}
            </div>
          </div>

          <h1>{mode === "login" ? "Welcome back" : "Create your account"}</h1>
          <p className="auth-subtitle">
            {mode === "login"
              ? "Sign in to open your support console."
              : "Get started in less than a minute."}
          </p>

          <form className="auth-form" onSubmit={handleSubmit}>
            {mode === "register" && (
              <label className="field">
                <span>Full name</span>
                <div className="input-wrap">
                  <UserIcon size={16} />
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    placeholder="Shivam Arora"
                    autoComplete="name"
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
              <span>Email address</span>
              <div className="input-wrap">
                <Mail size={16} />
                <input
                  type="email"
                  required
                  placeholder="you@example.com"
                  autoComplete="email"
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
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  maxLength={128}
                  placeholder="At least 8 characters"
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="pw-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  title={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>

            {error && (
              <div className="error-banner" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="primary-btn full lg" disabled={loading}>
              {loading ? (
                <>
                  <Loader2 size={16} className="spin" /> Please wait
                </>
              ) : (
                <>
                  {mode === "login" ? "Sign in" : "Create account"}
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </form>

          <p className="auth-switch">
            {mode === "login" ? "New to AuraVoice?" : "Already have an account?"}{" "}
            <button
              type="button"
              className="link-btn"
              onClick={() => switchMode(mode === "login" ? "register" : "login")}
            >
              {mode === "login" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </div>
      </main>
    </div>
  );
}
