import { NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { loadTaxonomyTree } from "@/lib/analytics/taxonomy-tree";
import { logServerError } from "@/lib/safe-error";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Spend tree for the category / subcategory / label filter. */
export async function GET() {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const tree = await loadTaxonomyTree(gate.userId);
    return NextResponse.json(tree, { headers: NO_STORE });
  } catch (err) {
    logServerError("analytics/taxonomy", err);
    return NextResponse.json({ error: "Could not load categories" }, { status: 500, headers: NO_STORE });
  }
}
