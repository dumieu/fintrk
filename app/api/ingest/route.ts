import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { rawSql, resilientRawSql } from "@/lib/db";
import { logServerError } from "@/lib/safe-error";
import { ensureIngestSchema } from "@/lib/ingest/ensure-schema";
import { MAX_UPLOAD_BYTES, queueUpload, type IntakeFile, type IntakeOutcome } from "@/lib/ingest/intake";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" } as const;
const SERVER_BATCH_LIMIT = 100;

/**
 * Accept statements into the import queue. Nothing is processed here.
 *
 * Bodies:
 *  - multipart/form-data with one or more `file` parts (PDF, image)
 *  - JSON { kind: "grid", fileName, rows, fileHash?, fileSize? } (CSV / spreadsheet parsed in the browser)
 *  - JSON { kind: "chunks", uploadId, fileName, mimeType, as: "binary" | "grid", fileHash?, fileSize? }
 *    for a file sent in pieces through /api/ingest/chunk
 *  - JSON { data, headers, fileName } or an array of them (older clients)
 */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json(
        { error: "AI service not configured. OPENAI_API_KEY is missing." },
        { status: 503, headers: NO_STORE },
      );
    }

    const files: IntakeFile[] = [];
    const contentType = request.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      for (const entry of formData.getAll("file")) {
        if (!(entry instanceof File) || files.length >= SERVER_BATCH_LIMIT) continue;
        files.push({
          kind: "binary",
          fileName: entry.name || "statement",
          mimeType: entry.type,
          bytes: Buffer.from(await entry.arrayBuffer()),
        });
      }
    } else {
      const body = await request.json();
      for (const item of (Array.isArray(body) ? body : [body]).slice(0, SERVER_BATCH_LIMIT)) {
        if (!item || typeof item !== "object") continue;
        const fileName = typeof item.fileName === "string" && item.fileName ? item.fileName : "upload.csv";
        const clientHash = typeof item.fileHash === "string" ? item.fileHash.toLowerCase() : null;
        const clientSize = typeof item.fileSize === "number" ? item.fileSize : null;

        if (item.kind === "chunks" && typeof item.uploadId === "string") {
          const assembled = await takeChunks(userId, item.uploadId);
          if (!assembled) continue;
          if (item.as === "grid") {
            let rows: unknown = null;
            try {
              rows = JSON.parse(assembled.toString("utf8"));
            } catch {
              continue;
            }
            files.push({ kind: "grid", fileName, rows: rows as string[][], clientHash, clientSize });
          } else {
            files.push({
              kind: "binary",
              fileName,
              mimeType: typeof item.mimeType === "string" ? item.mimeType : "",
              bytes: assembled,
            });
          }
        } else if (item.kind === "grid" && Array.isArray(item.rows)) {
          files.push({ kind: "grid", fileName, rows: item.rows, clientHash, clientSize });
        } else if (Array.isArray(item.data) && Array.isArray(item.headers)) {
          const headers = (item.headers as unknown[]).map(String);
          const rows = [
            headers,
            ...(item.data as Record<string, unknown>[]).map((row) =>
              headers.map((h) => (row?.[h] == null ? "" : String(row[h]))),
            ),
          ];
          files.push({ kind: "grid", fileName, rows, clientHash, clientSize });
        }
      }
    }

    if (files.length === 0) {
      return NextResponse.json({ error: "No valid files to process" }, { status: 400, headers: NO_STORE });
    }

    const results: IntakeOutcome[] = [];
    for (const file of files) {
      try {
        results.push(await queueUpload(userId, file));
      } catch (err) {
        logServerError("api/ingest/queue", err);
        results.push({ fileName: file.fileName, outcome: "empty", statementId: null, updated: false, retried: false });
      }
    }

    const queued = results.filter((r) => r.outcome === "queued");
    return NextResponse.json(
      {
        success: true,
        results,
        // Fields older clients read.
        queued: queued.length,
        statementIds: queued.map((r) => r.statementId),
        files: queued.map((r) => r.fileName),
        duplicatesSkipped: results
          .filter((r) => r.outcome === "duplicate" || r.outcome === "in_progress")
          .map((r) => r.fileName),
        tooLargeSkipped: results.filter((r) => r.outcome === "too_large").map((r) => r.fileName),
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    logServerError("api/ingest", err);
    return NextResponse.json(
      { error: "Failed to queue statements. Please try again." },
      { status: 500, headers: NO_STORE },
    );
  }
}

/** Join the stored pieces of a chunked upload and remove them. */
async function takeChunks(userId: string, uploadId: string): Promise<Buffer | null> {
  await ensureIngestSchema();
  const rows = (await resilientRawSql(() => rawSql`
    DELETE FROM ingest_chunks
    WHERE user_id = ${userId} AND upload_id = ${uploadId}
    RETURNING idx, data
  `)) as { idx: number; data: string }[];
  if (rows.length === 0) return null;
  rows.sort((a, b) => a.idx - b.idx);
  // Every piece must be there: a gap would silently corrupt the file.
  if (rows.some((r, i) => r.idx !== i)) return null;
  const bytes = Buffer.concat(rows.map((r) => Buffer.from(r.data, "base64")));
  return bytes.length > MAX_UPLOAD_BYTES * 2 ? null : bytes;
}
