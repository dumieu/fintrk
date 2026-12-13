import assert from "node:assert/strict";
import { test } from "node:test";

import { buildMonthPace, buildPacePlan, describePace, type PaceTxn } from "./month-pace";

const MONTH = "2026-06";
const pad = (n: number) => String(n).padStart(2, "0");

function monthKey(back: number): string {
  const d = new Date(Date.UTC(2026, 5 - back, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

function txn(month: string, day: number, amount: number, category: string, merchant: string, extra: Partial<PaceTxn> = {}): PaceTxn {
  return {
    date: `${month}-${pad(day)}`,
    amount,
    category,
    subcategory: category,
    merchant,
    accountId: "card",
    recurring: false,
    kind: "discretionary",
    ...extra,
  };
}

/** A household: groceries every other day, rent on the 1st, power around the 20th. */
function household(options: { months?: number; throughDay?: number; grocery?: number; school?: number[] } = {}): PaceTxn[] {
  const months = options.months ?? 12;
  const out: PaceTxn[] = [];
  for (let back = months; back >= 0; back--) {
    const key = monthKey(back);
    const current = back === 0;
    const last = current ? (options.throughDay ?? 28) : 28;
    for (let day = 2; day <= last; day += 2) {
      const wobble = ((back * 7 + day * 3) % 11) - 5;
      out.push(txn(key, day, (current ? (options.grocery ?? 100) : 100) + wobble, "Groceries", `Market ${day % 3}`, { kind: "semi-discretionary" }));
    }
    if (last >= 1) out.push(txn(key, 1, 2000, "Housing", "Landlord", { kind: "non-discretionary", accountId: "bank" }));
    if (last >= 20) out.push(txn(key, 20, 150 + (back % 3) * 5, "Utilities", "Power Co", { kind: "non-discretionary", accountId: "bank" }));
    if (options.school?.includes(back) && last >= 5) {
      out.push(txn(key, 5, 9000, "Education", "Academy", { kind: "non-discretionary", accountId: "bank" }));
    }
  }
  return out;
}

const accounts = (day: number | null, bankDay: number | null = day) => [
  { id: "card", name: "Card", coveredThrough: day ? `${MONTH}-${pad(day)}` : null },
  { id: "bank", name: "Bank", coveredThrough: bankDay ? `${MONTH}-${pad(bankDay)}` : null },
];

test("a steady month projects to a usual month and reads as on pace", () => {
  const pace = buildMonthPace({ month: MONTH, txns: household({ throughDay: 14 }), accounts: accounts(14) });
  assert.equal(pace.asOfDay, 14);
  assert.equal(pace.daysLeft, 16);
  assert.equal(pace.pace.status, "normal");
  /* 14 groceries at ~100, rent 2000, power ~155. */
  assert.ok(Math.abs(pace.projection.value - 3555) < 150, `projection ${pace.projection.value}`);
  assert.ok(pace.projection.low <= pace.projection.value && pace.projection.value <= pace.projection.high);
  assert.ok(pace.projection.low >= pace.spent.total);
});

test("rent and power are bills: paid, and still due", () => {
  const pace = buildMonthPace({ month: MONTH, txns: household({ throughDay: 14 }), accounts: accounts(14) });
  const rent = pace.bills.find((b) => b.name === "Landlord");
  const power = pace.bills.find((b) => b.name === "Power Co");
  assert.equal(rent?.status, "paid");
  assert.equal(power?.status, "due");
  assert.ok(Math.abs(pace.projection.billsDue - (power?.amount ?? 0)) < 1);
  /* The monthly grocery run is not a bill. */
  assert.ok(!pace.bills.some((b) => b.category === "Groceries"));
  /* Rent paid on the 1st is not "ahead of pace". */
  assert.equal(pace.categories.find((c) => c.name === "Housing")?.status, "normal");
});

test("a bill that does not show up turns late, then drops out of a closed month", () => {
  const txns = household({ throughDay: 28 }).filter((t) => !(t.date.startsWith(MONTH) && t.merchant === "Power Co"));
  const open = buildMonthPace({ month: MONTH, txns, accounts: accounts(28) });
  assert.equal(open.bills.find((b) => b.name === "Power Co")?.status, "late");
  const closed = buildMonthPace({ month: MONTH, txns, accounts: accounts(30) });
  assert.equal(closed.bills.find((b) => b.name === "Power Co")?.status, "missed");
  assert.equal(closed.projection.value, closed.spent.total);
});

test("a school term is counted once and never run-rated", () => {
  const txns = household({ throughDay: 6, school: [0, 4, 8, 12] });
  const pace = buildMonthPace({ month: MONTH, txns, accounts: accounts(6) });
  assert.equal(pace.spent.oneoffs, 9000);
  assert.equal(pace.oneoffs.seen[0]?.subcategory, "Education");
  assert.equal(pace.oneoffs.seen[0]?.cadence?.label, "Every 4 months");
  assert.equal(pace.oneoffs.seen[0]?.expected, true);
  /* Usual month plus the term, not the term times five. */
  assert.ok(Math.abs(pace.projection.value - (3555 + 9000)) < 200, `projection ${pace.projection.value}`);
  assert.equal(pace.pace.status, "normal");
  const education = pace.categories.find((c) => c.name === "Education");
  assert.equal(education?.status, "normal");
  assert.equal(education?.cadence.type, "cycle");
});

test("a term that is due is expected before it lands, and not when it is not due", () => {
  const due = buildMonthPace({ month: MONTH, txns: household({ throughDay: 3, school: [4, 8, 12] }), accounts: accounts(3) });
  assert.equal(due.oneoffs.expected[0]?.subcategory, "Education");
  assert.ok(due.projection.oneoffsExpected >= 9000);

  const notDue = buildMonthPace({ month: MONTH, txns: household({ throughDay: 3, school: [2, 6, 10] }), accounts: accounts(3) });
  assert.equal(notDue.projection.oneoffsExpected, 0);
  assert.ok(!notDue.oneoffs.expected.some((w) => w.subcategory === "Education"));
});

test("spending faster than usual reads hot and lifts the projection", () => {
  const pace = buildMonthPace({ month: MONTH, txns: household({ throughDay: 14, grocery: 190 }), accounts: accounts(14) });
  assert.equal(pace.pace.status, "hot");
  const groceries = pace.categories.find((c) => c.name === "Groceries");
  assert.equal(groceries?.status, "hot");
  assert.ok((groceries?.delta ?? 0) > 500);
  const said = describePace(pace, "$");
  assert.equal(said.verdict.tone, "warn");
  assert.ok(said.insights.some((i) => i.id === "hot-Groceries"));
  for (const i of said.insights) assert.ok(!`${i.title}${i.body}`.includes("\u2014"));
});

test("an account loaded to an earlier day is compared at its own day", () => {
  /* Card through the 14th, bank only through the 1st. */
  const txns = household({ throughDay: 14 });
  const pace = buildMonthPace({ month: MONTH, txns, accounts: accounts(14, 1) });
  assert.equal(pace.asOfDay, 14);
  assert.equal(pace.completeThroughDay, 1);
  assert.equal(pace.accounts.find((a) => a.id === "bank")?.status, "behind");
  assert.equal(pace.pace.status, "normal");
  /* Power is on the bank account and still counted as due. */
  assert.equal(pace.bills.find((b) => b.name === "Power Co")?.status, "due");
});

test("an account with nothing loaded keeps its usual share in the projection", () => {
  const txns = household({ throughDay: 14 }).filter((t) => !(t.date.startsWith(MONTH) && t.accountId === "bank"));
  const pace = buildMonthPace({ month: MONTH, txns, accounts: accounts(14, null) });
  assert.equal(pace.accounts.find((a) => a.id === "bank")?.status, "missing");
  assert.ok(Math.abs(pace.projection.value - 3555) < 200, `projection ${pace.projection.value}`);
  assert.ok(describePace(pace, "$").insights.some((i) => i.id === "coverage-missing"));
});

test("a month with nothing loaded yet shows a usual month", () => {
  const txns = household({ throughDay: 0 });
  const pace = buildMonthPace({ month: MONTH, txns, accounts: accounts(null) });
  assert.equal(pace.asOfDay, 0);
  assert.equal(pace.spent.total, 0);
  assert.ok(Math.abs(pace.projection.value - 3555) < 150, `projection ${pace.projection.value}`);
  assert.equal(describePace(pace, "$").verdict.title, "Not started");
});

test("with no history the month's own run-rate is all there is", () => {
  const txns = household({ months: 0, throughDay: 10 });
  const pace = buildMonthPace({ month: MONTH, txns, accounts: accounts(10) });
  assert.equal(pace.historyMonths, 0);
  assert.equal(pace.confidence, "low");
  assert.ok(pace.projection.value > pace.spent.total);
  assert.equal(pace.pace.status, "normal");
});

test("the daily figure lands the month on the target", () => {
  const pace = buildMonthPace({ month: MONTH, txns: household({ throughDay: 14 }), accounts: accounts(14) });
  const plan = buildPacePlan(pace, 4000);
  assert.equal(plan.source, "target");
  assert.equal(plan.daysLeft, 16);
  const landed = pace.spent.total + pace.projection.billsDue + (plan.perDay ?? 0) * 16;
  assert.ok(Math.abs(landed - 4000) < 1);
  assert.equal(plan.status, "ok");
  assert.equal(buildPacePlan(pace, 1000).status, "over");
  assert.equal(buildPacePlan(pace, null).source, "usual");
});

test("loading the same statement again changes nothing, loading more only adds", () => {
  const first = household({ throughDay: 10 });
  const a = buildMonthPace({ month: MONTH, txns: first, accounts: accounts(10) });
  const b = buildMonthPace({ month: MONTH, txns: [...first], accounts: accounts(10) });
  assert.deepEqual(a, b);
  const later = buildMonthPace({ month: MONTH, txns: household({ throughDay: 16 }), accounts: accounts(16) });
  assert.ok(later.spent.total > a.spent.total);
  assert.ok(Math.abs(later.projection.value - a.projection.value) < 200);
});

test("the cumulative curve ends on the projection", () => {
  const pace = buildMonthPace({ month: MONTH, txns: household({ throughDay: 14 }), accounts: accounts(14) });
  const end = pace.series.projected[pace.daysInMonth - 1];
  const core = pace.projection.value - pace.spent.oneoffs - pace.projection.oneoffsExpected;
  assert.ok(end != null && Math.abs(end - core) < 1, `curve ${end} core ${core}`);
  assert.equal(pace.series.actual[13] != null, true);
  assert.equal(pace.series.actual[14], null);
});
