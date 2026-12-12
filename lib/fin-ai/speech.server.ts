import "server-only";

import { SPEECH_MODEL, billSpeech, type SpeechBill } from "@/lib/fin-ai/speech-cost";

const TRANSCRIBE_URL = "https://api.openai.com/v1/audio/transcriptions";

export class SpeechError extends Error {
  constructor(
    readonly code: "unconfigured" | "upstream",
    readonly sent: boolean,
  ) {
    super(code);
  }
}

function cleanTranscript(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/[\u2014\u2013]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 800);
}

function filenameFor(mime: string): string {
  const base = mime.split(";")[0].toLowerCase();
  if (base.includes("mp4") || base.includes("m4a")) return "speech.m4a";
  if (base.includes("wav")) return "speech.wav";
  if (base.includes("mpeg") || base.includes("mp3")) return "speech.mp3";
  if (base.includes("ogg")) return "speech.ogg";
  return "speech.webm";
}

/**
 * Transcribe one short clip. The audio is not written to disk or to Neon.
 * Callers must not log the returned text. Fin is not called.
 */
export async function transcribeClip(input: {
  bytes: Uint8Array;
  mime: string;
  seconds: number;
}): Promise<{ text: string } & SpeechBill> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new SpeechError("unconfigured", false);

  const mime = input.mime.split(";")[0].trim().toLowerCase() || "audio/webm";
  const file = new File([new Uint8Array(input.bytes)], filenameFor(mime), { type: mime });
  const form = new FormData();
  form.append("file", file);
  form.append("model", SPEECH_MODEL);
  form.append("response_format", "json");
  form.append(
    "prompt",
    "Transcribe verbatim. Keep amounts and account names as spoken. Do not answer.",
  );

  let res: Response;
  try {
    res = await fetch(TRANSCRIBE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new SpeechError("upstream", true);
  }

  if (!res.ok) throw new SpeechError("upstream", true);

  const json = (await res.json().catch(() => null)) as { text?: unknown; usage?: unknown } | null;
  const text = typeof json?.text === "string" ? cleanTranscript(json.text) : "";
  return { text, ...billSpeech(json?.usage, input.seconds) };
}
