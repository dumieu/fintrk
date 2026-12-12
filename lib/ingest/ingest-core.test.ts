import test from "node:test";
import assert from "node:assert/strict";

import { descriptorKey, leadToken, sameStatementLine } from "./descriptor";
import { analyzeGrid, parseDateCell, readGridRows, readRate } from "./grid";
import { reconcileLines, referenceIdentity, type LedgerLine } from "./reconcile";
import { buildLearningModel, learnedFor, nearestKnownMerchants, type HistoryRow } from "./learning";
import { promptCopy, proposePrompts, type ActionGroup } from "./patterns";
import { buildDedupeSignature } from "../txn-dedupe";

// ─── descriptor ──────────────────────────────────────────────────────────────

test("descriptor key ignores store numbers, rails and dates", () => {
  const a = descriptorKey("SQ *STARBUCKS #1234 SINGAPORE 12/03");
  const b = descriptorKey("Starbucks #9981 Singapore");
  assert.equal(a, b);
  assert.equal(leadToken("STARBUCKS VIVOCITY"), "starbucks");
  assert.notEqual(descriptorKey("GRAB RIDE"), descriptorKey("GRABFOOD ORDER"));
});

test("same printed line survives spacing and clipped tails, not different ids", () => {
  assert.equal(sameStatementLine("NETFLIX.COM  LOS GATOS", "netflix.com los gatos"), true);
  assert.equal(sameStatementLine("AMAZON MKTPLACE PMTS AMZN.COM/BILL", "AMAZON MKTPLACE PMTS"), true);
  assert.equal(sameStatementLine("TRANSFER TO 123456", "TRANSFER TO 654321"), false);
  assert.equal(sameStatementLine("SHELL", "STARBUCKS"), false);
});

// ─── grid ────────────────────────────────────────────────────────────────────

test("grid: preamble rows, debit/credit columns, wrapped lines, totals", () => {
  const grid = [
    ["Account Statement"],
    ["Account Number", "XXXX-XXXX-1234"],
    ["Currency", "SGD"],
    [],
    ["Transaction Date", "Description", "Withdrawal", "Deposit", "Balance"],
    ["01/03/2026", "GIRO SALARY ACME PTE", "", "5,000.00", "6,000.00"],
    ["02/03/2026", "NETS FAIRPRICE", "45.10", "", "5,954.90"],
    ["", "FINEST BUKIT TIMAH", "", "", ""],
    ["15/03/2026", "ATM WITHDRAWAL", "200.00", "", "5,754.90"],
    ["", "Total", "245.10", "5,000.00", ""],
  ];
  const analysis = analyzeGrid(grid, { fileName: "ACC_TXN_History.csv" });
  assert.ok(analysis.mapping);
  assert.equal(analysis.mapping.headerRow, 4);
  assert.equal(analysis.hints.lastFour, "1234");
  const read = readGridRows(grid, analysis.mapping);
  assert.equal(read.rows.length, 3);
  assert.equal(read.unreadable, 0);
  assert.equal(readRate(read), 1);
  assert.deepEqual(
    read.rows.map((r) => [r.postedDate, r.amount]),
    [
      ["2026-03-01", 5000],
      ["2026-03-02", -45.1],
      ["2026-03-15", -200],
    ],
  );
  assert.equal(read.rows[1]!.description, "NETS FAIRPRICE FINEST BUKIT TIMAH");
});

test("grid: card export with positive spend flips the sign from payment wording", () => {
  const grid = [
    ["Date", "Description", "Amount"],
    ["03/14/2026", "UBER TRIP", "23.40"],
    ["03/15/2026", "PAYMENT THANK YOU", "-500.00"],
    ["03/16/2026", "WHOLE FOODS", "81.12"],
  ];
  const analysis = analyzeGrid(grid, { fileName: "card.csv" });
  assert.ok(analysis.mapping);
  assert.equal(analysis.mapping.dateOrder, "MDY");
  assert.equal(analysis.mapping.positiveIsDebit, true);
  const read = readGridRows(grid, analysis.mapping);
  assert.deepEqual(read.rows.map((r) => r.amount), [-23.4, 500, -81.12]);
});

