import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { rawSql, resilientRawSql } from "@/lib/db";
import { df } from "@/lib/crypto/encryption";
import { ensureIngestSchema } from "@/lib/ingest/ensure-schema";
import { recoverAbandoned } from "@/lib/ingest/queue";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const FINISHED_WINDOW_MINUTES = 5;

type Row = {
  id: number;
  fileName: string;
  status: string;
  stage: string | null;
  attempts: number;
  transactionsImported: number | null;
  transactionsDuplicate: number | null;
  aiError: string | null;
  summary: unknown;
  createdAt: string;
};

/**
 * Where every statement in the queue stands. Also the place abandoned work is
 * noticed: a statement whose worker went quiet is put back in line here.
 */
export async function GET(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const trackIds = (request.nextUrl.searchParams.get("ids") ?? "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n) && n > 0)
      .slice(0, 200);

    await ensureIngestSchema();
    await recoverAbandoned(userId);

    const rows = (await resilientRawSql(() => rawSql`
      SELECT id, file_name AS "fileName", status, stage, attempts,
             transactions_imported AS "transactionsImported",
             transactions_duplicate AS "transactionsDuplicate",
             ai_error AS "aiError", summary, created_at AS "createdAt"
      FROM statements
      WHERE user_id = ${userId}
        AND (
          status = 'processing'
          OR (status = 'uploaded' AND stage = 'queued')
          OR (status IN ('completed', 'failed')
              AND ai_processed_at >= now() - make_interval(mins => ${FINISHED_WINDOW_MINUTES}))
          OR id = ANY(${trackIds}::int[])
        )
      ORDER BY id
    `)) as Row[];

    const shaped = rows.map((r) => ({ ...r, aiError: df(r.aiError) }));
    const active = shaped.filter((r) => r.status === "processing" || r.status === "uploaded");
    const finished = shaped.filter((r) => r.status === "completed" || r.status === "failed");
    const tracked = new Set(trackIds);

    return NextResponse.json(
      {
        processing: active,
        recentlyFinished: finished,
        tracked: shaped.filter((r) => tracked.has(r.id)),
        /** Statements waiting for a worker. Above zero means: call /api/ingest/process. */
        waiting: active.filter((r) => r.status === "uploaded").length,
      },
      { headers: NO_STORE },
    );
  } catch {
    return NextResponse.json({ processing: [], recentlyFinished: [], tracked: [], waiting: 0 }, { headers: NO_STORE });
  }
}
