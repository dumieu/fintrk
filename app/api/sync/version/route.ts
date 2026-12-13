import { NextResponse } from "next/server";
import { resilientAuth, unauthorizedResponse } from "@/lib/auth-resilient";
import { readDataVersion } from "@/lib/data-version";
import { logServerError } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * The signed-in user's data version. Clients compare it with the version their
 * cached reads were taken at; one primary-key read decides whether anything
 * needs to be fetched again.
 */
export async function GET() {
  try {
    const { userId } = await resilientAuth();
    if (!userId) return unauthorizedResponse();
    const v = await readDataVersion(userId);
    return NextResponse.json({ v }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/sync/version/GET", err);
    return NextResponse.json({ error: "Failed to read data version" }, { status: 500, headers: NO_STORE });
  }
}
