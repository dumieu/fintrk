import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron-auth";
import { recordCronFailure, recordCronRun } from "@/lib/cron-run";
import { drainQueue } from "@/lib/ingest/queue";
import { processClaimedStatement } from "@/lib/process-statement";
import { logServerError } from "@/lib/safe-error";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const CRON_PATH = "/api/cron/ingest-drain";

/**
 * Safety net for the import queue. The browser drives imports while the app is
 * open; this finishes whatever was still waiting when every tab was closed.
 */
export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const started = Date.now();
  try {
    const result = await drainQueue(null, { budgetMs: 200_000 }, processClaimedStatement);
    await recordCronRun(CRON_PATH, Date.now() - started, result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    logServerError("cron/ingest-drain", err);
    await recordCronFailure(CRON_PATH, Date.now() - started);
    return NextResponse.json({ error: "Drain failed" }, { status: 500 });
  }
}
