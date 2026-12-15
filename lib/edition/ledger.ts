import "server-only";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { shiftMonthKey } from "@/lib/analytics/month-pace";
import { loadMonthPace } from "@/lib/analytics/month-pace-server";
import { df } from "@/lib/crypto/encryption";
import { db } from "@/lib/db";
import { categoryRollupLabelSql, leafCategory, parentCategory } from "@/lib/db/category-rollup";
import {
  excludeCardPaymentsSql, excludeIgnoredSql, primaryCurrencyOnlySql,
  spendingIntelligenceInflowSql, spendingIntelligenceOutflowSql,
} from "@/lib/db/excluded-transactions";
import { accounts, transactions as t } from "@/lib/db/schema";
import { buildBrief } from "./brief";
import { detectFindings } from "./signals";
import type { Entry, Evidence, Priority } from "./types";

function scoped(userId: string, currency: string) {
  return and(eq(t.userId, userId), primaryCurrencyOnlySql(currency), excludeIgnoredSql(), excludeCardPaymentsSql());
}

const evidenceColumns = {
  id: t.id, date: t.postedDate, category: categoryRollupLabelSql,
  merchant: sql<string>`LEFT(COALESCE(NULLIF(${t.merchantName}, ''), ${t.rawDescription}), 80)`,
  amount: sql<number>`-${t.baseAmount}`.mapWith(Number),
};

export async function readEvidence(userId: string, currency: string, ids: string[]): Promise<Evidence[]> {
  if (!ids.length) return [];
  return db.select(evidenceColumns).from(t)
    .leftJoin(leafCategory, and(eq(t.categoryId, leafCategory.id), eq(leafCategory.userId, userId)))
    .leftJoin(parentCategory, and(eq(leafCategory.parentId, parentCategory.id), eq(parentCategory.userId, userId)))
    .where(and(scoped(userId, currency), spendingIntelligenceOutflowSql(), inArray(t.id, ids)))
    .orderBy(sql`ABS(${t.baseAmount}) DESC`);
}

export async function editionDraft(userId: string, priority: Priority | null, target: number | null) {
  const created = Date.now();
  const today = new Date(created).toISOString().slice(0, 10);
  const current = today.slice(0, 7);
  const [account] = await db.select({ currency: accounts.primaryCurrency }).from(accounts)
    .where(eq(accounts.userId, userId)).limit(1);
  const currency = account?.currency;
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return null;
  const scope = scoped(userId, currency);
  const [last] = await db.select({ day: sql<string | null>`MAX(${t.postedDate})::text` }).from(t)
    .where(and(scope, spendingIntelligenceOutflowSql(), lt(t.postedDate, `${current}-01`)));
  const month = last?.day?.slice(0, 7);
  if (!month) return null;
  const from = `${shiftMonthKey(month, -14)}-01`;
  const [raw, [incomeRow]] = await Promise.all([
    db.select({
      ...evidenceColumns, subcategory: leafCategory.name, recurring: t.isRecurring, country: t.countryIso,
      accountId: t.accountId, label: t.label, note: t.note, spread: t.implicitFxSpreadBps,
    }).from(t)
      .leftJoin(leafCategory, and(eq(t.categoryId, leafCategory.id), eq(leafCategory.userId, userId)))
      .leftJoin(parentCategory, and(eq(leafCategory.parentId, parentCategory.id), eq(parentCategory.userId, userId)))
      .where(and(scope, spendingIntelligenceOutflowSql(), gte(t.postedDate, from), sql`${t.postedDate} <= ${today}::date`))
      .orderBy(t.postedDate, t.id),
    db.select({ net: sql<string | null>`SUM(${t.baseAmount})` }).from(t).where(and(
      scope, spendingIntelligenceInflowSql(), gte(t.postedDate, `${month}-01`),
      lt(t.postedDate, `${shiftMonthKey(month, 1)}-01`),
    )),
  ]);
  const entries: Entry[] = raw.map(({ label, spread, ...row }) => ({
    ...row, subcategory: row.subcategory ?? row.category, note: df(row.note),
    labels: label ? [label] : [],
    fxFee: row.amount > 0 && Number(spread) > 0 ? row.amount * Number(spread) / (10000 + Number(spread)) : null,
  }));
  const closed = entries.filter(r => r.date < `${current}-01`);
  if (!closed.some(r => r.date.startsWith(month) && r.amount > 0)) return null;
  const pace = entries.length > closed.length ? await loadMonthPace(userId, { month: current, today }) : null;
  return buildBrief({
    created, entries, currency, month, target, priority, pace: pace?.primaryCurrency === currency ? pace : null,
    income: incomeRow.net == null ? null : Number(incomeRow.net),
    findings: detectFindings(closed, month, currency),
  });
}
