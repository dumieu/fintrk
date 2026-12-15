import assert from "node:assert/strict";
import test from "node:test";
import type { UserCategory } from "../user-categories-store";
import { transactionFiltersSchema } from "../validations/transaction";
import { interpretSearch, readSearchScope, scopeParams, type SearchScope } from "./search";
import { drillHref, loadSearchResults, searchPeriods, summarizePeriod } from "./search-results";

const categories: UserCategory[] = [
  { id: 1, name: "Travel", color: null, flowType: "outflow", subcategories: [{ id: 2, name: "Flights" }] },
  { id: 3, name: "Shopping", color: null, flowType: "outflow", subcategories: [{ id: 4, name: "Groceries & Convenience" }] },
  { id: 5, name: "Employment", color: null, flowType: "inflow", subcategories: [{ id: 6, name: "Base Salary" }] },
  { id: 7, name: "Cats (vet)", color: null, flowType: "outflow", subcategories: [] },
];
const now = new Date(2026, 11, 14);
const example = "Show me discretionary spending in Singapore excluding travel, compared with last year";

function parse(text: string, route = "/transactions") {
  const result = interpretSearch(text, categories, now);
  assert.ok("href" in result, JSON.stringify(result));
  const url = new URL(result.href, "https://fintrk.io");
  assert.equal(url.pathname, route);
  const scope = readSearchScope(url.searchParams);
  assert.ok(scope);
  transactionFiltersSchema.parse(Object.fromEntries(scopeParams(scope)));
  return scope;
}

const groceries = {
  categoryId: 4, groupId: 3, categoryName: "Shopping", subcategoryName: "Groceries & Convenience",
  currency: "SGD", out: 100, in: 10, count: 3,
};
const flights = { ...groceries, categoryId: 2, groupId: 1, categoryName: "Travel", subcategoryName: "Flights" };

test("Singapore query uses matched YTD dates and excludes Travel from both complete breakdowns", async (t) => {
  const scope = parse(example, "/analytics");
  assert.deepEqual(scope, {
    countryIso: "SG", flowTheme: "outflow", subcategoryType: "discretionary", excludeId: 1,
    dateFrom: "2026-01-01", dateTo: "2026-12-14", compare: "year",
  });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    requests.push(path);
    const prior = path.includes("2025");
    return Response.json({
      categoryBreakdown: [flights, { ...groceries, out: prior ? 80 : 100 }, { ...groceries, excluded: true }],
    });
  });
  const [current, prior] = await loadSearchResults(scope, new AbortController().signal);
  assert.equal(requests.length, 2);
  for (const [i, path] of requests.entries()) {
    const url = new URL(path, "https://fintrk.io");
    assert.equal(url.pathname, "/api/transactions");
    const filter = transactionFiltersSchema.parse(Object.fromEntries(url.searchParams));
    assert.equal(filter.dateFrom, i ? "2025-01-01" : "2026-01-01");
    assert.equal(filter.dateTo, i ? "2025-12-14" : "2026-12-14");
    assert.equal(filter.countryIso, "SG");
    assert.equal(filter.flowTheme, "outflow");
    assert.equal(filter.subcategoryType, "discretionary");
    assert.equal(filter.listGroupId, -1);
  }
  assert.deepEqual(current.totals.get("SGD"), { amount: 90, count: 3, rows: [groceries] });
  assert.equal(prior.totals.get("SGD")?.amount, 70);
  const href = drillHref(prior.scope, groceries);
  assert.ok(href);
  const target = new URL(href, "https://fintrk.io");
  assert.equal(target.pathname, "/transactions");
  assert.deepEqual(readSearchScope(target.searchParams), {
    countryIso: "SG", flowTheme: "outflow", subcategoryType: "discretionary",
    dateFrom: "2025-01-01", dateTo: "2025-12-14", categoryId: 4,
  });
});

test("aggregates never mix currencies or include excluded leaf rows", () => {
  const scope: SearchScope = { excludeId: 2, flowTheme: "outflow" };
  const { totals } = summarizePeriod(scope, [groceries, flights, { ...groceries, currency: "USD", out: 500 }]);
  assert.equal(totals.size, 2);
  assert.equal(totals.get("SGD")?.amount, 90);
  assert.equal(totals.get("USD")?.amount, 490);
  assert.equal(summarizePeriod(scope, [flights]).totals.size, 0);
});

test("amounts map to signed base currency and preserve strict decimal boundaries", () => {
  assert.deepEqual(parse("Groceries over $1,200.25 last month"), {
    dateFrom: "2026-11-01", dateTo: "2026-11-30", categoryId: 4, amountMax: -1200.2501,
  });
  assert.deepEqual(parse("salary at least 2k"), { categoryId: 6, amountMin: 2000 });
  assert.deepEqual(parse("income under $200"), { flowTheme: "inflow", amountMin: 0.0001, amountMax: 199.9999 });
  assert.deepEqual(parse("shopping between $50 and $100"), { categoryGroupId: 3, amountMin: -100, amountMax: -50 });
});

test("dynamic names, explicit dates, regions and quoted merchant text survive navigation", () => {
  assert.deepEqual(parse("Cats (vet) in Japan from 2025-03-10 to 2025-04-12"), {
    categoryGroupId: 7, countryIso: "JP", dateFrom: "2025-03-10", dateTo: "2025-04-12",
  });
  assert.deepEqual(parse('Recurring transactions at "Travel & Co" last year'), {
    isRecurring: "true", search: "Travel & Co", dateFrom: "2025-01-01", dateTo: "2025-12-31",
  });
  assert.deepEqual(parse("Netflix last 30 days"), { search: "Netflix", dateFrom: "2026-11-15", dateTo: "2026-12-14" });
  assert.deepEqual(parse("non-discretionary spending this month"), {
    flowTheme: "outflow", subcategoryType: "non-discretionary", dateFrom: "2026-12-01", dateTo: "2026-12-14",
  });
});

test("calendar comparisons clamp leap days and keep the same scoped filters", () => {
  const scope = parse("semi discretionary spending February 2024 vs last year", "/analytics");
  assert.equal(scope.dateTo, "2024-02-29");
  assert.equal(scope.subcategoryType, "semi-discretionary");
  assert.deepEqual(searchPeriods(scope)[1], { ...scope, dateFrom: "2023-02-01", dateTo: "2023-02-28" });
});

test("rolling periods, completed quarters and amount previews use calendar and user-facing units", () => {
  assert.deepEqual(parse("last 3 months"), { dateFrom: "2026-09-15", dateTo: "2026-12-14" });
  assert.deepEqual(parse("last quarter"), { dateFrom: "2026-07-01", dateTo: "2026-09-30" });
  assert.deepEqual(parse("this quarter"), { dateFrom: "2026-10-01", dateTo: "2026-12-14" });
  const result = interpretSearch("spending over $100", categories, now);
  assert.ok("preview" in result);
  assert.ok(result.preview.includes("Paid > 100 (base)"));
});

test("unsupported exclusions and invalid ranges fail closed; direct destinations are fixed", () => {
  for (const q of ["spending excluding unknown", "2026-02-30", "between $100 and $20"]) {
    assert.ok("error" in interpretSearch(q, categories, now));
  }
  assert.equal(readSearchScope(new URLSearchParams("countryIso=SG")), null);
  assert.equal(readSearchScope(new URLSearchParams("editionSearch=1&compare=year")), null);
  assert.deepEqual(interpretSearch("open cashflow", categories, now), { href: "/cashflow", preview: ["Cash flow"] });
  assert.equal(parse("https://example.com").search, "https://example.com");
});
