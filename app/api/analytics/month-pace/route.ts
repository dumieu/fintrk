import { NextRequest, NextResponse } from "next/server";

import { loadMonthPace } from "@/lib/analytics/month-pace-server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { logServerError } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * The month in progress: spend so far against the same days of earlier months,
 * what is still to come, and where the month is heading.
 *
 * `month` (YYYY-MM) defaults to the month of the latest spend. `today`
 * (YYYY-MM-DD) is the caller's own calendar day.
 */
export async function GET(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;

    const params = request.nextUrl.searchParams;
    const pace = await loadMonthPace(gate.userId, {
      month: params.get("month"),
      today: params.get("today"),
    });
    return NextResponse.json({ data: pace }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/analytics/month-pace/GET", err);
    return NextResponse.json({ error: "Failed to load the month in progress" }, { status: 500, headers: NO_STORE });
  }
}
