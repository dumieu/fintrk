import "server-only";
import { createHash } from "crypto";
import Papa from "papaparse";
import { and, eq } from "drizzle-orm";

import { db, rawSql, resilientQuery, resilientRawSql } from "@/lib/db";
import { fileUploadLog, statements } from "@/lib/db/schema";
import { ef, packBlob, unpackBlob } from "@/lib/crypto/encryption";
import { ensureStatementFileBlobColumns } from "@/lib/ensure-statement-file-blob";
import { lookupUpload } from "@/lib/ingest-dedupe";
import { logServerError } from "@/lib/safe-error";
import { ensureIngestSchema } from "./ensure-schema";

/** Bank PDFs and spreadsheet exports routinely exceed 1MB; this is the abuse ceiling. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Cells in one spreadsheet upload. */
const MAX_GRID_CELLS = 600_000;

const ALLOWED_UPLOAD_MIME = new Set([
  "application/pdf",
  "text/csv",
  "text/plain",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

/** Persist only preview-safe MIME labels; never trust client HTML/SVG types. */
export function sanitizeUploadMime(raw: string | undefined | null): string {
  const base = (raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (ALLOWED_UPLOAD_MIME.has(base)) return base === "image/jpg" ? "image/jpeg" : base;
  return "application/octet-stream";
}

export const sha256Hex = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

export type IntakeFile =
  | { kind: "binary"; fileName: string; mimeType: string; bytes: Buffer }
  | { kind: "grid"; fileName: string; rows: string[][]; clientHash: string | null; clientSize: number | null };

export type IntakeOutcome = {
  fileName: string;
  outcome: "queued" | "duplicate" | "in_progress" | "too_large" | "empty";
  statementId: number | null;
  /** A newer version of a file imported before. */
  updated: boolean;
  /** The same content failed before and is being tried again. */
  retried: boolean;
};

/** RFC 4180 CSV, so a spreadsheet upload keeps a real, downloadable source file. */
function gridToCsv(rows: string[][]): string {
  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((row) => row.map((c) => esc(c ?? "")).join(",")).join("\r\n");
}

async function persistBlob(statementId: number, raw: Buffer): Promise<void> {
  const packed = packBlob(raw);
  const b64 = packed.toString("base64");
  await resilientRawSql(() => rawSql`
    UPDATE statements
    SET file_blob = decode(${b64}, 'base64'), stored_size = ${packed.length}
    WHERE id = ${statementId}
  `);
}

function cleanGrid(input: unknown): string[][] | null {
  if (!Array.isArray(input)) return null;
  let cells = 0;
  const rows: string[][] = [];
  for (const row of input) {
    if (!Array.isArray(row)) continue;
    cells += row.length;
    if (cells > MAX_GRID_CELLS) return null;
    rows.push(row.map((c) => (c == null ? "" : String(c).slice(0, 2000))));
  }
  return rows;
}

/**
 * Accept one file into the queue. Identical content is never queued twice;
 * content that failed before reuses its statement and is tried again.
 */
export async function queueUpload(userId: string, file: IntakeFile): Promise<IntakeOutcome> {
  await Promise.all([ensureStatementFileBlobColumns(), ensureIngestSchema()]);
  const base = { fileName: file.fileName, statementId: null, updated: false, retried: false };

  let payload: string;
  let hash: string;
  let size: number;
  let mimeType: string;
  let blob: Buffer;

  if (file.kind === "binary") {
    if (file.bytes.length === 0) return { ...base, outcome: "empty" };
    if (file.bytes.length > MAX_UPLOAD_BYTES) return { ...base, outcome: "too_large" };
    mimeType = sanitizeUploadMime(file.mimeType);
    hash = sha256Hex(file.bytes);
    size = file.bytes.length;
    payload = JSON.stringify({ type: "binary", mimeType, base64: file.bytes.toString("base64") });
    blob = file.bytes;
  } else {
    const rows = cleanGrid(file.rows);
    if (rows === null) return { ...base, outcome: "too_large" };
    if (rows.filter((r) => r.some((c) => c.trim())).length < 2) return { ...base, outcome: "empty" };
    payload = JSON.stringify({ type: "grid", rows });
    if (Buffer.byteLength(payload, "utf8") > MAX_UPLOAD_BYTES * 2) return { ...base, outcome: "too_large" };
    // The browser hashes the original file bytes, so the pre-upload check and
    // this one agree. Without it, hash what was actually received.
    hash = file.clientHash && /^[a-f0-9]{64}$/.test(file.clientHash) ? file.clientHash : sha256Hex(payload);
    size = file.clientSize && file.clientSize > 0 ? Math.floor(file.clientSize) : Buffer.byteLength(payload, "utf8");
    mimeType = "text/csv";
    blob = Buffer.from(gridToCsv(rows), "utf8");
  }

  const seen = await lookupUpload(userId, file.fileName, hash);
  if (seen.state === "duplicate" || seen.state === "in_progress") {
    return { ...base, outcome: seen.state, statementId: seen.statementId };
  }

  if (seen.state === "retry" && seen.statementId != null) {
    const retryId = seen.statementId;
    await resilientRawSql(() => rawSql`
      UPDATE statements
      SET status = 'uploaded', stage = 'queued', attempts = 0, ai_error = NULL,
          file_data = ${ef(payload)}, summary = NULL
      WHERE id = ${retryId} AND user_id = ${userId} AND status IN ('failed', 'completed')
    `);
    await persistBlob(retryId, blob).catch((err) => logServerError("api/ingest/blob", err));
    return { ...base, outcome: "queued", statementId: retryId, retried: true };
  }

  const [stmt] = await resilientQuery(() =>
    db
      .insert(statements)
      .values({
        userId,
        fileName: file.fileName.slice(0, 512),
        fileSize: size,
        fileMimeType: mimeType,
        fileHash: hash,
        status: "uploaded",
        stage: "queued",
        supersedesId: seen.supersedesId,
        fileData: ef(payload),
      })
      .returning({ id: statements.id }),
  );
  await persistBlob(stmt!.id, blob).catch((err) => logServerError("api/ingest/blob", err));
  await resilientQuery(() =>
    db.insert(fileUploadLog).values({ userId, fileName: file.fileName, fileSize: size, fileHash: hash, outcome: "processed" }),
  ).catch(() => {});

  return { ...base, outcome: "queued", statementId: stmt!.id, updated: seen.state === "updated" };
}

/**
 * Read a stored statement again. Rows already in the ledger are left alone;
 * anything missing is added (for example after a skip rule was removed).
 */
export async function rescanStatement(userId: string, statementId: number): Promise<"queued" | "busy" | "no_file" | "not_found"> {
  await Promise.all([ensureStatementFileBlobColumns(), ensureIngestSchema()]);
  const [row] = (await resilientRawSql(() => rawSql`
    SELECT status, file_name, file_mime_type, encode(file_blob, 'base64') AS blob_b64
    FROM statements
    WHERE id = ${statementId} AND user_id = ${userId}
    LIMIT 1
  `)) as { status: string; file_name: string; file_mime_type: string; blob_b64: string | null }[];
  if (!row) return "not_found";
  if (row.status === "processing" || row.status === "uploaded") return "busy";
  if (!row.blob_b64) return "no_file";

  let bytes: Buffer;
  try {
    bytes = unpackBlob(Buffer.from(row.blob_b64, "base64"));
  } catch (err) {
    logServerError("ingest/rescan/unpack", err);
    return "no_file";
  }

  const mime = sanitizeUploadMime(row.file_mime_type);
  let payload: string;
  if (mime === "text/csv" || mime === "text/plain") {
    const parsed = Papa.parse<string[]>(bytes.toString("utf8").replace(/^\uFEFF/, ""), { skipEmptyLines: false });
    const rows = (parsed.data as unknown[]).filter(Array.isArray).map((r) => (r as unknown[]).map((c) => String(c ?? "")));
    payload = JSON.stringify({ type: "grid", rows });
  } else {
    payload = JSON.stringify({ type: "binary", mimeType: mime, base64: bytes.toString("base64") });
  }

  const updated = (await resilientRawSql(() => rawSql`
    UPDATE statements
    SET status = 'uploaded', stage = 'queued', attempts = 0, ai_error = NULL, file_data = ${ef(payload)}
    WHERE id = ${statementId} AND user_id = ${userId} AND status IN ('completed', 'failed')
    RETURNING id
  `)) as { id: number }[];
  return updated.length > 0 ? "queued" : "busy";
}

/** Put a failed statement whose payload is still stored back in the queue. */
export async function retryFailedStatement(userId: string, statementId: number): Promise<boolean> {
  await ensureIngestSchema();
  const updated = await resilientQuery(() =>
    db
      .update(statements)
      .set({ status: "uploaded", stage: "queued", attempts: 0, aiError: null })
      .where(and(eq(statements.id, statementId), eq(statements.userId, userId), eq(statements.status, "failed")))
      .returning({ id: statements.id, hasData: statements.fileData }),
  );
  return updated.length > 0 && updated[0]!.hasData != null;
}
