import assert from "node:assert/strict";
import test from "node:test";
import {
  biggestSubcategoryShare,
  buildSeries,
  categoryYearStats,
  formatMoneyWhole,
  trailingAllSpendMonthlyAverage,
  trailingMonthlyAverage,
  compareWindows,
  defaultFocus,
  detectSpikes,
  periodKeyRange,
  project,
  rollingMean,
  type RawPeriod,
} from "./spend-signals";

function monthKey(i: number): string {
  const y = 2023 + Math.floor(i / 12);
  const m = (i % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

/** 30 full months of rent 2000 and food 1000, read on a day well after the last one. */
function steady(overrides: Record<number, Partial<Record<"Rent" | "Food", number>>> = {}): RawPeriod[] {
  return Array.from({ length: 30 }, (_, i) => {
    const rent = overrides[i]?.Rent ?? 2000;
    const food = overrides[i]?.Food ?? 1000;
    return {
      month: monthKey(i),
      total: rent + food,
      segments: [
        { name: "Rent", color: "#111111", amount: rent, count: 1 },
        { name: "Food", color: "#222222", amount: food, count: 10 },
      ],
    };
  });
}

const LATER = new Date(2026, 0, 15);

test("period keys resolve to their calendar range", () => {
  assert.deepEqual(periodKeyRange("2024-02"), { dateFrom: "2024-02-01", dateTo: "2024-02-29" });
  assert.deepEqual(periodKeyRange("2025-Q3"), { dateFrom: "2025-07-01", dateTo: "2025-09-30" });
  assert.deepEqual(periodKeyRange("2025"), { dateFrom: "2025-01-01", dateTo: "2025-12-31" });
  assert.deepEqual(periodKeyRange("2025-06-12"), { dateFrom: "2025-06-12", dateTo: "2025-06-12" });
});

test("missing months are filled with zero so indexes stay contiguous", () => {
  const periods = steady().filter((p) => p.month !== "2023-05");
  const s = buildSeries({ periods, granularity: "month", today: LATER });
  assert.equal(s.keys.length, 30);
  const gap = s.keys.indexOf("2023-05");
  assert.equal(s.totals[gap], 0);
  assert.equal(s.partialLast, false);
});

test("the largest layer sits at the bottom of the stack", () => {
  const s = buildSeries({ periods: steady(), granularity: "month", today: LATER });
  assert.deepEqual(s.layers.map((l) => l.name), ["Rent", "Food"]);
});

test("a shared span lines a sparse series up with the main one", () => {
  const main = buildSeries({ periods: steady(), granularity: "month", today: LATER });
  const sparse = buildSeries({
    periods: steady().slice(10, 12),
    granularity: "month",
    spanFrom: main.keys[0],
    spanTo: main.keys[main.keys.length - 1],
    today: LATER,
  });
  assert.deepEqual(sparse.keys, main.keys);
  assert.equal(sparse.totals[10], 3000);
  assert.equal(sparse.totals[0], 0);
});

test("quarters and years add their months up", () => {
  const q = buildSeries({ periods: steady(), granularity: "quarter", today: LATER });
  assert.equal(q.keys[0], "2023-Q1");
  assert.equal(q.totals[0], 9000);
  const y = buildSeries({ periods: steady(), granularity: "year", today: LATER });
  assert.deepEqual(y.keys, ["2023", "2024", "2025"]);
  assert.equal(y.totals[0], 36000);
  assert.equal(y.totals[2], 18000);
});

test("a month still in progress is flagged partial and left out of the default focus", () => {
  const s = buildSeries({
    periods: steady(),
    granularity: "month",
    latestPostedDate: "2025-06-12",
    today: new Date(2025, 5, 13),
  });
  assert.equal(s.partialLast, true);
  const focus = defaultFocus(s);
  assert.equal(focus.to, s.keys.length - 1);
  assert.equal(focus.to - focus.from, 12);
});

test("window comparison reports the change and ranks what moved", () => {
  const overrides: Record<number, Partial<Record<"Rent" | "Food", number>>> = {};
  for (let i = 18; i < 30; i++) overrides[i] = { Food: 1500 };
  const s = buildSeries({ periods: steady(overrides), granularity: "month", today: LATER });
  const cmp = compareWindows(s, { from: 18, to: 30 }, new Set());
  assert.equal(cmp.total, 42000);
  assert.equal(cmp.priorTotal, 36000);
  assert.equal(cmp.delta, 6000);
  assert.equal(cmp.movers[0].name, "Food");
  assert.equal(cmp.movers[0].delta, 6000);
});

test("hidden layers drop out of the totals", () => {
  const s = buildSeries({ periods: steady(), granularity: "month", today: LATER });
  const cmp = compareWindows(s, { from: 18, to: 30 }, new Set(["Rent"]));
  assert.equal(cmp.total, 12000);
});

test("one layer far above its own history is a spike, a steady one is not", () => {
  const s = buildSeries({ periods: steady({ 20: { Food: 6000 } }), granularity: "month", today: LATER });
  const spikes = detectSpikes(s);
  assert.equal(spikes.length, 1);
  assert.equal(spikes[0].name, "Food");
  assert.equal(spikes[0].key, monthKey(20));
  assert.equal(spikes[0].excess, 5000);
  assert.equal(detectSpikes(buildSeries({ periods: steady(), granularity: "month", today: LATER })).length, 0);
});

test("a flat history projects the same level for the next month", () => {
  const s = buildSeries({ periods: steady(), granularity: "month", today: LATER });
  const p = project(s);
  assert.ok(p);
  assert.equal(p.completesPartial, false);
  assert.equal(p.key, "2025-07");
  assert.ok(Math.abs(p.value - 3000) < 1);
});

test("a highlighted category reports the last 12 months, the average and the peak month", () => {
  const rows = steady();
  const stats = categoryYearStats(rows, "Food");
  assert.ok(stats);
  assert.equal(stats.months, 12);
  assert.equal(stats.total, 12000);
  assert.equal(stats.avg, 1000);
  assert.equal(stats.max, 1000);
  assert.equal(stats.ofAll, 12000 / 36000);
  const bumped = steady({ 29: { Food: 4000 } });
  const peak = categoryYearStats(bumped, "Food");
  assert.equal(peak?.max, 4000);
  assert.equal(peak?.total, 15000);
  assert.equal(categoryYearStats([], "Food"), null);
});

test("the trailing monthly average is the last 12 months, with no leftover cents", () => {
  const values = Array.from({ length: 14 }, (_, i) => (i + 1) * 100);
  assert.equal(trailingMonthlyAverage(values, 13, "month"), 850);
  assert.equal(trailingMonthlyAverage(values, 2, "month"), 200);
  assert.equal(formatMoneyWhole(9516.6, "$"), "$9,517");
  assert.equal(formatMoneyWhole(569.2, "$"), "$569");
});

test("the all-category monthly average skips the open month and categories missing from one month", () => {
  const food = [100, 100, 100];
  const rent = [0, 50, 0];
  assert.equal(trailingAllSpendMonthlyAverage([food, rent], "month", true), 125);
  assert.equal(trailingAllSpendMonthlyAverage([food, rent], "month", false), 350 / 3);
});

test("the biggest subcategory is its share of the category", () => {
  const rows = [
    { month: "2026-01", segments: [{ name: "Groceries", amount: 70 }, { name: "Apparel", amount: 30 }] },
    { month: "2026-02", segments: [{ name: "Groceries", amount: 30 }, { name: "Apparel", amount: 10 }] },
  ];
  assert.deepEqual(biggestSubcategoryShare(rows, "Shopping"), { name: "Groceries", share: 100 / 140 });
  assert.equal(
    biggestSubcategoryShare([{ month: "2026-01", segments: [{ name: "Shopping", amount: 40 }] }], "Shopping"),
    null,
  );
});

test("rolling mean waits for enough periods and skips gaps", () => {
  assert.deepEqual(rollingMean([1, 2, 3, 4], 2, 2), [null, 1.5, 2.5, 3.5]);
  assert.deepEqual(rollingMean([2, null, 4], 3, 2), [null, null, 3]);
});
