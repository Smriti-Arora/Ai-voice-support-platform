import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";

export type VoiceLang = "auto" | "en-IN" | "hi-IN" | "en-US";

interface RecordedAudio {
  blob: Blob;
  filename: string;
}

interface UseVoiceEngineOptions {
  autoSpeak: boolean;
  handsFree: boolean;
  voiceLang: VoiceLang;
  speechRate: number;
  onAudioCaptured: (audio: RecordedAudio) => Promise<void>;
  onError: (message: string) => void;
}

function pickRecorderMimeType(): { mimeType?: string; filename: string } {
  if (typeof MediaRecorder === "undefined") {
    return { filename: "recording.webm" };
  }

  const candidates: Array<{ mime: string; ext: string }> = [
    { mime: "audio/webm;codecs=opus", ext: "webm" },
    { mime: "audio/webm", ext: "webm" },
    { mime: "audio/ogg;codecs=opus", ext: "ogg" },
    { mime: "audio/mp4", ext: "mp4" },
  ];

  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate.mime)) {
      return { mimeType: candidate.mime, filename: `recording.${candidate.ext}` };
    }
  }

  return { filename: "recording.webm" };
}

function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[-•]\s+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

export function useVoiceEngine({
  autoSpeak,
  handsFree,
  voiceLang,
  speechRate,
  onAudioCaptured,
  onError,
}: UseVoiceEngineOptions) {
  const [isRecording, setIsRecording] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const stopRequestedRef = useRef(false);

  const handsFreeRef = useRef(handsFree);
  handsFreeRef.current = handsFree;

  const autoSpeakRef = useRef(autoSpeak);
  autoSpeakRef.current = autoSpeak;

  const onAudioCapturedRef = useRef(onAudioCaptured);
  onAudioCapturedRef.current = onAudioCaptured;

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }

    const loadVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      if (voices.length > 0) {
        setAvailableVoices(voices);
      }
    };

    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
      window.speechSynthesis.cancel();
    };
  }, []);

  const cleanupRecordingResources = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => undefined);
      audioContextRef.current = null;
    }
    setAudioLevel(0);
    setRecordingSeconds(0);
  }, []);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  const stopRecording = useCallback(() => {
    stopRequestedRef.current = true;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
  }, []);

  const startRecording = useCallback(async () => {
    if (isRecording) return;

    stopSpeaking();

    if (!navigator.mediaDevices?.getUserMedia) {
      onErrorRef.current("Microphone recording is not supported in this browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const { mimeType, filename } = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      stopRequestedRef.current = false;

      // Setup Web Audio analyser for live waveform + hands-free silence detection
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      audioContextRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let hasHeardSpeech = false;
      let silenceStart: number | null = null;
      const startedAt = performance.now();

      const updateMeter = () => {
        if (!streamRef.current) return;
        analyser.getByteTimeDomainData(dataArray);

        let sumSquares = 0;
        for (let i = 0; i < dataArray.length; i += 1) {
          const centered = (dataArray[i] - 128) / 128;
          sumSquares += centered * centered;
        }
        const rms = Math.sqrt(sumSquares / dataArray.length);
        const normalized = Math.min(1, rms * 4.2);
        setAudioLevel(normalized);

        if (handsFreeRef.current && !stopRequestedRef.current) {
          const now = performance.now();
          if (normalized > 0.09) {
            hasHeardSpeech = true;
            silenceStart = null;
          } else if (hasHeardSpeech) {
            if (silenceStart === null) {
              silenceStart = now;
            } else if (now - silenceStart > 1800) {
              stopRequestedRef.current = true;
              if (recorder.state !== "inactive") {
                recorder.stop();
              }
              return;
            }
          } else if (now - startedAt > 15000) {
            // Stop idle mic after 15s of no speech in hands-free mode
            stopRequestedRef.current = true;
            if (recorder.state !== "inactive") {
              recorder.stop();
            }
            return;
          }
        }

        rafRef.current = requestAnimationFrame(updateMeter);
      };

      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      });

      recorder.addEventListener("stop", async () => {
        setIsRecording(false);
        const capturedChunks = chunksRef.current;
        const resolvedMime = recorder.mimeType || mimeType || "audio/webm";
        cleanupRecordingResources();

        const blob = new Blob(capturedChunks, { type: resolvedMime });
        if (blob.size === 0) {
          onErrorRef.current("No audio was captured. Please try speaking again.");
          return;
        }

        await onAudioCapturedRef.current({ blob, filename });
      });

      recorder.addEventListener("error", () => {
        setIsRecording(false);
        cleanupRecordingResources();
        onErrorRef.current("Microphone recording failed.");
      });

      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
      rafRef.current = requestAnimationFrame(updateMeter);
    } catch (err) {
      cleanupRecordingResources();
      const message =
        err instanceof Error ? err.message : "Could not access microphone.";
      onErrorRef.current(`Microphone error: ${message}`);
    }
  }, [cleanupRecordingResources, isRecording, stopSpeaking]);

  const speak = useCallback(
    (rawText: string, options?: { force?: boolean; onDone?: () => void }) => {
      const shouldSpeak = options?.force || autoSpeakRef.current;
      if (!shouldSpeak) {
        options?.onDone?.();
        return;
      }

      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        options?.onDone?.();
        return;
      }

      const cleanText = stripMarkdownForSpeech(rawText);
      if (!cleanText) {
        options?.onDone?.();
        return;
      }

      window.speechSynthesis.cancel();

      const utterance = new SpeechSynthesisUtterance(cleanText);
      utterance.rate = speechRate;

      const hasDevanagari = /[\u0900-\u097F]/.test(cleanText);
      const targetLang =
        voiceLang === "auto"
          ? hasDevanagari
            ? "hi-IN"
            : "en-IN"
          : voiceLang;

      utterance.lang = targetLang;

      const voices =
        availableVoices.length > 0
          ? availableVoices
          : window.speechSynthesis.getVoices();

      const exactVoice = voices.find((v) =>
        v.lang.toLowerCase().startsWith(targetLang.toLowerCase()),
      );
      const fallbackVoice = voices.find((v) =>
        v.lang.toLowerCase().startsWith(targetLang.split("-")[0].toLowerCase()),
      );

      if (exactVoice) {
        utterance.voice = exactVoice;
      } else if (fallbackVoice) {
        utterance.voice = fallbackVoice;
      }

      utterance.onstart = () => setIsSpeaking(true);
      utterance.onend = () => {
        setIsSpeaking(false);
        options?.onDone?.();
      };
      utterance.onerror = () => {
        setIsSpeaking(false);
      };

      window.speechSynthesis.speak(utterance);
    },
    [availableVoices, speechRate, voiceLang],
  );

  useEffect(() => {
    return () => {
      cleanupRecordingResources();
      stopSpeaking();
    };
  }, [cleanupRecordingResources, stopSpeaking]);

  return {
    isRecording,
    isSpeaking,
    audioLevel,
    recordingSeconds,
    startRecording,
    stopRecording,
    speak,
    stopSpeaking,
  };
}

