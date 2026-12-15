import assert from "node:assert/strict";
import test from "node:test";
import { detectFindings } from "./signals";
import type { Entry } from "./types";

const month = "2026-06";
function entry(id: string, date: string, amount: number, changes: Partial<Entry> = {}): Entry {
  return {
    id, date, amount, merchant: "Cafe", category: "Dining", subcategory: "Restaurants",
    country: null, recurring: false, accountId: "card", labels: [], fxFee: null, note: null, ...changes,
  };
}
const findings = (rows: Entry[]) => detectFindings(rows, month, "USD");
const leaks = (rows: Entry[]) => findings(rows).filter(f => f.kind === "leak");
function bills(merchant: string, amounts: number[], accountId = "card") {
  return amounts.map((amount, i) => entry(`${merchant}-${accountId}-${i}`, `2026-0${7 - amounts.length + i}-08`, amount, {
    merchant, category: "Household", subcategory: "Subscriptions", recurring: true, accountId,
  }));
}

test("net spike credits refunds and attributes the change, not the largest merchant", () => {
  const rows = [
    ...bills("Old", [200, 200, 200]), ...bills("New", [10, 10, 130]),
    entry("refund", "2026-06-09", -20, { merchant: "NEW", category: "Household" }),
  ];
  const [spike, ...history] = findings(rows);
  assert.equal(spike.kind, "detective");
  assert.equal(spike.category, "Household");
  assert.equal(spike.amount, 100);
  assert.match(spike.detail, /New \+\$100/);
  assert.doesNotMatch(spike.detail, /Old/);
  assert.deepEqual(spike.series, [210, 210, 310]);
  assert.ok(spike.ids.includes("refund"));
  assert.deepEqual(history.map(f => f.month).sort(), ["2026-04", "2026-05"]);
  assert.ok(!history.some(f => f.ids.includes("refund")));
});

test("no invented baseline across missing statements or out-of-window dates", () => {
  const rows = [entry("old", "2025-03-31", 500), entry("a", "2026-04-30", 10),
    entry("b", "2026-06-02", 300), entry("future", "2026-07-01", 900)];
  const current = findings(rows).find(f => f.month === month)!;
  assert.deepEqual(current.series, [300]);
  assert.deepEqual(current.ids, ["b"]);
  assert.match(current.title, /led/);
  assert.deepEqual(findings([]), []);
  assert.deepEqual(findings(rows.slice(0, 2)), []);
  assert.deepEqual(findings([entry("credit", "2026-06-05", -10)]), []);
});

test("recent stable monthly bills support a price step, not a missing, variable or doubled bill", () => {
  for (const amounts of [[10, 10, 12.5], [10, 10, 12.5, 12.5]]) {
    const [rise] = leaks(bills("Stream", amounts));
    assert.equal(rise.amount, 2.5);
    assert.match(rise.detail, /\$30 more a year if it holds/);
    assert.deepEqual(rise.series, amounts);
  }
  assert.deepEqual(leaks(bills("Stream", [9, 12, 14])), []);
  assert.deepEqual(leaks([...bills("Stream", [10, 10, 15]), ...bills("Stream", [10])]), []);
  assert.deepEqual(leaks([...bills("Stream", [10, 10, 15, 15]).slice(0, 3), entry("new", "2026-06-01", 10)]), []);
  assert.deepEqual(leaks(bills("Stream", [10, 10, 12, 12, 12])), []);
});

test("overlap needs two active cycles in a specific family or cross-account double billing", () => {
  const video = bills("Netflix", [15, 15]);
  const [overlap] = leaks([...video, ...bills("Disney+", [12, 12])]);
  assert.equal(overlap.amount, 27);
  assert.match(overlap.title, /Possible overlap/);
  assert.equal(overlap.ids.length, 4);
  assert.deepEqual(leaks([...video, ...bills("Spotify", [11, 11]), ...bills("Hulu", [10])]), []);
  assert.deepEqual(leaks([...bills("Plan A", [3, 3]), ...bills("Plan B", [4, 4])]), []);
  const [duplicate] = leaks([...video, ...bills("NETFLIX", [15, 15], "second")]);
  assert.match(duplicate.title, /2 accounts/);
});

test("unusual bank charges exclude reversed fees and unrelated education fees", () => {
  const history = bills("Cafe", [10, 10, 10]);
  const fee = entry("late", "2026-06-13", 50, { merchant: "Late payment fee" });
  const school = entry("school", "2026-06-15", 380, { merchant: "Education fees" });
  assert.deepEqual(leaks([...history, fee, school])[0].ids, ["late"]);
  assert.deepEqual(leaks([...history, fee, school, { ...fee, id: "refund", amount: -50 }]), []);
});

test("FX sums positive estimates only, in primary currency", () => {
  const rows = [entry("p", "2026-05-01", 90, { fxFee: 2.14 }), entry("a", "2026-06-01", 100, { fxFee: 3.21 }),
    entry("b", "2026-06-02", 10, { fxFee: 0.5 }), entry("c", "2026-06-03", -10, { fxFee: 1 })];
  const fx = detectFindings(rows, month, "SGD").find(f => f.kind === "leak")!;
  assert.deepEqual(fx.series, [2.14, 3.71]);
  assert.equal(fx.amount, 3.71);
  assert.match(fx.title, /SGD.*estimated FX fees/);
  assert.deepEqual(fx.ids, ["a", "b"]);
});

