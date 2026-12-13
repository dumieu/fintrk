import test from "node:test";
import assert from "node:assert/strict";

import { analyzeGrid, readGridRows, readRate } from "./grid";
import { isPendingStatus, resolveInterim } from "./interim";
import { reconcileLines, type LedgerLine } from "./reconcile";
import { describeImport, type IngestSummary } from "./summary";
import { buildDedupeSignature } from "../txn-dedupe";

// ─── how far a month-to-date file reaches ────────────────────────────────────

test("interim: rows in the month it was uploaded in mean the month is still open", () => {
  const r = resolveInterim({
    rowDates: ["2026-12-02", "2026-12-09", "2026-12-11"],
    printedEnd: null,
    printedAsOf: null,
    flagged: false,
    uploadedOn: "2026-12-13",
  });
  assert.equal(r.interim, true);
  /* Loaded two days after its last row: quiet days are covered days. */
  assert.equal(r.asOf, "2026-12-12");
});

test("interim: a printed as-of date wins, and a period that ends in the future is cut to the upload", () => {
  const printed = resolveInterim({
    rowDates: ["2026-12-02", "2026-12-06"],
    printedEnd: "2026-12-31",
    printedAsOf: "2026-12-10",
    flagged: true,
    uploadedOn: "2026-12-13",
  });
  assert.deepEqual(printed, { interim: true, asOf: "2026-12-10" });

  const future = resolveInterim({
    rowDates: ["2026-12-02", "2026-12-12"],
    printedEnd: "2026-12-31",
    printedAsOf: null,
    flagged: false,
    uploadedOn: "2026-12-13",
  });
  assert.equal(future.interim, true);
  assert.equal(future.asOf, "2026-12-12");
});

test("interim: a closed statement loaded later keeps its own end", () => {
  const r = resolveInterim({
    rowDates: ["2026-11-03", "2026-11-28"],
    printedEnd: "2026-11-30",
    printedAsOf: null,
    flagged: false,
    uploadedOn: "2026-12-13",
  });
  assert.deepEqual(r, { interim: false, asOf: "2026-11-30" });
});

test("interim: an old month-to-date file never claims days it cannot have seen", () => {
  const r = resolveInterim({
    rowDates: ["2026-12-01", "2026-12-03"],
    printedEnd: null,
    printedAsOf: null,
    flagged: true,
    uploadedOn: "2026-12-20",
  });
  assert.equal(r.interim, true);
  assert.equal(r.asOf, "2026-12-03");
});

test("interim: a card cycle that closed earlier this month reaches to its closing day", () => {
  const r = resolveInterim({
    rowDates: ["2026-11-08", "2026-12-04"],
    printedEnd: "2026-12-05",
    printedAsOf: null,
    flagged: false,
    uploadedOn: "2026-12-20",
  });
  assert.equal(r.asOf, "2026-12-05");
});

// ─── pending lines ───────────────────────────────────────────────────────────

test("pending: only a status that says not posted", () => {
  for (const s of ["Pending", "PENDING", "Authorised", "authorized", "On hold", "Processing", "Not posted", "Uncleared"]) {
    assert.equal(isPendingStatus(s), true, s);
  }
  for (const s of ["Posted", "Cleared", "Settled", "Completed", "", "Debit", "TX", null, undefined]) {
    assert.equal(isPendingStatus(s), false, String(s));
  }
});

test("grid: pending rows are left out and counted, posted rows are all read", () => {
  const grid = [
    ["Date", "Description", "Amount", "Status"],
    ["12/12/2026", "GRAB RIDE", "-14.20", "Pending"],
    ["11/12/2026", "COLD STORAGE", "-82.40", "Posted"],
    ["09/12/2026", "NETFLIX.COM", "-19.98", "Posted"],
    ["08/12/2026", "SHELL STATION", "-60.00", "Authorised"],
  ];
  const analysis = analyzeGrid(grid, { fileName: "CC_TXN_History.csv" });
  assert.ok(analysis.mapping);
  assert.equal(analysis.mapping.status, 3);
  const read = readGridRows(grid, analysis.mapping);
  assert.equal(read.pending, 2);
  assert.equal(readRate(read), 1);
  assert.deepEqual(
    read.rows.map((r) => r.description),
    ["COLD STORAGE", "NETFLIX.COM"],
  );
});

test("grid: an export with no status column reads as before", () => {
  const grid = [
    ["Date", "Description", "Amount"],
    ["11/12/2026", "COLD STORAGE", "-82.40"],
    ["09/12/2026", "PENDING REVIEW BOOKS", "-19.98"],
  ];
  const analysis = analyzeGrid(grid);
  assert.ok(analysis.mapping);
  assert.equal(analysis.mapping.status ?? null, null);
  const read = readGridRows(grid, analysis.mapping);
  assert.equal(read.rows.length, 2);
  assert.equal(read.pending, 0);
});

