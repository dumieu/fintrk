"use client";

import { Mic } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  SPEECH_MAX_BYTES,
  SPEECH_MAX_MS,
  SPEECH_MIN_MS,
  SPEECH_UI,
  createSpeechPauseTracker,
  rmsFromTimeDomain,
  trackSpeechPause,
  type SpeechPauseTracker,
} from "@/lib/fin-ai/speech-cost";

type Phase = "idle" | "live" | "hearing";

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function fileName(mime: string): string {
  return mime.includes("mp4") ? "speech.mp4" : "speech.webm";
}

const MIC_STYLE_ID = "fin-mic-style";

function ensureMicStyle() {
  if (typeof document === "undefined" || document.getElementById(MIC_STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = MIC_STYLE_ID;
  el.textContent = `
    .fin-mic-ring {
      position: absolute;
      inset: 0;
      border-radius: 0.5rem;
      padding: 2px;
      background: conic-gradient(from -90deg, #0BC18D var(--fin-mic, 100%), rgba(11,193,141,.18) 0);
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      mask-composite: exclude;
      pointer-events: none;
    }
    @media (prefers-reduced-motion: no-preference) {
      .fin-mic-ring--spin { animation: fin-mic-spin .7s linear infinite; }
    }
    @keyframes fin-mic-spin { to { transform: rotate(360deg); } }
  `;
  document.head.appendChild(el);
}

/**
 * Microphone for the Fin composer. Tap to talk. A 2 second pause sends.
 */
export function FinAiDictate({
  disabled,
  onPhase,
  onSpoken,
  onNotice,
  onUsage,
}: {
  disabled: boolean;
  onPhase: (phase: Phase) => void;
  onSpoken: (text: string) => void;
  onNotice: (message: string | null) => void;
  onUsage: (pct: number) => void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [left, setLeft] = useState(15);
  const phaseRef = useRef<Phase>("idle");
  const alive = useRef(true);
  const discardRef = useRef(false);
  const startedRef = useRef(0);
  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef(0);
  const rafRef = useRef(0);
  const ringRef = useRef<HTMLSpanElement>(null);
  const onPhaseRef = useRef(onPhase);
  const onSpokenRef = useRef(onSpoken);
  const onNoticeRef = useRef(onNotice);
  const onUsageRef = useRef(onUsage);
  const arming = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const levelBuf = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const pauseRef = useRef<SpeechPauseTracker | null>(null);
  onPhaseRef.current = onPhase;
  onSpokenRef.current = onSpoken;
  onNoticeRef.current = onNotice;
  onUsageRef.current = onUsage;

  function setPhaseBoth(next: Phase) {
    phaseRef.current = next;
    setPhase(next);
    onPhaseRef.current(next);
  }

  function releaseLevel() {
    analyserRef.current = null;
    pauseRef.current = null;
    levelBuf.current = null;
    const audio = audioRef.current;
    audioRef.current = null;
    if (audio && audio.state !== "closed") void audio.close().catch(() => undefined);
  }

  function attachLevel(stream: MediaStream) {
    releaseLevel();
    try {
      const audio = new AudioContext();
      const source = audio.createMediaStreamSource(stream);
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      audioRef.current = audio;
      analyserRef.current = analyser;
      levelBuf.current = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      pauseRef.current = createSpeechPauseTracker();
      void audio.resume().catch(() => undefined);
    } catch {
      releaseLevel();
    }
  }

  function releaseStream() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recRef.current = null;
    releaseLevel();
  }

  function stopClock() {
    window.clearTimeout(timerRef.current);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
  }

  const finishRef = useRef<(discard: boolean) => void>(() => {});
  finishRef.current = (discard: boolean) => {
    if (phaseRef.current !== "live") return;
    pauseRef.current = null;
    discardRef.current = discard;
    stopClock();
    const rec = recRef.current;
    if (rec && rec.state === "recording") {
      try {
        rec.requestData();
      } catch {
        /* requestData is optional */
      }
      rec.stop();
      return;
    }
    releaseStream();
    if (alive.current) setPhaseBoth("idle");
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      discardRef.current = true;
      stopClock();
      const rec = recRef.current;
      if (rec && rec.state !== "inactive") rec.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      releaseLevel();
    };
  }, []);

  useEffect(() => {
    if (phase !== "live") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finishRef.current(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [phase]);

  function paint(now: number) {
    const remain = Math.max(0, SPEECH_MAX_MS - (now - startedRef.current));
    const pct = (remain / SPEECH_MAX_MS) * 100;
    ringRef.current?.style.setProperty("--fin-mic", `${pct}%`);
    const next = Math.max(0, Math.ceil(remain / 1000));
    setLeft((prev) => (prev === next ? prev : next));
    const analyser = analyserRef.current;
    const buf = levelBuf.current;
    const tracker = pauseRef.current;
    let ended = false;
    if (analyser && buf && tracker && phaseRef.current === "live") {
      analyser.getByteTimeDomainData(buf);
      if (trackSpeechPause(tracker, rmsFromTimeDomain(buf), now, startedRef.current)) {
        finishRef.current(false);
        ended = true;
      }
    }
    if (!ended && phaseRef.current === "live") rafRef.current = requestAnimationFrame(paint);
  }

  async function upload(blob: Blob, ms: number) {
    if (!alive.current) return;
    if (blob.size < 1 || blob.size > SPEECH_MAX_BYTES) {
      setPhaseBoth("idle");
      onNoticeRef.current(SPEECH_UI.tooLong);
      return;
    }
    ringRef.current?.style.setProperty("--fin-mic", "32%");
    setPhaseBoth("hearing");
    let spoken = "";
    try {
      const body = new FormData();
      body.append("file", blob, fileName(blob.type));
      body.append("seconds", Math.min(15, Math.max(0.3, ms / 1000)).toFixed(2));
      const res = await fetch("/api/ai/chat/dictate", {
        method: "POST",
        body,
        cache: "no-store",
      });
      const data = (await res.json().catch(() => null)) as {
        text?: unknown;
        message?: unknown;
        error?: unknown;
        usage?: { pct?: number };
      } | null;
      if (typeof data?.usage?.pct === "number") onUsageRef.current(data.usage.pct);
      const demo = Boolean(data && typeof data === "object" && "demo" in data && (data as { demo?: boolean }).demo);
      if (alive.current && !demo) {
        if (!res.ok) {
          const err = typeof data?.error === "string" ? data.error : "";
          const message = typeof data?.message === "string" ? data.message : "";
          const known =
            err === "budget_exhausted" ||
            err === "too_long" ||
            err === "bad_request" ||
            err === "rate_limited" ||
            err === "unavailable" ||
            err === "server_error";
          onNoticeRef.current(
            err === "budget_exhausted"
              ? SPEECH_UI.allowance
              : message
                ? message
                : err && !known
                  ? err
                  : SPEECH_UI.failed,
          );
        } else {
          const text = typeof data?.text === "string" ? data.text.trim() : "";
          if (text) spoken = text;
          else onNoticeRef.current(SPEECH_UI.missed);
        }
      }
    } catch {
      if (alive.current) onNoticeRef.current(SPEECH_UI.failed);
    } finally {
      if (alive.current && phaseRef.current === "hearing") setPhaseBoth("idle");
    }
    if (spoken && alive.current) onSpokenRef.current(spoken);
  }

  async function start() {
    if (phaseRef.current !== "idle" || disabled || arming.current) return;
    arming.current = true;
    try {
      if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        onNoticeRef.current(SPEECH_UI.unsupported);
        return;
      }
      onNoticeRef.current(null);
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch {
        onNoticeRef.current(SPEECH_UI.mic);
        return;
      }
      if (!alive.current || phaseRef.current !== "idle") {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const mime = pickMime();
      let rec: MediaRecorder;
      try {
        const opts: MediaRecorderOptions = { audioBitsPerSecond: 24_000 };
        if (mime) opts.mimeType = mime;
        rec = new MediaRecorder(stream, opts);
      } catch {
        try {
          rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        } catch {
          stream.getTracks().forEach((track) => track.stop());
          onNoticeRef.current(SPEECH_UI.unsupported);
          return;
        }
      }
      const chunks: Blob[] = [];
      rec.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      rec.onstop = () => {
        const ms = performance.now() - startedRef.current;
        const type = rec.mimeType || mime || "audio/webm";
        releaseStream();
        stopClock();
        if (!alive.current || discardRef.current || ms < SPEECH_MIN_MS) {
          if (alive.current) setPhaseBoth("idle");
          return;
        }
        const blob = new Blob(chunks, { type });
        void upload(blob, ms);
      };
      streamRef.current = stream;
      recRef.current = rec;
      attachLevel(stream);
      discardRef.current = false;
      startedRef.current = performance.now();
      setLeft(15);
      setPhaseBoth("live");
      rec.start();
      rafRef.current = requestAnimationFrame(paint);
      timerRef.current = window.setTimeout(() => finishRef.current(false), SPEECH_MAX_MS);
    } finally {
      arming.current = false;
    }
  }

  if (typeof document !== "undefined") ensureMicStyle();

  const live = phase === "live";
  const hearing = phase === "hearing";
  const label = live ? SPEECH_UI.finish : hearing ? SPEECH_UI.hearing : SPEECH_UI.speak;
  const quiet = (disabled && phase === "idle") || hearing;

  return (
    <button
      type="button"
      onClick={() => {
        if (phaseRef.current === "live") finishRef.current(false);
        else void start();
      }}
      disabled={quiet}
      aria-pressed={live}
      aria-label={label}
      title={label}
      className={`relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-emerald-500/50 bg-transparent text-emerald-600 touch-manipulation sm:h-8 sm:w-8 dark:text-emerald-400 ${quiet && !hearing ? "cursor-default opacity-40" : ""}`}
      style={live || hearing ? { borderColor: "transparent" } : undefined}
    >
      {live || hearing ? (
        <span
          ref={ringRef}
          className={hearing ? "fin-mic-ring fin-mic-ring--spin" : "fin-mic-ring"}
          aria-hidden
        />
      ) : null}
      <span className="relative flex h-full w-full items-center justify-center text-xs font-bold tabular-nums leading-none">
        {live ? left : hearing ? "…" : <Mic className="h-[18px] w-[18px]" strokeWidth={2} aria-hidden />}
      </span>
      <span className="sr-only" aria-live="polite">
        {live ? `${left} seconds left` : hearing ? SPEECH_UI.hearing : ""}
      </span>
    </button>
  );
}