test("refund follow-up requires explicit, unresolved note aged at least two weeks", () => {
  const charge = entry("a", "2026-06-16", 120, { note: "Awaiting a refund" });
  const [refund] = leaks([charge]);
  assert.match(refund.detail, /14 days/);
  assert.deepEqual(refund.ids, ["a"]);
  for (const note of [null, "return", "refund policy", "No refund expected", "Refund pending?", "refund received", "refund expected but denied"]) {
    assert.deepEqual(leaks([{ ...charge, note, labels: ["refund expected"] }]), []);
  }
  assert.deepEqual(leaks([{ ...charge, date: "2026-06-17" }]), []);
  assert.deepEqual(leaks([charge, entry("later", "2026-06-24", -120, { merchant: " CAFE ", accountId: "other" })]), []);
  assert.deepEqual(leaks([charge, entry("0", charge.date, -120)]), []);
  assert.equal(leaks([charge, entry("earlier", "2026-06-01", -120)]).length, 1);
});

function habits(counts: number[], amount = 10) {
  return counts.flatMap((count, i) => Array.from({ length: count }, (_, j) =>
    entry(`${i}-${j}`, `2026-0${i + 1}-0${j + 1}`, i < 3 ? 10 : amount)));
}
test("drift separates frequency from ticket size and requires sustained growth", () => {
  const drift = (rows: Entry[]) => findings(rows).find(f => f.kind === "drift");
  const visits = drift(habits([3, 3, 3, 6, 6, 6]))!;
  assert.match(visits.title, /frequent/);
  assert.match(visits.detail, /9 to 18 purchases/);
  assert.equal(visits.amount, 30);
  const ticket = drift(habits([3, 3, 3, 3, 3, 3], 20))!;
  assert.match(ticket.title, /larger/);
  assert.deepEqual(ticket.series, [30, 30, 30, 60, 60, 60]);
  assert.equal(drift(habits([3, 3, 3, 3, 3, 9])), undefined);
  assert.equal(drift(habits([3, 3, 3, 0, 6, 6])), undefined);
  assert.equal(drift(habits([3, 3, 3, 6, 6, 6]).map(r => ({ ...r, recurring: true }))), undefined);
});

test("events connect relevant charges across accounts and month boundaries", () => {
  for (const [anchor, support, label] of [
    ["Airlines", "Hotel", "trip"], ["Movers", "IKEA", "move"], ["Contractor", "Hardware", "renovation"],
  ]) {
    const rows = [entry("a", "2026-05-30", 700, { merchant: anchor }),
      entry("b", "2026-06-03", 300, { merchant: support, accountId: "bank" }),
      entry("unrelated", "2026-06-02", 90), entry("late", "2026-06-29", 100, { merchant: support })];
    const event = findings(rows).find(f => f.kind === "event")!;
    assert.equal(event.month, month);
    assert.match(event.title, new RegExp(label));
    assert.match(event.detail, /2 accounts/);
    assert.deepEqual(event.ids, ["a", "b"]);
    assert.equal(event.amount, 1000);
  }
});

test("foreign merchant alone is not a trip; multiple local purchases support a possible trip", () => {
  const rows = habits([3, 3]).map(r => ({ ...r, country: "SG" }));
  rows.push({ ...entry("train", "2026-06-01", 60, { merchant: "Train", category: "Transport" }), country: "JP" });
  assert.equal(findings(rows).some(f => f.kind === "event"), false);
  rows.push({ ...entry("dinner", "2026-06-02", 40), country: "JP" }, { ...entry("lunch", "2026-06-03", 20), country: "JP" });
  assert.match(findings(rows).find(f => f.kind === "event")!.title, /Possible trip in JP/);
});

test("exceptional purchase uses prior history and excludes reversals", () => {
  const rows = [...habits([3, 3, 3]), entry("pc", "2026-06-03", 1800, { category: "Shopping", merchant: "Tech store" })];
  const event = findings(rows).find(f => f.kind === "event")!;
  assert.match(event.title, /Exceptional/);
  assert.equal(event.amount, 1800);
  assert.deepEqual(findings([...rows, { ...rows.at(-1)!, date: "2026-06-15", amount: -1800, id: "refund" }]).filter(f => f.kind === "event"), []);
});

test("stable output under input permutation, bounded evidence and preserved historical explanations", () => {
  const rows = [...Array.from({ length: 70 }, (_, i) => entry(`item-${i}`, "2026-06-01", 100 + i, { note: "Refund expected" })),
    ...Array.from({ length: 14 }, (_, i) => entry(`history-${i}`, new Date(Date.UTC(2026, 4 - i, 1)).toISOString().slice(0, 10), 50))];
  const before = structuredClone(rows);
  const result = findings(rows);
  assert.deepEqual(rows, before);
  assert.deepEqual(result, findings(rows.reverse()));
  assert.equal(result.length, 50);
  assert.equal(new Set(result.map(f => f.id)).size, result.length);
  assert.equal(new Set(result.map(f => f.month)).size, 15);
  assert.ok(result.every(f => f.ids.length > 0 && f.ids.length <= 40 && f.series.every(Number.isFinite)));
  // The $9,365 net jump outweighs any individual $100-$169 refund check.
  assert.equal(result[0].kind, "detective");
  assert.equal(result[0].amount, 9365);
  assert.equal(result[0].ids.length, 40);
  assert.equal(result[1].kind, "leak");
  assert.equal(result[1].amount, 169);
});
