/**
 * Getting a file from the browser into the import queue: fingerprint it, turn
 * spreadsheets into plain rows, and send it whole or in pieces.
 */
import Papa from "papaparse";
import * as XLSX from "xlsx";

/** Request bodies above this go up in pieces. */
const DIRECT_BODY_LIMIT = 3_400_000;
const CHUNK_BYTES = 2_400_000;

export type UploadOutcome = {
  outcome: "queued" | "duplicate" | "in_progress" | "too_large" | "empty";
  statementId: number | null;
  updated: boolean;
};

export async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pdfIsLocked(file: File): Promise<boolean> {
  const text = new TextDecoder("latin1").decode(new Uint8Array(await file.arrayBuffer()));
  return text.includes("/Encrypt");
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Run `task` over `list`, a few at a time. */
export async function pool<T>(list: T[], atOnce: number, task: (entry: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runner = async () => {
    while (next < list.length) {
      const entry = list[next++]!;
      await task(entry);
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, runner));
}

/** POST that survives a dropped connection or a server hiccup. A refusal (4xx) is final. */
export async function post(url: string, init: { json?: unknown; form?: FormData }): Promise<Record<string, unknown>> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
    try {
      const res = await fetch(
        url,
        init.form
          ? { method: "POST", body: init.form }
          : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.json) },
      );
      if (res.status >= 500) {
        lastError = new Error("Server error");
        continue;
      }
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw Object.assign(new Error(typeof body.error === "string" ? body.error : "Upload refused."), { final: true });
      return body;
    } catch (err) {
      if ((err as { final?: boolean }).final) throw err;
      lastError = err;
    }
  }
  throw lastError instanceof Error && lastError.message === "Server error"
    ? new Error("The server could not take this file. Drop it again.")
    : new Error("Connection lost. Drop the file again.");
}

/** A spreadsheet or CSV as rows of text, exactly as laid out in the file. */
export async function readGrid(file: File, ext: string): Promise<string[][]> {
  if (ext === "csv") {
    const text = (await file.text()).replace(/^\uFEFF/, "");
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
    return (parsed.data as unknown[])
      .filter(Array.isArray)
      .map((row) => (row as unknown[]).map((cell) => String(cell ?? "")));
  }

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  } catch {
    throw new Error("Could not open this file. If it has a password, remove it and drop it again.");
  }
  // Exports often carry a cover sheet; the transactions are on the fullest one.
  let best: string[][] = [];
  let bestFilled = 0;
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const rows = XLSX.utils
      .sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, dateNF: "yyyy-mm-dd", defval: "" })
      .map((row) => (Array.isArray(row) ? row : []).map((cell) => String(cell ?? "")));
    const filled = rows.filter((row) => row.some((cell) => cell.trim())).length;
    if (filled > bestFilled) {
      best = rows;
      bestFilled = filled;
    }
  }
  if (bestFilled < 2) throw new Error("No rows found in this file.");
  return best;
}

async function sendInPieces(bytes: Uint8Array): Promise<string> {
  const uploadId = crypto.randomUUID().replace(/-/g, "");
  for (let offset = 0, idx = 0; offset < bytes.length; offset += CHUNK_BYTES, idx++) {
    await post("/api/ingest/chunk", { json: { uploadId, idx, data: toBase64(bytes.subarray(offset, offset + CHUNK_BYTES)) } });
  }
  return uploadId;
}

/** Send one file to the import queue. "demo" when the demo swallowed the request. */
export async function upload(file: File, ext: string, hash: string): Promise<UploadOutcome | "demo" | null> {
  let body: Record<string, unknown>;

  if (ext === "pdf") {
    if (file.size <= DIRECT_BODY_LIMIT) {
      const form = new FormData();
      form.append("file", file);
      body = await post("/api/ingest", { form });
    } else {
      const uploadId = await sendInPieces(new Uint8Array(await file.arrayBuffer()));
      body = await post("/api/ingest", {
        json: { kind: "chunks", as: "binary", uploadId, fileName: file.name, mimeType: "application/pdf" },
      });
    }
  } else {
    const rows = await readGrid(file, ext);
    const identity = { fileName: file.name, fileHash: hash, fileSize: file.size };
    const whole = { kind: "grid", rows, ...identity };
    if (new Blob([JSON.stringify(whole)]).size <= DIRECT_BODY_LIMIT) {
      body = await post("/api/ingest", { json: whole });
    } else {
      const uploadId = await sendInPieces(new TextEncoder().encode(JSON.stringify(rows)));
      body = await post("/api/ingest", { json: { kind: "chunks", as: "grid", uploadId, mimeType: "text/csv", ...identity } });
    }
  }

  if (body.demo) return "demo";
  const first = Array.isArray(body.results) ? (body.results[0] as UploadOutcome | undefined) : undefined;
  return first ?? null;
}
