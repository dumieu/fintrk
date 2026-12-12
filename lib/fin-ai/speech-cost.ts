/**
 * Spoken input for Fin chat. File transcription, not a voice conversation.
 *
 * gpt-4o-mini-transcribe is the cheap speech-to-text model: about $0.003 per
 * minute, or $1.25 / $5.00 per 1M input / output tokens when the API returns
 * a token usage object. A 15 second clip is a small slice of the daily
 * allowance. Do not price this with turnCostMicroUsd (those are chat rates
 * and would underbill). Do not send the ledger here, and do not ask this
 * model to speak or to advise.
 *
 * The published per-minute figure is an estimate. When usage tokens are
 * present they are the bill. Otherwise the seconds are prorated. A clip is
 * never rounded up to a full minute.
 */

export const SPEECH_MODEL = "gpt-4o-mini-transcribe";
export const SPEECH_MAX_SECONDS = 15;
export const SPEECH_MAX_MS = 15_000;
export const SPEECH_MIN_MS = 350;
/** Quiet stretch that ends a real utterance. Measured on the device, no API. */
export const SPEECH_PAUSE_MS = 2_000;
/** Speech must last this long before a pause can end the clip. */
export const SPEECH_VOICE_MS = 250;
const SPEECH_LEVEL_WARMUP_MS = 200;
/** 15s at the client bitrate, plus a little slack. Longer files are refused. */
export const SPEECH_MAX_BYTES = 96_000;

const INPUT_PER_M = 1.25;
const OUTPUT_PER_M = 5;
const PER_MINUTE_USD = 0.003;

export const SPEECH_UI = {
  speak: "Speak. A 2 second pause sends it",
  finish: "Tap to send now. Esc cancels",
  hearing: "Hearing",
  listening: "Listening",
  missed: "Didn't catch that. Try again.",
  mic: "Allow the microphone, then try again.",
  unsupported: "This browser can't record audio.",
  tooLong: "Keep it under 15 seconds.",
  failed: "Couldn't hear that. Try again.",
  allowance: "Today's allowance is used up.",
  fast: "One moment, then try again.",
  unavailable: "Speech isn't available right now.",
} as const;

export interface SpeechBill {
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

export function speechCostFromTokens(inputTokens: number, outputTokens: number): number {
  const input = Math.max(0, inputTokens);
  const output = Math.max(0, outputTokens);
  return Math.ceil(input * INPUT_PER_M + output * OUTPUT_PER_M);
}

export function speechCostFromSeconds(seconds: number): number {
  const clamped = Math.min(SPEECH_MAX_SECONDS, Math.max(0, seconds));
  return Math.ceil((clamped / 60) * PER_MINUTE_USD * 1_000_000);
}

/** Prefer provider token usage. Fall back to a prorated slice of $0.003/min. */
export function billSpeech(usage: unknown, seconds: number): SpeechBill {
  const row =
    usage && typeof usage === "object" ? (usage as Record<string, unknown>) : {};
  const inputTokens = Math.round(num(row.input_tokens));
  const outputTokens = Math.round(num(row.output_tokens));
  if (inputTokens > 0 || outputTokens > 0) {
    return {
      inputTokens,
      outputTokens,
      costMicroUsd: speechCostFromTokens(inputTokens, outputTokens),
    };
  }
  const reported = num(row.seconds) || num(row.duration);
  const billed = reported > 0 ? reported : seconds;
  return {
    inputTokens: 0,
    outputTokens: 0,
    costMicroUsd: speechCostFromSeconds(billed),
  };
}

export interface SpeechPauseTracker {
  noise: number;
  voiceMs: number;
  quietMs: number;
  lastAt: number;
}

export function createSpeechPauseTracker(): SpeechPauseTracker {
  return { noise: 0.012, voiceMs: 0, quietMs: 0, lastAt: 0 };
}

export function rmsFromTimeDomain(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = (samples[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

/**
 * Device-side pause watch. No network. True once real speech has been quiet
 * for SPEECH_PAUSE_MS. Silence before any speech does not end the clip.
 */
export function trackSpeechPause(
  tracker: SpeechPauseTracker,
  rms: number,
  now: number,
  startedAt: number,
): boolean {
  const prev = tracker.lastAt || now;
  const dt = Math.min(100, Math.max(0, now - prev));
  tracker.lastAt = now;
  if (now - startedAt < SPEECH_LEVEL_WARMUP_MS) {
    if (rms < tracker.noise * 1.5) tracker.noise = tracker.noise * 0.9 + rms * 0.1;
    return false;
  }
  const gate = Math.max(0.018, tracker.noise * 2.5);
  const voiced = rms >= gate;
  if (!voiced) tracker.noise = tracker.noise * 0.95 + rms * 0.05;
  if (voiced) {
    tracker.voiceMs += dt;
    tracker.quietMs = 0;
    return false;
  }
  if (tracker.voiceMs < SPEECH_VOICE_MS) return false;
  tracker.quietMs += dt;
  return tracker.quietMs >= SPEECH_PAUSE_MS;
}

/** Append a transcript to whatever is already in the composer. */
export function appendSpoken(current: string, spoken: string, maxChars: number): string {
  const bit = spoken
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!bit) return current;
  const base = current.trimEnd();
  const next = base ? `${base} ${bit}` : bit;
  const cap = Math.max(0, maxChars);
  return next.length > cap ? next.slice(0, cap) : next;
}
