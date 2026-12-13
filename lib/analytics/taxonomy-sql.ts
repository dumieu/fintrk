import "server-only";

import { inArray, or, sql, type SQL } from "drizzle-orm";
import { transactions } from "@/lib/db/schema";
import { taxonomyActive, type TaxonomyPick } from "@/lib/analytics/taxonomy-filter";

/** SQL that keeps only the picked categories, subcategories, and labels. Undefined when nothing is picked. */
export function taxonomySql(userId: string, pick: TaxonomyPick | null | undefined): SQL | undefined {
  if (!taxonomyActive(pick) || !pick) return undefined;
  const parts: SQL[] = [];
  if (pick.c.includes(0)) parts.push(sql`${transactions.categoryId} IS NULL`);
  const parents = pick.c.filter((id) => id > 0);
  if (parents.length > 0) {
    const idList = sql.join(
      parents.map((id) => sql`${id}`),
      sql`, `,
    );
    parts.push(sql`${transactions.categoryId} IN (
      SELECT id FROM user_categories
      WHERE user_id = ${userId}
        AND (id IN (${idList}) OR parent_id IN (${idList}))
    )`);
  }
  const subs = pick.s.filter((id) => id > 0);
  if (subs.length > 0) parts.push(inArray(transactions.categoryId, subs));
  for (const [id, label] of pick.l) {
    const labelSql = sql`btrim(coalesce(${transactions.label}, '')) = ${label}`;
    if (id === 0) parts.push(sql`(${transactions.categoryId} IS NULL AND ${labelSql})`);
    else parts.push(sql`(${transactions.categoryId} = ${id} AND ${labelSql})`);
  }
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  return or(...parts);
}

export function taxonomyParts(userId: string, pick: TaxonomyPick | null | undefined): SQL[] {
  const part = taxonomySql(userId, pick);
  return part ? [part] : [];
}
