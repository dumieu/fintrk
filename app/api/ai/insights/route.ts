import { NextResponse } from "next/server";
import { DEMO_USER_ID, requireAppAuth } from "@/lib/auth-resilient";
import { paidEditionWindow } from "@/lib/edition/billing";
import { readEvidence } from "@/lib/edition/ledger";
import { getOrIssue, readEdition, savePriority } from "@/lib/edition/service";
import type { Priority } from "@/lib/edition/types";

export const maxDuration = 60;

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function amount(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1e12 ? value : null;
}

// All actions, including reads of a previously issued report, require paid coverage.
export async function POST(request: Request) {
  const gate = await requireAppAuth();
  if (!gate.ok) return gate.response;
  const { userId } = gate;
  if (userId === DEMO_USER_ID) return reply(null, 403);
  const input = await request.json().catch(() => null);
  if (!["open", "evidence", "priority"].includes(input?.action)) return reply(null, 400);
  try {
    const window = await paidEditionWindow(userId);
    if (!window || !(window.start <= Date.now() && Date.now() < window.end)) return reply(null, 403);
    const state = input.action === "open"
      ? await getOrIssue(userId, window, amount(input.target))
      : await readEdition(userId);
    if (Date.now() >= window.end) return reply(null, 403);
    const { edition, priority, revision } = state;
    if (input.action === "open") return reply({ edition, priority, expires: window.end });
    if (!edition || !revision || edition.created !== input.created) return reply(null, 409);
    if (input.action === "evidence") {
      const card = edition.findings.find(f => f.id === input.id);
      if (!card) return reply(null, 404);
      return reply(await readEvidence(userId, edition.currency, card.ids));
    }
    let next: Priority | null = null;
    if (input.category !== null) {
      const category = edition.categories.find(c => c.name === input.category);
      const target = amount(input.target);
      if (!category || !target) return reply(null, 400);
      next = { category: category.name, target, baseline: category.amount, month: edition.month, currency: edition.currency };
    }
    if (!await savePriority(userId, revision, next)) return reply(null, 409);
    return reply({ priority: next });
  } catch {
    return reply({ error: "The monthly edition is unavailable." }, 503);
  }
}