test("grid: dates", () => {
  assert.equal(parseDateCell("2026-03-09", "DMY"), "2026-03-09");
  assert.equal(parseDateCell("9 Mar 2026", "DMY"), "2026-03-09");
  assert.equal(parseDateCell("03/09/2026", "MDY"), "2026-03-09");
  assert.equal(parseDateCell("09/03/2026", "DMY"), "2026-03-09");
  assert.equal(parseDateCell("not a date", "DMY"), null);
});

// ─── reconcile ───────────────────────────────────────────────────────────────

function ledgerRow(date: string, amount: number, description: string, occurrence = 0, tombstone = false): LedgerLine {
  return {
    postedDate: date,
    amount,
    description,
    dedupeSignature: buildDedupeSignature(date, amount, description),
    occurrenceIndex: occurrence,
    tombstone,
  };
}

test("reconcile: an updated statement adds only the missing rows", () => {
  const ledger = [
    ledgerRow("2026-03-01", -5.5, "STARBUCKS RAFFLES"),
    ledgerRow("2026-03-01", -5.5, "STARBUCKS RAFFLES", 1),
    ledgerRow("2026-03-02", -40, "SHELL STATION 22"),
  ];
  const result = reconcileLines({
    incoming: [
      { postedDate: "2026-03-01", amount: -5.5, description: "Starbucks  Raffles", reference: null },
      { postedDate: "2026-03-01", amount: -5.5, description: "STARBUCKS RAFFLES", reference: null },
      { postedDate: "2026-03-01", amount: -5.5, description: "STARBUCKS RAFFLES", reference: null },
      { postedDate: "2026-03-02", amount: -40, description: "SHELL STATION 22", reference: null },
      { postedDate: "2026-03-20", amount: -12, description: "GRAB RIDE", reference: null },
    ],
    ledger,
  });
  assert.deepEqual(result.verdicts, ["duplicate", "duplicate", "new", "duplicate", "new"]);
  assert.equal(result.occurrenceIndices[2], 2);
  assert.equal(result.occurrenceIndices[4], 0);
  assert.deepEqual(result.counts, { fresh: 2, duplicate: 3, deleted: 0 });
});

test("reconcile: deleted rows stay deleted, different lines on one day both import", () => {
  const ledger = [ledgerRow("2026-03-05", -99, "ANNUAL FEE", 0, true)];
  const result = reconcileLines({
    incoming: [
      { postedDate: "2026-03-05", amount: -99, description: "ANNUAL FEE", reference: null },
      { postedDate: "2026-03-05", amount: -99, description: "APPLE STORE R123", reference: null },
    ],
    ledger,
  });
  assert.deepEqual(result.verdicts, ["deleted", "new"]);
});

test("reconcile: a strong bank reference is identity across descriptions", () => {
  const ref = "74537606061000123456789";
  const result = reconcileLines({
    incoming: [
      { postedDate: "2026-03-06", amount: -20, description: "MERCHANT REWORDED", reference: ref },
      { postedDate: "2026-03-06", amount: -20, description: "OTHER", reference: "1234" },
    ],
    ledger: [],
    knownReferenceKeys: new Set([referenceIdentity(ref, -20)]),
  });
  assert.deepEqual(result.verdicts, ["duplicate", "new"]);
});

// ─── learning ────────────────────────────────────────────────────────────────

function history(over: Partial<HistoryRow> & { rawDescription: string }): HistoryRow {
  return {
    merchantName: null,
    categoryId: null,
    categorySource: null,
    label: null,
    note: null,
    amount: -10,
    isRecurring: false,
    countryIso: null,
    postedDate: "2026-11-01",
    ...over,
  };
}

