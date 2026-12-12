import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { lookupUpload } from "@/lib/ingest-dedupe";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" } as const;

interface FileCheck {
  hash: string;
  size: number;
  name: string;
}

/**
 * Before anything is uploaded: which of these files are new, which are a newer
 * version of one imported before, and which are already in (same bytes).
 */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const { files } = (await request.json()) as { files: FileCheck[] };
    if (!Array.isArray(files) || files.length === 0) {
      return NextResponse.json({ error: "No files to check" }, { status: 400, headers: NO_STORE });
    }

    const results = await Promise.all(
      files.slice(0, 200).map(async (f) => {
        const hash = typeof f.hash === "string" && /^[a-f0-9]{64}$/i.test(f.hash) ? f.hash.toLowerCase() : null;
        const seen = await lookupUpload(userId, String(f.name ?? ""), hash);
        const legacyReason =
          seen.state === "duplicate"
            ? "exact_duplicate"
            : seen.state === "in_progress"
              ? "in_progress"
              : seen.state === "retry"
                ? "previously_failed"
                : null;
        return {
          hash: f.hash,
          state: seen.state,
          statementId: seen.statementId,
          // Fields older clients read.
          isDuplicate: legacyReason !== null,
          reason: legacyReason,
          existingStatus: legacyReason,
        };
      }),
    );

    return NextResponse.json({ results }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "Failed to check duplicates" }, { status: 500, headers: NO_STORE });
  }
}
