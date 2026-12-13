import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { analyticsCategoryColor } from "@/lib/analytics-category-colors";
import { df } from "@/lib/crypto/encryption";
import { db, rawSql, resilientQuery, resilientRawSql } from "@/lib/db";
import { categoryRollupLabelSql, leafCategory, parentCategory } from "@/lib/db/category-rollup";
import {
  excludeCardPaymentsSql,
  excludeIgnoredSql,
  primaryCurrencyOnlySql,
  spendingIntelligenceOutflowSql,
} from "@/lib/db/excluded-transactions";
import { accounts, transactions } from "@/lib/db/schema";
import {
  buildMonthPace,
  daysInMonthKey,
  shiftMonthKey,
  type MonthPace,
  type PaceAccountInput,
  type PaceKind,
  type PaceTxn,
} from "./month-pace";

/** Two years of history is enough to see a yearly bill twice. */
const HISTORY_MONTHS = 24;

export interface MonthPaceResponse extends MonthPace {
  primaryCurrency: string;
}

function accountLabel(row: { institution: string | null; type: string; masked: string | null }): string {
  const institution = (row.institution ?? "").trim();
  const kind = row.type === "credit" ? "card" : row.type === "savings" ? "savings" : "account";
  const tail = (row.masked ?? "").replace(/\D/g, "").slice(-4);
  const head = institution && institution.length <= 14 ? `${institution} ${kind}` : kind.charAt(0).toUpperCase() + kind.slice(1);
  return tail ? `${head} ${tail}` : head;
}

/**
 * Everything the month-in-progress view needs, for one user.
 *
 * `month` defaults to the month of the latest spend. `today` (YYYY-MM-DD, the
 * user's own calendar day) caps how far a statement can claim to reach: a
 * statement cannot cover a day that has not happened.
 */
export async function loadMonthPace(
  userId: string,
  options: { month?: string | null; today?: string | null } = {},
): Promise<MonthPaceResponse | null> {
  const primaryRows = await resilientQuery(() =>
    db.select({ primaryCurrency: accounts.primaryCurrency }).from(accounts).where(eq(accounts.userId, userId)).limit(1),
  );
  const primaryCurrency = primaryRows[0]?.primaryCurrency ?? "USD";

  const scope = and(
    eq(transactions.userId, userId),
    excludeCardPaymentsSql(),
    excludeIgnoredSql(),
    primaryCurrencyOnlySql(primaryCurrency),
    spendingIntelligenceOutflowSql(),
  );

  let month = options.month && /^\d{4}-\d{2}$/.test(options.month) ? options.month : null;
  if (!month) {
    const [latest] = await resilientQuery(() =>
      db
        .select({ maxDate: sql<string | null>`MAX(${transactions.postedDate}::date)::text` })
        .from(transactions)
        .where(scope),
    );
    if (!latest?.maxDate) return null;
    month = latest.maxDate.slice(0, 7);
  }
  const from = `${shiftMonthKey(month, -HISTORY_MONTHS)}-01`;
  const to = `${month}-${String(daysInMonthKey(month)).padStart(2, "0")}`;

  const [rows, coverage] = await Promise.all([
    resilientQuery(() =>
      db
        .select({
          date: sql<string>`${transactions.postedDate}::text`,
          amount: sql<string>`-CAST(${transactions.baseAmount} AS numeric)`,
          category: categoryRollupLabelSql,
          subcategory: sql<string>`COALESCE(${leafCategory.name}, 'Uncategorized')`,
          merchant: sql<string>`LEFT(COALESCE(NULLIF(${transactions.merchantName}, ''), ${transactions.rawDescription}), 80)`,
          accountId: transactions.accountId,
          recurring: transactions.isRecurring,
          kind: leafCategory.subcategoryType,
          importedAt: sql<string>`to_char(${transactions.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
        })
        .from(transactions)
        .leftJoin(leafCategory, and(eq(transactions.categoryId, leafCategory.id), eq(leafCategory.userId, userId)))
        .leftJoin(parentCategory, and(eq(leafCategory.parentId, parentCategory.id), eq(parentCategory.userId, userId)))
        .where(
          and(
            scope,
            sql`${transactions.postedDate}::date >= ${from}::date`,
            sql`${transactions.postedDate}::date <= ${to}::date`,
          ),
        ),
    ),
    /* How far each account is loaded: its latest row of any kind, or the end
       of its latest statement. A statement cannot reach past the day it was
       uploaded, whatever period it prints. */
    resilientRawSql(() => rawSql`
      SELECT a.id,
             a.institution_name AS institution,
             a.account_type::text AS type,
             a.masked_number AS masked,
             (SELECT MAX(t.posted_date)::text FROM transactions t
               WHERE t.account_id = a.id AND t.user_id = ${userId}) AS last_row,
             (SELECT MAX(LEAST(s.period_end, (s.created_at AT TIME ZONE 'UTC')::date + 1))::text FROM statements s
               WHERE s.account_id = a.id AND s.user_id = ${userId} AND s.status = 'completed'
                 AND s.period_end IS NOT NULL) AS last_statement,
             (SELECT COALESCE((s.summary->>'pending')::int, 0) FROM statements s
               WHERE s.account_id = a.id AND s.user_id = ${userId} AND s.status = 'completed'
                 AND s.period_end >= ${`${month}-01`}::date AND s.period_end <= ${to}::date
               ORDER BY s.period_end DESC, s.created_at DESC LIMIT 1) AS pending
      FROM accounts a
      WHERE a.user_id = ${userId}
    `) as Promise<
      { id: string; institution: string | null; type: string; masked: string | null; last_row: string | null; last_statement: string | null; pending: number | null }[]
    >,
  ]);

  const today = options.today && /^\d{4}-\d{2}-\d{2}$/.test(options.today) ? options.today : null;
  const accountInputs: PaceAccountInput[] = coverage.map((a) => {
    let covered = [a.last_row, a.last_statement].filter((d): d is string => !!d).sort().pop() ?? null;
    if (covered && today && covered > today) covered = today;
    return {
      id: a.id,
      name: accountLabel({ institution: df(a.institution), type: a.type, masked: a.masked }),
      coveredThrough: covered ? covered.slice(0, 10) : null,
      pending: a.pending ?? 0,
    };
  });

  const colors: Record<string, string> = {};
  const txns: PaceTxn[] = rows.map((r) => {
    const category = r.category?.trim() || "Uncategorized";
    colors[category] ??= analyticsCategoryColor(category);
    return {
      date: r.date.slice(0, 10),
      amount: parseFloat(r.amount ?? "0"),
      category,
      subcategory: r.subcategory?.trim() || category,
      merchant: r.merchant ?? "",
      accountId: r.accountId,
      recurring: r.recurring === true,
      kind: (r.kind as PaceKind) ?? null,
      importedAt: r.importedAt ?? null,
    };
  });

  return { ...buildMonthPace({ month, txns, accounts: accountInputs, colors }), primaryCurrency };
}
