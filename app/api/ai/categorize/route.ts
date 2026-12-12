import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { db, resilientQuery } from "@/lib/db";
import { transactions, userCategories } from "@/lib/db/schema";
import { excludeIgnoredSql } from "@/lib/db/excluded-transactions";
import { eq, and, inArray } from "drizzle-orm";
import { completeLunaJson, LUNA_MODEL } from "@/lib/openai-complete";
import { logAiCost } from "@/lib/ai-cost";
import { logServerError } from "@/lib/safe-error";
import { ensureIngestSchema } from "@/lib/ingest/ensure-schema";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const NO_STORE = { "Cache-Control": "no-store" } as const;

const inputSchema = z.object({
  transactionIds: z.array(z.string().uuid()).min(1).max(50),
});

export async function POST(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const body = await request.json();
    const parsed = inputSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
    }

    const txns = await resilientQuery(() =>
      db.select({
        id: transactions.id,
        rawDescription: transactions.rawDescription,
        merchantName: transactions.merchantName,
      }).from(transactions).where(
        and(eq(transactions.userId, userId), excludeIgnoredSql(), inArray(transactions.id, parsed.data.transactionIds)),
      ),
    );

    if (txns.length === 0) {
      return NextResponse.json({ error: "No transactions found" }, { status: 404, headers: NO_STORE });
    }

    const allCategories = await resilientQuery(() =>
      db
        .select({ id: userCategories.id, name: userCategories.name, slug: userCategories.slug })
        .from(userCategories)
        .where(eq(userCategories.userId, userId)),
    );
    const categoryList = allCategories.map((c) => c.name).join(", ");

    const txnList = txns.map((t) => `ID: ${t.id} | Description: ${t.rawDescription} | Merchant: ${t.merchantName ?? "unknown"}`).join("\n");

    const prompt = `Categorize each transaction into exactly one category from this list:
${categoryList}

Transactions:
${txnList}

Return a JSON object: {"items":[{"id": "uuid", "category": "Category Name", "confidence": 0.0-1.0}]}`;

    const result = await completeLunaJson({
      user: prompt,
      temperature: 0.1,
      maxOutputTokens: 4096,
    });

    const aiText = result.text ?? "{}";
    await logAiCost({
      userId,
      model: LUNA_MODEL,
      query: "categorize",
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cachedInputTokens: result.usage.cachedInputTokens,
      cacheWriteTokens: result.usage.cacheWriteTokens,
    });

    let assignments: { id: string; category: string; confidence: number }[];
    try {
      const parsed = JSON.parse(aiText) as
        | { id: string; category: string; confidence: number }[]
        | { items?: { id: string; category: string; confidence: number }[] };
      assignments = Array.isArray(parsed) ? parsed : (parsed.items ?? []);
    } catch { assignments = []; }

    await ensureIngestSchema();
    const categoryMap = new Map(allCategories.map((c) => [c.name.toLowerCase(), c.id]));
    const allowedIds = new Set(txns.map((t) => t.id));
    let updated = 0;

    for (const assignment of assignments) {
      if (!assignment?.id || !allowedIds.has(assignment.id)) continue;
      const catName = typeof assignment.category === "string" ? assignment.category.toLowerCase() : "";
      const catId = catName ? categoryMap.get(catName) : undefined;
      if (!catId) continue;
      const confidence =
        typeof assignment.confidence === "number" && Number.isFinite(assignment.confidence)
          ? Math.min(1, Math.max(0, assignment.confidence))
          : 0;

      const rows = await resilientQuery(() =>
        db.update(transactions).set({
          categoryId: catId,
          categorySource: "ai",
          categoryConfidence: confidence.toString(),
          updatedAt: new Date(),
        }).where(and(eq(transactions.id, assignment.id), eq(transactions.userId, userId)))
          .returning({ id: transactions.id }),
      );
      if (rows.length > 0) updated++;
    }

    return NextResponse.json({ updated, total: assignments.length }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/ai/categorize", err);
    return NextResponse.json({ error: "Failed to categorize" }, { status: 500, headers: NO_STORE });
  }
}