const NOW = new Date("2026-12-12T00:00:00Z");

test("learning: the user's own choice outranks older model guesses", () => {
  const rows: HistoryRow[] = [
    ...Array.from({ length: 6 }, (_, i) =>
      history({
        rawDescription: `NTUC FAIRPRICE #${100 + i}`,
        merchantName: "fairprice",
        categoryId: 7,
        categorySource: "ai",
        postedDate: `2026-0${i + 1}-10`,
      }),
    ),
    history({ rawDescription: "NTUC FAIRPRICE #300", merchantName: "fairprice", categoryId: 9, categorySource: "user" }),
    history({ rawDescription: "NTUC FAIRPRICE #301", merchantName: "fairprice", categoryId: 9, categorySource: "user" }),
  ];
  const model = buildLearningModel(rows, NOW);
  const learned = learnedFor(model, { description: "NTUC FAIRPRICE #412", amount: -31.2 });
  assert.equal(learned.categoryId, 9);
  assert.equal(learned.byUser, true);
  assert.equal(learned.basis, "exact");
  assert.equal(learned.merchantName, "fairprice");
});

test("learning: labels and notes carry forward only on consensus", () => {
  const rows = [
    history({ rawDescription: "SP SERVICES", categoryId: 3, label: "home", note: "utilities, split with R" }),
    history({ rawDescription: "SP SERVICES", categoryId: 3, label: "home", note: "utilities, split with R", postedDate: "2026-10-01" }),
    history({ rawDescription: "COLD STORAGE", categoryId: 7, label: "party", postedDate: "2026-10-01" }),
    history({ rawDescription: "COLD STORAGE", categoryId: 7 }),
    history({ rawDescription: "COLD STORAGE", categoryId: 7, postedDate: "2026-09-01" }),
  ];
  const model = buildLearningModel(rows, NOW);
  const sp = learnedFor(model, { description: "SP SERVICES", amount: -120 });
  assert.equal(sp.label, "home");
  assert.equal(sp.note, "utilities, split with R");
  const cs = learnedFor(model, { description: "COLD STORAGE", amount: -50 });
  assert.equal(cs.label, null);
  assert.equal(cs.categoryId, 7);
});

test("learning: a known brand with a new tail is recognised, a split brand is not", () => {
  const rows = [
    history({ rawDescription: "STARBUCKS RAFFLES", merchantName: "starbucks", categoryId: 4 }),
    history({ rawDescription: "STARBUCKS ION", merchantName: "starbucks", categoryId: 4 }),
    history({ rawDescription: "STARBUCKS TAMPINES", merchantName: "starbucks", categoryId: 4 }),
    history({ rawDescription: "AMAZON PRIME", merchantName: "amazon prime", categoryId: 11 }),
    history({ rawDescription: "AMAZON MKTPLACE", merchantName: "amazon", categoryId: 12 }),
    history({ rawDescription: "AMAZON WEB SERVICES", merchantName: "aws", categoryId: 13 }),
  ];
  const model = buildLearningModel(rows, NOW);
  const sb = learnedFor(model, { description: "STARBUCKS VIVOCITY", amount: -6 });
  assert.equal(sb.basis, "brand");
  assert.equal(sb.categoryId, 4);
  const amz = learnedFor(model, { description: "AMAZON FRESH", amount: -60 });
  assert.equal(amz.categoryId, null);
  assert.ok(nearestKnownMerchants(model, "AMAZON FRESH", 5).length >= 2);
  const unknown = learnedFor(model, { description: "BRAND NEW PLACE", amount: -6 });
  assert.equal(unknown.categoryId, null);
  assert.equal(unknown.basis, null);
});