export function useStreamingVoice(options: {
  continuous?: boolean;
  onInterimTranscript: (text: string) => void;
  onFinalTranscript: (text: string) => void;
  onError: (message: string) => void;
}) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [isAuraSpeaking, setIsAuraSpeaking] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const finalBufferRef = useRef<string[]>([]);
  const ttsQueueRef = useRef<string[]>([]);
  const isPlayingQueueRef = useRef(false);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const continuousRef = useRef(options.continuous ?? true);
  continuousRef.current = options.continuous ?? true;
  const startStreamingRef = useRef<() => Promise<void>>(async () => {});

  const stopAuraPlayback = useCallback(() => {
    ttsQueueRef.current = [];
    isPlayingQueueRef.current = false;
    if (currentAudioRef.current) {
      currentAudioRef.current.pause();
      currentAudioRef.current = null;
    }
    setIsAuraSpeaking(false);
  }, []);

  const playNextInQueue = useCallback(async () => {
    if (isPlayingQueueRef.current) return;
    const nextText = ttsQueueRef.current.shift();
    if (!nextText) {
      setIsAuraSpeaking(false);
      if (continuousRef.current) {
        window.setTimeout(() => {
          void startStreamingRef.current();
        }, 200);
      }
      return;
    }

    isPlayingQueueRef.current = true;
    setIsAuraSpeaking(true);

    try {
      const blob = await api.synthesizeSpeech(stripMarkdownForSpeech(nextText));
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      currentAudioRef.current = audio;

      await new Promise<void>((resolve) => {
        audio.onended = () => {
          URL.revokeObjectURL(url);
          resolve();
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          resolve();
        };
        audio.play().catch(() => resolve());
      });
    } catch {
      // Fallback to browser TTS if Aura fails
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        await new Promise<void>((resolve) => {
          const utterance = new SpeechSynthesisUtterance(stripMarkdownForSpeech(nextText));
          utterance.onend = () => resolve();
          utterance.onerror = () => resolve();
          window.speechSynthesis.speak(utterance);
        });
      }
    } finally {
      currentAudioRef.current = null;
      isPlayingQueueRef.current = false;
      void playNextInQueue();
    }
  }, []);

  const enqueueAuraSpeech = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      ttsQueueRef.current.push(clean);
      void playNextInQueue();
    },
    [playNextInQueue],
  );

  const stopStreaming = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
    recorderRef.current = null;
    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send("CloseStream");
      }
      wsRef.current.close();
      wsRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsStreaming(false);
  }, []);

  const startStreaming = useCallback(async () => {
    if (isStreaming) return;
    stopAuraPlayback();
    finalBufferRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const ws = new WebSocket(api.getVoiceStreamUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        setIsStreaming(true);
        const { mimeType } = pickRecorderMimeType();
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        recorderRef.current = recorder;

        recorder.ondataavailable = (event) => {
          if (event.data.size > 0 && ws.readyState === WebSocket.OPEN) {
            ws.send(event.data);
          }
        };
        recorder.start(250);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "transcript") {
            const text = (msg.transcript || "").trim();
            if (msg.is_final && text) {
              finalBufferRef.current.push(text);
            }
            const combined = [...finalBufferRef.current, msg.is_final ? "" : text]
              .filter(Boolean)
              .join(" ")
              .trim();
            if (combined) {
              options.onInterimTranscript(combined);
            }
            if (msg.speech_final && combined) {
              finalBufferRef.current = [];
              stopStreaming();
              options.onFinalTranscript(combined);
            }
          } else if (msg.type === "utterance_end") {
            const combined = finalBufferRef.current.join(" ").trim();
            if (combined) {
              finalBufferRef.current = [];
              stopStreaming();
              options.onFinalTranscript(combined);
            }
          } else if (msg.type === "error") {
            options.onError(msg.detail || "Streaming STT error.");
            stopStreaming();
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        options.onError("Voice WebSocket connection failed.");
        stopStreaming();
      };

      ws.onclose = () => {
        setIsStreaming(false);
      };
    } catch (err) {
      options.onError(
        err instanceof Error ? err.message : "Microphone permission denied.",
      );
      stopStreaming();
    }
  }, [isStreaming, options, stopAuraPlayback, stopStreaming]);

  useEffect(() => {
    return () => {
      stopStreaming();
      stopAuraPlayback();
    };
  }, [stopAuraPlayback, stopStreaming]);

  startStreamingRef.current = startStreaming;

  return {
    isStreaming,
    isAuraSpeaking,
    startStreaming,
    stopStreaming,
    enqueueAuraSpeech,
    stopAuraPlayback,
  };
}

export function canUseBrowserDictation(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition,
  );
}

export function dictateOnce(
  onResult: (transcript: string) => void,
  onError?: (err: string) => void,
  lang = "en-IN",
): (() => void) | null {
  if (typeof window === "undefined") return null;

  const RecognitionCtor =
    (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionInstance })
      .SpeechRecognition ||
    (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionInstance })
      .webkitSpeechRecognition;

  if (!RecognitionCtor) {
    onError?.("Browser speech dictation is unavailable.");
    return null;
  }

  const recognition = new RecognitionCtor();
  recognition.lang = lang;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event: SpeechRecognitionResultEvent) => {
    const text = event.results?.[0]?.[0]?.transcript?.trim();
    if (text) onResult(text);
  };

  recognition.onerror = (event: { error?: string }) => {
    onError?.(event.error ? `Dictation error: ${event.error}` : "Dictation failed.");
  };

  recognition.start();
  return () => recognition.stop();
}

interface SpeechRecognitionResultEvent {
  results: {
    [index: number]: {
      [index: number]: {
        transcript: string;
      };
    };
  };
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
}
