import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { deleteUploadedStatement } from "@/lib/delete-uploaded-statement";
import { ensureTransactionIgnoresTable } from "@/lib/ensure-transaction-ignores";
import { logServerError } from "@/lib/safe-error";
import { rescanStatement } from "@/lib/ingest/intake";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const { id: idRaw } = await context.params;
    const statementId = parseInt(idRaw, 10);
    if (!Number.isFinite(statementId) || statementId <= 0) {
      return NextResponse.json({ error: "Invalid statement id" }, { status: 400, headers: NO_STORE });
    }

    await ensureTransactionIgnoresTable();
    const result = await deleteUploadedStatement(userId, statementId);
    if (!result) {
      return NextResponse.json(
        { error: "Statement not found or cannot be deleted" },
        { status: 404, headers: NO_STORE },
      );
    }

    return NextResponse.json({ ok: true, ...result }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/statements/[id]/DELETE", err);
    return NextResponse.json(
      { error: "Failed to delete statement" },
      { status: 500, headers: NO_STORE },
    );
  }
}

/**
 * Re-scan: read the stored file again. Transactions already in the ledger are
 * left alone and anything missing is added. The import queue does the work.
 */
export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const { id: idRaw } = await context.params;
    const statementId = parseInt(idRaw, 10);
    if (!Number.isFinite(statementId) || statementId <= 0) {
      return NextResponse.json({ error: "Invalid statement id" }, { status: 400, headers: NO_STORE });
    }

    const outcome = await rescanStatement(userId, statementId);
    if (outcome === "queued") return NextResponse.json({ ok: true, statementId }, { headers: NO_STORE });
    const message =
      outcome === "busy"
        ? "This statement is already being processed."
        : outcome === "no_file"
          ? "The original file is not stored. Upload it again."
          : "Statement not found.";
    return NextResponse.json(
      { error: message },
      { status: outcome === "not_found" ? 404 : 409, headers: NO_STORE },
    );
  } catch (err) {
    logServerError("api/statements/[id]/POST", err);
    return NextResponse.json({ error: "Could not re-scan this statement" }, { status: 500, headers: NO_STORE });
  }
}
