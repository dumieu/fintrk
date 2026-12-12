import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import {
  decidePrompt,
  deleteRule,
  listPrompts,
  listRules,
  setRuleStatus,
  type PromptDecision,
} from "@/lib/ingest/automations";
import { logServerError } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Open offers, and (with ?rules=1) the automations the user has agreed to. */
export async function GET(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const wantRules = request.nextUrl.searchParams.get("rules") === "1";
    const [prompts, rules] = await Promise.all([
      listPrompts(gate.userId),
      wantRules ? listRules(gate.userId) : Promise.resolve(undefined),
    ]);
    return NextResponse.json({ prompts, ...(rules ? { rules } : {}) }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/automations/GET", err);
    return NextResponse.json({ prompts: [], rules: [] }, { headers: NO_STORE });
  }
}

/** Answer an offer: { promptId, decision: "accept" | "later" | "never" }. */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const body = await request.json().catch(() => null);
    const promptId = typeof body?.promptId === "number" ? body.promptId : NaN;
    const decision = body?.decision as PromptDecision;
    if (!Number.isInteger(promptId) || !["accept", "later", "never"].includes(decision)) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
    }
    const result = await decidePrompt(gate.userId, promptId, decision);
    if (!result.ok) {
      return NextResponse.json({ error: "This suggestion is no longer available" }, { status: 409, headers: NO_STORE });
    }
    return NextResponse.json({ ok: true, changed: result.changed }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/automations/POST", err);
    return NextResponse.json({ error: "Could not save your choice" }, { status: 500, headers: NO_STORE });
  }
}

/** Pause or resume an automation: { ruleId, status: "active" | "paused" }. */
export async function PATCH(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const body = await request.json().catch(() => null);
    const ruleId = typeof body?.ruleId === "number" ? body.ruleId : NaN;
    const status = body?.status;
    if (!Number.isInteger(ruleId) || (status !== "active" && status !== "paused")) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
    }
    const ok = await setRuleStatus(gate.userId, ruleId, status);
    return ok
      ? NextResponse.json({ ok: true }, { headers: NO_STORE })
      : NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  } catch (err) {
    logServerError("api/automations/PATCH", err);
    return NextResponse.json({ error: "Could not update" }, { status: 500, headers: NO_STORE });
  }
}

/** Remove an automation: { ruleId }. */
export async function DELETE(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const body = await request.json().catch(() => null);
    const ruleId = typeof body?.ruleId === "number" ? body.ruleId : NaN;
    if (!Number.isInteger(ruleId)) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
    }
    const ok = await deleteRule(gate.userId, ruleId);
    return ok
      ? NextResponse.json({ ok: true }, { headers: NO_STORE })
      : NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  } catch (err) {
    logServerError("api/automations/DELETE", err);
    return NextResponse.json({ error: "Could not remove" }, { status: 500, headers: NO_STORE });
  }
}
