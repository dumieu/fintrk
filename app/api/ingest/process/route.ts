import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { processClaimedStatement } from "@/lib/process-statement";
import { retryFailedStatement } from "@/lib/ingest/intake";
import { drainQueue } from "@/lib/ingest/queue";
import { logServerError } from "@/lib/safe-error";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" } as const;
/** Stop taking new statements with time left for the one in hand to finish. */
const DRAIN_BUDGET_MS = 170_000;

/**
 * Work through this user's import queue. Safe to call from several tabs or
 * several times at once: each waiting statement is handed to one caller only.
 *
 * Body (optional): { statementId } to start with that statement, retrying it
 * first if it had failed.
 */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const body = await request.json().catch(() => ({}));
    const statementId = typeof body?.statementId === "number" ? body.statementId : null;
    if (statementId !== null) await retryFailedStatement(userId, statementId);

    const result = await drainQueue(userId, { budgetMs: DRAIN_BUDGET_MS, statementId }, processClaimedStatement);
    return NextResponse.json({ success: true, ...result }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/ingest/process", err);
    return NextResponse.json({ error: "Processing failed" }, { status: 500, headers: NO_STORE });
  }
}
