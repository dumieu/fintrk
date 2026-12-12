import { NextResponse } from "next/server";
import { z } from "zod";

import { requireAppAuth } from "@/lib/auth-resilient";
import { FIN_AI_DAILY_BUDGET_MICRO_USD, toPublicUsage } from "@/lib/fin-ai/constants";
import { chatRateLimit } from "@/lib/fin-ai/guardrails";
import { SPEECH_MAX_BYTES, SPEECH_UI } from "@/lib/fin-ai/speech-cost";
import { SpeechError, transcribeClip } from "@/lib/fin-ai/speech.server";
import { getDayUsage, recordSpeechSpend } from "@/lib/fin-ai/usage";
import { logServerError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const NO_STORE = { "Cache-Control": "no-store" } as const;

const ALLOWED_MIME = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/ogg",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
]);

const secondsSchema = z.number().finite().min(0.3).max(15.5);

function json(body: unknown, status: number, extra?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...extra } });
}

/**
 * Microphone clip to text for the Fin composer.
 * Fin is not called. The user sends the text through the existing chat.
 * Spend lands on the same daily allowance. The reply carries a percentage only.
 */
export async function POST(request: Request) {
  const gate = await requireAppAuth();
  if (!gate.ok) return gate.response;
  const userId = gate.userId;

  const claimed = Number(request.headers.get("content-length") || 0);
  if (claimed > SPEECH_MAX_BYTES + 24_000) {
    return json({ error: "too_long", message: SPEECH_UI.tooLong }, 413);
  }

  let file: File;
  let seconds: number;
  try {
    const form = await request.formData();
    const raw = form.get("file");
    const parsed = secondsSchema.safeParse(Number(form.get("seconds")));
    if (!(raw instanceof File) || !parsed.success) {
      return json({ error: "bad_request", message: SPEECH_UI.failed }, 400);
    }
    file = raw;
    seconds = parsed.data;
  } catch {
    return json({ error: "bad_request", message: SPEECH_UI.failed }, 400);
  }

  const mime = (file.type || "audio/webm").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_MIME.has(mime) || file.size < 1 || file.size > SPEECH_MAX_BYTES) {
    return json(
      {
        error: file.size > SPEECH_MAX_BYTES ? "too_long" : "bad_request",
        message: file.size > SPEECH_MAX_BYTES ? SPEECH_UI.tooLong : SPEECH_UI.failed,
      },
      file.size > SPEECH_MAX_BYTES ? 413 : 400,
    );
  }

  const rate = chatRateLimit(userId);
  if (!rate.allowed) {
    return json(
      { error: "rate_limited", message: SPEECH_UI.fast },
      429,
      { "Retry-After": String(rate.retryAfter ?? 30) },
    );
  }

  let usageBefore;
  try {
    usageBefore = await getDayUsage(userId);
  } catch (error) {
    logServerError("api/ai/chat/dictate (usage check)", error);
    return json({ error: "server_error", message: SPEECH_UI.failed }, 500);
  }
  if (usageBefore.costMicroUsd >= FIN_AI_DAILY_BUDGET_MICRO_USD) {
    return json(
      {
        error: "budget_exhausted",
        message: SPEECH_UI.allowance,
        usage: toPublicUsage(usageBefore),
      },
      402,
    );
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const heard = await transcribeClip({ bytes, mime, seconds });
    let usage = usageBefore;
    try {
      usage = await recordSpeechSpend(userId, heard);
    } catch (error) {
      logServerError("api/ai/chat/dictate (usage write)", error);
    }
    return json({ text: heard.text, usage: toPublicUsage(usage) }, 200);
  } catch (error) {
    if (error instanceof SpeechError && error.code === "unconfigured") {
      return json({ error: "unavailable", message: SPEECH_UI.unavailable }, 503);
    }
    logServerError("api/ai/chat/dictate", error);
    return json({ error: "server_error", message: SPEECH_UI.failed }, 500);
  }
}
