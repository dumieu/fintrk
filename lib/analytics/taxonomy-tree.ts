import "server-only";

import { and, eq, sql } from "drizzle-orm";
import {
  categoryRollupLabelSql,
  leafCategory,
  parentCategory,
} from "@/lib/db/category-rollup";
import {
  excludeCardPaymentsSql,
  excludeIgnoredSql,
  primaryCurrencyOnlySql,
  spendingIntelligenceOutflowSql,
} from "@/lib/db/excluded-transactions";
import { db, resilientQuery } from "@/lib/db";
import { accounts, transactions } from "@/lib/db/schema";
import type { TaxonomyCategory, TaxonomyTree } from "@/lib/analytics/taxonomy-filter";

const LABEL_CAP = 150;

type Row = {
  categoryId: number | null;
  categoryName: string | null;
  subId: number | null;
  subName: string | null;
  label: string | null;
  n: number;
};

function labelsFrom(counts: Map<string, number>): string[] {
  const named = [...counts.entries()].filter(([name]) => name.length > 0);
  if (named.length === 0) return [];
  named.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = named
    .slice(0, LABEL_CAP)
    .map(([name]) => name)
    .sort((a, b) => a.localeCompare(b));
  if (counts.has("")) top.push("");
  return top;
}

/** Categories, subcategories, and labels that actually have spend. */
export async function loadTaxonomyTree(userId: string): Promise<TaxonomyTree> {
  const primaryCurrencyRows = await resilientQuery(() =>
    db
      .select({ primaryCurrency: accounts.primaryCurrency })
      .from(accounts)
      .where(eq(accounts.userId, userId))
      .limit(1),
  );
  const primaryCurrency = primaryCurrencyRows[0]?.primaryCurrency ?? "USD";

  const rows = await resilientQuery(() =>
    db
      .select({
        categoryId: sql<number | null>`COALESCE(${parentCategory.id}, ${leafCategory.id})`,
        categoryName: sql<string>`COALESCE(${parentCategory.name}, ${leafCategory.name}, 'Uncategorized')`,
        subId: sql<number | null>`CASE WHEN ${leafCategory.parentId} IS NULL THEN NULL ELSE ${leafCategory.id} END`,
        subName: sql<string | null>`CASE WHEN ${leafCategory.parentId} IS NULL THEN NULL ELSE ${leafCategory.name} END`,
        label: sql<string>`btrim(coalesce(${transactions.label}, ''))`,
        n: sql<number>`COUNT(*)::int`,
      })
      .from(transactions)
      .leftJoin(
        leafCategory,
        and(eq(transactions.categoryId, leafCategory.id), eq(leafCategory.userId, userId)),
      )
      .leftJoin(
        parentCategory,
        and(eq(leafCategory.parentId, parentCategory.id), eq(parentCategory.userId, userId)),
      )
      .where(
        and(
          eq(transactions.userId, userId),
          excludeCardPaymentsSql(),
          excludeIgnoredSql(),
          primaryCurrencyOnlySql(primaryCurrency),
          spendingIntelligenceOutflowSql(),
        ),
      )
      .groupBy(
        sql`COALESCE(${parentCategory.id}, ${leafCategory.id})`,
        categoryRollupLabelSql,
        sql`CASE WHEN ${leafCategory.parentId} IS NULL THEN NULL ELSE ${leafCategory.id} END`,
        sql`CASE WHEN ${leafCategory.parentId} IS NULL THEN NULL ELSE ${leafCategory.name} END`,
        sql`btrim(coalesce(${transactions.label}, ''))`,
      ),
  );

  const cats = new Map<
    number,
    {
      id: number;
      name: string;
      subs: Map<number, { id: number; name: string; counts: Map<string, number> }>;
      counts: Map<string, number>;
    }
  >();

  for (const row of rows as Row[]) {
    const id = row.categoryId ?? 0;
    const name = (row.categoryName ?? "Uncategorized").trim() || "Uncategorized";
    let cat = cats.get(id);
    if (!cat) {
      cat = { id, name, subs: new Map(), counts: new Map() };
      cats.set(id, cat);
    }
    const label = (row.label ?? "").trim().slice(0, 80);
    const n = Number(row.n) || 0;
    if (row.subId != null && row.subName) {
      let sub = cat.subs.get(row.subId);
      if (!sub) {
        sub = { id: row.subId, name: row.subName.trim() || "Uncategorized", counts: new Map() };
        cat.subs.set(row.subId, sub);
      }
      sub.counts.set(label, (sub.counts.get(label) ?? 0) + n);
    } else {
      cat.counts.set(label, (cat.counts.get(label) ?? 0) + n);
    }
  }

  const categories: TaxonomyCategory[] = [...cats.values()]
    .map((cat) => ({
      id: cat.id,
      name: cat.name,
      subs: [...cat.subs.values()]
        .map((sub) => ({ id: sub.id, name: sub.name, labels: labelsFrom(sub.counts) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      labels: labelsFrom(cat.counts),
    }))
    .sort((a, b) => {
      if (a.id === 0) return 1;
      if (b.id === 0) return -1;
      return a.name.localeCompare(b.name);
    });

  return { categories };
}