// ─── the same statement, loaded again as it grows ────────────────────────────

type Line = { postedDate: string; amount: number; description: string; reference: string | null };

/** A tiny ledger that behaves like the real one: insert-only, deletions leave a tombstone. */
function makeLedger() {
  const rows: (LedgerLine & { category: string | null })[] = [];
  return {
    rows,
    load(file: Line[], categorize: (l: Line) => string): { added: number; already: number; deleted: number } {
      const result = reconcileLines({ incoming: file, ledger: rows });
      result.verdicts.forEach((verdict, i) => {
        if (verdict !== "new") return;
        const l = file[i]!;
        rows.push({
          postedDate: l.postedDate,
          amount: l.amount,
          description: l.description,
          dedupeSignature: buildDedupeSignature(l.postedDate, l.amount, l.description),
          occurrenceIndex: result.occurrenceIndices[i]!,
          tombstone: false,
          category: categorize(l),
        });
      });
      return { added: result.counts.fresh, already: result.counts.duplicate, deleted: result.counts.deleted };
    },
    live: () => rows.filter((r) => !r.tombstone),
  };
}

const line = (postedDate: string, amount: number, description: string): Line => ({ postedDate, amount, description, reference: null });

test("month to date: each load adds only what is new, and never touches what is there", () => {
  const ledger = makeLedger();
  let asked = 0;
  const categorize = () => {
    asked++;
    return "auto";
  };

  const day5 = [
    line("2026-12-01", -7800, "RENT DEC"),
    line("2026-12-02", -45.1, "NTUC FAIRPRICE"),
    line("2026-12-03", -5.5, "STARBUCKS RAFFLES"),
    line("2026-12-03", -5.5, "STARBUCKS RAFFLES"),
    line("2026-12-04", -99, "ANNUAL FEE"),
  ];
  assert.deepEqual(ledger.load(day5, categorize), { added: 5, already: 0, deleted: 0 });
  assert.equal(asked, 5);

  /* The user relabels one row and deletes another. */
  ledger.rows.find((r) => r.description === "NTUC FAIRPRICE")!.category = "Groceries (mine)";
  ledger.rows.find((r) => r.description === "ANNUAL FEE")!.tombstone = true;

  /* The same statement a week later: the old rows again, reordered, plus new ones. */
  const day12 = [
    line("2026-12-11", -120, "COLD STORAGE"),
    line("2026-12-09", -5.5, "STARBUCKS RAFFLES"),
    ...day5.slice().reverse(),
    line("2026-12-03", -5.5, "STARBUCKS RAFFLES"),
  ];
  asked = 0;
  assert.deepEqual(ledger.load(day12, categorize), { added: 3, already: 4, deleted: 1 });
  /* Only the three new rows were sorted. Nothing already in was looked at again. */
  assert.equal(asked, 3);
  assert.equal(ledger.rows.find((r) => r.description === "NTUC FAIRPRICE")!.category, "Groceries (mine)");
  assert.equal(ledger.live().some((r) => r.description === "ANNUAL FEE"), false);
  assert.equal(ledger.live().filter((r) => r.description === "STARBUCKS RAFFLES").length, 4);

  /* Loading the very same file again changes nothing. */
  asked = 0;
  assert.deepEqual(ledger.load(day12, categorize), { added: 0, already: 7, deleted: 1 });
  assert.equal(asked, 0);
  assert.equal(ledger.live().length, 7);

  /* The closed statement at month end: everything so far, plus the last days. */
  const closed = [...day12, line("2026-12-28", -64, "SHELL STATION 22"), line("2026-12-30", -18, "GRAB RIDE")];
  assert.deepEqual(ledger.load(closed, categorize), { added: 2, already: 7, deleted: 1 });
  assert.equal(ledger.live().length, 9);
  const total = ledger.live().reduce((s, r) => s + Number(r.amount), 0);
  assert.equal(Math.round(total * 100) / 100, -(7800 + 45.1 + 5.5 * 4 + 120 + 64 + 18));
});

// ─── what the user is told ───────────────────────────────────────────────────

test("summary: a month-to-date load says how far it reaches and what is still pending", () => {
  const summary: IngestSummary = {
    v: 1,
    method: "ai",
    found: 40,
    added: 6,
    already: 34,
    deleted: 0,
    skipped: 0,
    unreadable: 0,
    learned: 5,
    ai: 1,
    uncategorized: 0,
    verified: null,
    partial: false,
    updated: true,
    interim: true,
    asOf: "2026-12-12",
    pending: 2,
    aiCalls: 1,
    costUsd: 0.01,
  };
  const said = describeImport(summary);
  assert.equal(said.headline, "6 new");
  assert.equal(said.details[0], "month to date, through Dec 12");
  assert.ok(said.details.includes("34 already in"));
  assert.ok(said.details.includes("2 pending, added once posted"));
  assert.equal(said.attention, false);
});