test("learning: refunds do not inherit a shaky purchase category blindly", () => {
  const rows = [
    history({ rawDescription: "ZARA ION", categoryId: 20, amount: -80 }),
    history({ rawDescription: "ZARA ION", categoryId: 20, amount: -60 }),
    history({ rawDescription: "ZARA ION", categoryId: 21, amount: 80, categorySource: "user" }),
  ];
  const model = buildLearningModel(rows, NOW);
  assert.equal(learnedFor(model, { description: "ZARA ION", amount: 45 }).categoryId, 21);
  assert.equal(learnedFor(model, { description: "ZARA ION", amount: -45 }).categoryId, 20);
});

// ─── patterns ────────────────────────────────────────────────────────────────

const ev = (id: string, value: string | null = null, accountId = "acc-1", at = `2026-12-0${id}T00:00:00Z`) => ({
  transactionId: id,
  accountId,
  direction: "out" as const,
  value,
  at,
});

test("patterns: deleting every instance offers a skip rule on that card", () => {
  const group: ActionGroup = {
    kind: "skip",
    key: "annual fee",
    displayName: "annual fee",
    events: [ev("1"), ev("2")],
    rows: [],
  };
  const [draft] = proposePrompts([group], new Map());
  assert.ok(draft);
  assert.equal(draft.accountId, "acc-1");
  const copy = promptCopy(draft, { accountLabel: "card ••1234" });
  assert.equal(copy.question, 'Always skip "Annual Fee" on card ••1234?');
});

test("patterns: tidying two of many is not a habit", () => {
  const group: ActionGroup = {
    kind: "skip",
    key: "starbucks",
    displayName: "starbucks",
    events: [ev("1"), ev("2")],
    rows: Array.from({ length: 30 }, () => ({
      accountId: "acc-1",
      direction: "out" as const,
      categoryId: 4,
      label: null,
      merchantName: "starbucks",
    })),
  };
  assert.equal(proposePrompts([group], new Map()).length, 0);
});

test("patterns: two deleted of twelve offers to clear the rest and skip from now on", () => {
  const group: ActionGroup = {
    kind: "skip",
    key: "payment thank you",
    displayName: "payment thank you",
    events: [ev("1"), ev("2")],
    rows: [
      ...Array.from({ length: 10 }, () => ({
        accountId: "acc-1",
        direction: "out" as const,
        categoryId: 4,
        label: null,
        merchantName: "card payment",
      })),
      // Same line on another card: not part of an offer about this card.
      { accountId: "acc-2", direction: "out" as const, categoryId: 4, label: null, merchantName: "card payment" },
    ],
  };
  const [draft] = proposePrompts([group], new Map());
  assert.ok(draft);
  assert.equal(draft.affected, 10);
  assert.equal(
    promptCopy(draft, { accountLabel: "card ••1234" }).detail,
    "You deleted it 2 times. Removes the 10 still here and leaves it out of future imports.",
  );
});

test("patterns: two matching category edits offer the rest; never and not-now are honoured", () => {
  const rows = Array.from({ length: 5 }, () => ({
    accountId: "acc-1",
    direction: "out" as const,
    categoryId: 4,
    label: null,
    merchantName: "grab",
  }));
  const group: ActionGroup = {
    kind: "category",
    key: "grab",
    displayName: "grab",
    events: [ev("1", "8"), ev("2", "8")],
    rows,
  };
  const [draft] = proposePrompts([group], new Map());
  assert.ok(draft);
  assert.equal(draft.affected, 5);
  assert.equal(draft.value, "8");

  const never = new Map([[draft.fingerprint, { status: "dismissed" as const, snoozeEvidence: 0 }]]);
  assert.equal(proposePrompts([group], never).length, 0);

  const later = new Map([[draft.fingerprint, { status: "snoozed" as const, snoozeEvidence: 2 }]]);
  assert.equal(proposePrompts([group], later).length, 0);
  const more = { ...group, events: [...group.events, ev("3", "8")] };
  assert.equal(proposePrompts([more], later).length, 1);

  const disagree = { ...group, events: [ev("1", "8"), ev("2", "9")] };
  assert.equal(proposePrompts([disagree], new Map()).length, 0);
});
