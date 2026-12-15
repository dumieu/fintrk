import type { CategoryBreakdownRow } from "../../components/transactions/transactions-pulse";
import { scopeParams, searchHref, type SearchScope } from "./search";

function lastYear(iso: string) {
  const [year, month, day] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
  return new Date(Date.UTC(year - 1, month - 1, Math.min(day, last))).toISOString().slice(0, 10);
}

export function searchPeriods(scope: SearchScope): SearchScope[] {
  if (!scope.compare || !scope.dateFrom || !scope.dateTo) return [scope];
  return [scope, { ...scope, dateFrom: lastYear(scope.dateFrom), dateTo: lastYear(scope.dateTo) }];
}

export function summarizePeriod(scope: SearchScope, rows: CategoryBreakdownRow[]) {
  type CurrencyTotals = { amount: number; count: number; rows: CategoryBreakdownRow[] };
  const totals = new Map<string, CurrencyTotals>();
  for (const row of rows) {
    if (row.excluded || (scope.excludeId != null && (scope.excludeId === row.groupId || scope.excludeId === row.categoryId))) continue;
    const group: CurrencyTotals = totals.get(row.currency) ?? { amount: 0, count: 0, rows: [] };
    group.count += row.count;
    group.amount += netAmount(scope, row);
    group.rows.push(row);
    totals.set(row.currency, group);
  }
  for (const group of totals.values()) {
    group.rows.sort((a, b) => Math.abs(netAmount(scope, b)) - Math.abs(netAmount(scope, a)));
  }
  return { scope, totals };
}

// A refund reduces spending. Retain the sign for a net refund or a net withdrawal.
export function netAmount(scope: SearchScope, row: CategoryBreakdownRow) {
  return scope.flowTheme === "outflow" ? row.out - row.in : row.in - row.out;
}

export function drillHref(scope: SearchScope, row: CategoryBreakdownRow) {
  // An exact category is wholly inside the remaining scope, even after excluding a sibling.
  if (row.categoryId == null) return null;
  return searchHref({ ...scope, compare: undefined, excludeId: undefined, categoryId: row.categoryId });
}

export async function loadSearchResults(scope: SearchScope, signal: AbortSignal) {
  return Promise.all(searchPeriods(scope).map(async (period) => {
    const params = scopeParams(period);
    // Page 1 contains every category aggregate. Skip the paginated ledger rows.
    params.set("listGroupId", "-1");
    params.set("limit", "1");
    const response = await fetch(`/api/transactions?${params}`, { signal });
    if (!response.ok) throw new Error("Could not load transactions");
    const { categoryBreakdown } = await response.json();
    if (!Array.isArray(categoryBreakdown)) throw new Error("Missing category totals");
    return summarizePeriod(period, categoryBreakdown);
  }));
}
