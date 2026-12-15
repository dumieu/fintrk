import assert from "node:assert/strict";
import test from "node:test";
import { applyEditorial, buildBrief, editorialInput, paceFinding, priorityFinding } from "./brief";
import { canIssue, nextIssue, operatorEditionWindow } from "./cadence";
import { buildMonthPace } from "../analytics/month-pace";
import type { Entry, Priority } from "./types";

const time = (date: string) => Date.parse(`${date}T12:00:00Z`);

test("both a new billing window and a full month must pass, even after a short cycle", () => {
  const w = { start: time("2026-02-01"), end: time("2026-03-01") };
  assert.equal(canIssue(null, null, w.start), false);
  assert.equal(canIssue(w, null, w.start - 1), false);
  assert.equal(canIssue(w, null, w.end), false);
  assert.equal(canIssue(w, null, w.start), true);
  assert.equal(canIssue(w, time("2026-01-31"), w.start), false);
  assert.equal(canIssue(w, time("2026-01-31"), time("2026-02-28")), true);
  assert.equal(canIssue({ ...w, end: time("2026-03-03") }, w.start, w.end), false);
  assert.equal(nextIssue(time("2028-01-31")), time("2028-02-29"));
  assert.equal(nextIssue(time("2026-12-14")), time("2027-01-14"));
});

test("the operator window stays open for the current UTC month and refreshes once", () => {
  const now = Date.parse("2026-12-15T02:30:00Z");
  const window = operatorEditionWindow(now);
  assert.deepEqual(window, {
    start: Date.parse("2026-12-01T00:00:00Z"),
    end: Date.parse("2027-01-01T00:00:00Z"),
  });
  assert.equal(canIssue(window, null, now), true);
  assert.equal(canIssue(window, Date.parse("2026-12-02T00:00:00Z"), now), false);
  assert.equal(canIssue(window, Date.parse("2026-11-15T02:30:00Z"), now), true);
  const yearEnd = Date.parse("2026-12-31T23:59:59Z");
  assert.equal(operatorEditionWindow(yearEnd).end, Date.parse("2027-01-01T00:00:00Z"));
  assert.equal(canIssue(operatorEditionWindow(yearEnd), null, yearEnd), true);
});

function entry(id: string, month: string, amount: number, category = "Dining"): Entry {
  return { id, date: `${month}-07`, amount, category, subcategory: category, accountId: "card",
    merchant: "Shop", country: null, recurring: false, note: null, labels: [], fxFee: null };
}

const priority: Priority = { category: "Dining", currency: "USD", month: "2026-09", target: 250, baseline: 350 };
const entries = [entry("1", "2026-09", 350), entry("2", "2026-10", 280), entry("3", "2026-10", -40),
  entry("4", "2026-10", 100, "Travel"), entry("5", "2026-11", 9000)];
const edition = buildBrief({ entries, month: "2026-10", currency: "USD", income: 550, findings: [], priority,
  pace: null, target: null, created: time("2026-11-14") });

test("the report nets refunds, distinguishes missing months and explains offsets", () => {
  assert.equal(edition.spend, 340);
  assert.equal(edition.history[0].spend, null);
  assert.equal(edition.categories[0].amount, 240);
  const offset = edition.findings.find(f => f.id === "offset")!;
  assert.match(offset.title, /-\$110/);
  assert.match(offset.detail, /\+\$100.*-\$10/);
  assert.equal(edition.findings.flatMap(f => f.ids).includes("5"), false);
});

test("purchase previews exclude recurring and credited merchants without changing spend", () => {
  const rows = [
    { ...entry("rent", "2026-10", 1600), recurring: true, merchant: "Rent" },
    entry("b", "2026-10", 900),
    { ...entry("refund", "2026-10", -900), merchant: " SHOP " },
    { ...entry("c", "2026-10", 250, "Travel"), merchant: "Airline" },
    { ...entry("d", "2026-10", 150, "Travel"), merchant: "Hotel" },
  ];
  const report = buildBrief({ ...edition, entries: rows, priority: null, pace: null, target: null });
  const current = report.history.at(-1)!;
  assert.deepEqual(current.largest, { name: "Airline", amount: 250 });
  assert.equal(current.spend, 2000);
  assert.match(current.highlights.find(h => h.category === "Travel")!.text, /Airline.*63%/);
});

test("follow up only on confirmed priorities and recorded periods", () => {
  assert.equal(priorityFinding(priority, "2026-09", entries), null);
  assert.equal(priorityFinding(priority, "2026-12", entries), null);
  assert.equal(edition.leads[0], "priority");
  assert.equal(edition.findings[0].amount, -10);
  assert.match(edition.findings[0].detail, /\$110 less/);
  const followUp = priorityFinding(priority, "2027-01", [...entries.slice(0, 4), entry("6", "2027-01", 250)])!;
  assert.match(followUp.title, /on target/);
  assert.match(followUp.detail, /2 months.*\$210 less/);
});

test("the model receives aggregate trends and fixed themes only", () => {
  const payload = editorialInput(edition);
  assert.equal(payload[0].theme, "gap to confirmed category limit");
  assert.doesNotMatch(JSON.stringify(payload), /Shop|Dining|Travel|2026|ids|title|detail/);
});

test("editorial picks cannot override facts or add links, arbitrary cards, or dollar figures", () => {
  const edited = applyEditorial(edition, JSON.stringify({ picks: [
    { index: 9999, question: "Which one?" }, { index: 2, question: "What changed behind the total?" },
    { index: 0, question: "Spend $500 instead?" }, { index: 1, question: "Open https://example.org?" },
  ] }));
  assert.deepEqual(edited.questions, { offset: "What changed behind the total?" });
  assert.equal(edited.findings, edition.findings);
  assert.equal(edited.leads[0], "priority");
  assert.equal(edited.leads[1], "offset");
});

test("pace advice does not promise daily headroom after commitments exhaust a target", () => {
  const pace = buildMonthPace({ month: "2026-11",
    accounts: [{ id: "card", name: "Card", coveredThrough: "2026-11-10" }],
    txns: [...entries, entry("6", "2026-08", 100)].map(e => ({ ...e, kind: "discretionary" as const })),
  });
  const card = paceFinding(pace, 2000, "USD", entries)!;
  assert.match(card.action, /exceed/);
  assert.doesNotMatch(card.action, /\/day/);
  assert.deepEqual(card.ids, ["5"]);
});
