import "server-only";

/**
 * One non-streaming gpt-6-luna call for statement extraction, categorizing,
 * and insights. The in-app chat keeps its own streaming client.
 *
 * Luna rejects a JSON response format unless some message contains the word
 * "json". Callers already ask for JSON. Reasoning stays off: those tokens
 * bill at the output rate and used to eat the statement cap.
 */

export const LUNA_MODEL = "gpt-6-luna";

const URL = "https://api.openai.com/v1/chat/completions";

export class LunaError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "LunaError";
  }
}

export type LunaUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
};

export type LunaFile = {
  filename: string;
  mimeType: string;
  base64: string;
};

export type LunaResult = {
  text: string;
  usage: LunaUsage;
  finishReason: string | null;
};

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "file"; file: { filename: string; file_data: string } };

function apiKey(): string {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new LunaError(503, "OPENAI_API_KEY is not configured.");
  return key;
}

function fileParts(file: LunaFile, text: string): ContentPart[] | string {
  const mime = (file.mimeType || "").split(";")[0].trim().toLowerCase();
  const name = file.filename || "statement";
  const lower = name.toLowerCase();
  if (mime === "application/pdf" || lower.endsWith(".pdf")) {
    return [
      {
        type: "file",
        file: {
          filename: lower.endsWith(".pdf") ? name : `${name}.pdf`,
          file_data: `data:application/pdf;base64,${file.base64}`,
        },
      },
      { type: "text", text },
    ];
  }
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/webp" || mime === "image/gif") {
    return [
      { type: "image_url", image_url: { url: `data:${mime};base64,${file.base64}` } },
      { type: "text", text },
    ];
  }
  if (mime.startsWith("text/") || lower.endsWith(".csv") || lower.endsWith(".txt")) {
    const decoded = Buffer.from(file.base64, "base64").toString("utf8");
    return `${text}\n\n${decoded}`;
  }
  throw new LunaError(400, `This file type cannot be read: ${mime || "unknown"}`);
}

export async function completeLunaJson(input: {
  system?: string;
  user: string;
  file?: LunaFile;
  temperature?: number;
  maxOutputTokens: number;
}): Promise<LunaResult> {
  const user = /\bjson\b/i.test(`${input.system ?? ""}\n${input.user}`)
    ? input.user
    : `${input.user}\n\nReturn JSON only.`;
  const content = input.file ? fileParts(input.file, user) : user;
  const messages: Array<{ role: "system" | "user"; content: string | ContentPart[] }> = [];
  if (input.system) messages.push({ role: "system", content: input.system });
  messages.push({ role: "user", content });

  const res = await fetch(URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey()}`,
    },
    body: JSON.stringify({
      model: LUNA_MODEL,
      messages,
      response_format: { type: "json_object" },
      reasoning_effort: "none",
      max_completion_tokens: input.maxOutputTokens,
      store: false,
      ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new LunaError(res.status, `OpenAI request failed (${res.status}): ${detail.slice(0, 500)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{
      finish_reason?: string | null;
      message?: { content?: string | null; refusal?: string | null };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    };
  };
  const choice = data.choices?.[0];
  const text = choice?.message?.content ?? "";
  if (!text.trim()) {
    throw new LunaError(502, choice?.message?.refusal || "The model returned no text");
  }
  const usage = data.usage;
  const prompt = usage?.prompt_tokens ?? 0;
  const cachedInputTokens = usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const cacheWriteTokens = usage?.prompt_tokens_details?.cache_write_tokens ?? 0;
  return {
    text,
    finishReason: choice?.finish_reason ?? null,
    usage: {
      inputTokens: Math.max(0, prompt - cachedInputTokens - cacheWriteTokens),
      outputTokens: usage?.completion_tokens ?? 0,
      cachedInputTokens,
      cacheWriteTokens,
    },
  };
}
