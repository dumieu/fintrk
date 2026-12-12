import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { rawSql, resilientRawSql } from "@/lib/db";
import { logServerError } from "@/lib/safe-error";
import { ensureIngestSchema } from "@/lib/ingest/ensure-schema";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
/** Base64 characters per piece. Keeps each request well under the platform body limit. */
const MAX_CHUNK_CHARS = 3_600_000;
const MAX_CHUNKS = 10;

/**
 * One piece of a file too large for a single request. Pieces are base64 of
 * consecutive byte ranges; /api/ingest joins them when the last one is in.
 * Sending a piece again replaces it, so a failed request can simply be retried.
 */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const body = await request.json().catch(() => null);
    const uploadId = typeof body?.uploadId === "string" ? body.uploadId : "";
    const idx = typeof body?.idx === "number" ? body.idx : -1;
    const data = typeof body?.data === "string" ? body.data : "";
    if (
      !/^[A-Za-z0-9_-]{8,64}$/.test(uploadId) ||
      !Number.isInteger(idx) || idx < 0 || idx >= MAX_CHUNKS ||
      !data || data.length > MAX_CHUNK_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
    ) {
      return NextResponse.json({ error: "Invalid chunk" }, { status: 400, headers: NO_STORE });
    }

    await ensureIngestSchema();
    // Pieces of uploads that were never finished do not pile up.
    await resilientRawSql(() => rawSql`
      DELETE FROM ingest_chunks WHERE user_id = ${userId} AND created_at < now() - interval '1 day'
    `);
    await resilientRawSql(() => rawSql`
      INSERT INTO ingest_chunks (user_id, upload_id, idx, data)
      VALUES (${userId}, ${uploadId}, ${idx}, ${data})
      ON CONFLICT (user_id, upload_id, idx) DO UPDATE SET data = EXCLUDED.data, created_at = now()
    `);
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/ingest/chunk", err);
    return NextResponse.json({ error: "Upload failed" }, { status: 500, headers: NO_STORE });
  }
}
