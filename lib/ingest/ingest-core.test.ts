import test from "node:test";
import assert from "node:assert/strict";

import { descriptorKey, leadToken, sameStatementLine } from "./descriptor";
import { statementForeignCharge } from "./foreign";
import { countryFromModel, decideTravelCountry, travelRowLabel } from "./travel-place";
import { countryLabel } from "../transaction-flags";
import { analyzeGrid, parseDateCell, readGridRows, readRate } from "./grid";
import { reconcileLines, referenceIdentity, type LedgerLine } from "./reconcile";
import { buildLearningModel, learnedFor, nearestKnownMerchants, type HistoryRow } from "./learning";
import { promptCopy, proposePrompts, type ActionGroup } from "./patterns";
import { buildDedupeSignature, recoverPrefixedReference } from "../txn-dedupe";

// ─── descriptor ──────────────────────────────────────────────────────────────

test("descriptor key ignores store numbers, rails and dates", () => {
  const a = descriptorKey("SQ *STARBUCKS #1234 SINGAPORE 12/03");
  const b = descriptorKey("Starbucks #9981 Singapore");
  assert.equal(a, b);
  assert.equal(leadToken("STARBUCKS VIVOCITY"), "starbucks");
  assert.notEqual(descriptorKey("GRAB RIDE"), descriptorKey("GRABFOOD ORDER"));
});

test("descriptor key keeps the payee that follows a giro reference", () => {
  const sp = descriptorKey("Inward DR - GIRO COLL 8954467737 SP SERVICES LTD GIRO Collection 8954467737");
  const aia = descriptorKey("Inward DR - GIRO COLL L545500609 AIA L545500609");
  const aiaOlder = descriptorKey("Inward DR - GIRO OTHR L545500612 AIA SINGAPORE PTE LT L545500612");
  assert.notEqual(sp, aia);
  assert.equal(leadToken(aia), "aia");
  assert.equal(leadToken(aiaOlder), "aia");
  assert.ok(sp.startsWith("sp services"));
  assert.equal(leadToken(sp), null);
});

test("same printed line survives spacing and clipped tails, not different ids", () => {
  assert.equal(sameStatementLine("NETFLIX.COM  LOS GATOS", "netflix.com los gatos"), true);
  assert.equal(sameStatementLine("AMAZON MKTPLACE PMTS AMZN.COM/BILL", "AMAZON MKTPLACE PMTS"), true);
  assert.equal(sameStatementLine("TRANSFER TO 123456", "TRANSFER TO 654321"), false);
  assert.equal(sameStatementLine("SHELL", "STARBUCKS"), false);
  assert.equal(
    sameStatementLine(
      "PAYNOW-FAST OTHR 133828 door PIB2605150339231952 P D DOOR PTE LTD",
      "PAYNOW-FAST 2605150339231952 PD DOOR PTE LTD OTHR 133828 door",
    ),
    true,
  );
  assert.equal(
    sameStatementLine(
      "PAYNOW-FAST PIB2605150339231952 P D DOOR PTE LTD",
      "PAYNOW-FAST PIB2605159999999999 P D DOOR PTE LTD",
    ),
    false,
  );
});

// ─── grid ────────────────────────────────────────────────────────────────────

test("statement line keeps the original currency amount", () => {
  assert.deepEqual(
    statementForeignCharge("BKG*HOTEL AT BOOKING.C\nRef No.: 74143616187000087826682\nEUR 5,422.38", "SGD"),
    { currency: "EUR", amount: 5422.38 },
  );
  assert.deepEqual(
    statementForeignCharge("Misc DR-Debit Card THB 265.00 04 JUN 9690 3617655 WWW.GRAB.COM BANGKOK TH", "SGD"),
    { currency: "THB", amount: 265 },
  );
  assert.equal(statementForeignCharge("BUS/MRT 916565814 SINGAPORE", "SGD"), null);
  assert.equal(statementForeignCharge("STARHUB LTD 68255000", "SGD"), null);
  assert.equal(statementForeignCharge("SGD 12.00", "SGD"), null);
});

test("travel country follows the currency or the place, never the booking office", () => {
  const at = (description: string, foreign: string | null, current: string | null = "SG") =>
    decideTravelCountry({
      description,
      merchantName: null,
      foreignCurrency: foreign,
      baseCurrency: "SGD",
      currentCountry: current,
      homeCountry: "SG",
      isTravel: true,
    });

  assert.equal(at("SMOKY BBQ NEVSEHIR\nTRY 3,510.00", "TRY").countryIso, "TR");
  assert.equal(at("BOOKING.COM AMSTERDAM\nRON 194.76", "RON").countryIso, "RO");
  assert.equal(at("UberJP_EATS Amsterdam\nJPY 5,960.00", "JPY").countryIso, "JP");
  assert.equal(at("KAUFLAND 5300 TURDA TURDA\nRON 1,219.77", "RON").countryIso, "RO");
  assert.equal(
    at("Misc DR-Debit Card SGD 1093.99 28 JUL 9892 Sixt Frangart IT", "SGD", "IT").countryIso,
    "IT",
  );
  assert.equal(at("WWW.GRAB.COM BANGKOK TH\nTHB 265.00", "THB").countryIso, "TH");
  assert.equal(at("BKG*HOTEL AT BOOKING.C\nEUR 5,422.38", "EUR").countryIso, null);
  assert.deepEqual(at("TURKISH AIRL WWW.TURKISHAI\nEUR 629.20", "EUR", "TR"), {
    apply: true,
    countryIso: null,
  });
  assert.deepEqual(at("Sixt rent booking Pullach\nEUR 80.00", "EUR", "DE"), {
    apply: true,
    countryIso: null,
  });
  assert.equal(at("BUS/MRT 844525894 SINGAPORE", null, "SG").countryIso, "SG");
  assert.equal(at("BUS/MRT 844525894", null, "SG").apply, false);
  assert.equal(at("SENTOSA EXPRESS SINGAPORE", null, "SG").countryIso, "SG");
  assert.equal(at("BUTLERS CHOCOLATE CAFE DUBLIN 2\nEUR 13.00", "EUR").countryIso, "IE");
  assert.deepEqual(at("QATAR AIRWAYS DOHA\nEUR 1,582.48", "EUR"), { apply: true, countryIso: null });
  assert.deepEqual(at("JETSTAR AIR WWW.JETSTAR.C\nAUD 100.00", "AUD"), { apply: true, countryIso: null });
  assert.deepEqual(at("rentalcars.com London", null), { apply: true, countryIso: null });
  assert.deepEqual(at("VIATOR LONDON", null), { apply: true, countryIso: null });
  assert.deepEqual(at("SHOP.REALMADRID.COM MADRID\nEUR 74.00", "EUR"), { apply: true, countryIso: null });
  assert.equal(at("Europcar Switzerland Kloten\nCHF 35.00", "CHF").countryIso, "CH");
  assert.equal(at("Hotel at Booking.com Amsterdam\nQAR 261.26", "QAR").countryIso, "QA");
  assert.equal(at("SMOKY BBQ NEVSEHIR\nTRY 3,510.00\nFRANGART IT", "TRY").countryIso, null);
});

test("a travel label is the country, unless the user already named it", () => {
  const base = {
    description: "HOTEL HEIDELBERG\nEUR 210.00",
    merchantName: "hotel heidelberg",
    foreignCurrency: "EUR",
    baseCurrency: "SGD",
    currentCountry: null,
    homeCountry: "SG",
    isTravel: true,
  };
  assert.equal(countryLabel("RO"), "Romania");
  assert.equal(countryLabel("TR"), "Türkiye");
  assert.equal(countryLabel("AE")?.length, 20);
  assert.equal(countryFromModel(base, "DE"), "DE");
  assert.equal(
    countryFromModel({ ...base, description: "BOOKING.COM AMSTERDAM\nRON 194.76", foreignCurrency: "RON" }, "NL"),
    "RO",
  );
  assert.equal(countryFromModel({ ...base, description: "QATAR AIRWAYS DOHA\nEUR 1,582.48" }, "QA"), null);
  assert.equal(travelRowLabel({ isTravel: true, countryIso: "RO", label: null, labelLocked: false }), "Romania");
  assert.equal(travelRowLabel({ isTravel: true, countryIso: "TR", label: "Romania", labelLocked: false }), "Türkiye");
  assert.equal(travelRowLabel({ isTravel: true, countryIso: "TR", label: "Work", labelLocked: false }), "Work");
  assert.equal(travelRowLabel({ isTravel: true, countryIso: "TR", label: null, labelLocked: true }), null);
  assert.equal(travelRowLabel({ isTravel: false, countryIso: "TR", label: null, labelLocked: false }), null);
  assert.equal(travelRowLabel({ isTravel: true, countryIso: null, label: "Romania", labelLocked: false }), null);
  assert.equal(travelRowLabel({ isTravel: true, countryIso: null, label: "Work", labelLocked: false }), "Work");
});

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

test("reconcile: a PayNow id matches with or without its letter prefix", () => {
  const pib = "PIB2605150339231952";
  const digits = "2605150339231952";
  assert.equal(referenceIdentity(pib, -654), referenceIdentity(digits, -654));
  assert.equal(
    recoverPrefixedReference(digits, "PAYNOW-FAST PIB2605150339231952 PD DOOR PTE LTD"),
    pib,
  );

  const fromPrefixed = reconcileLines({
    incoming: [
      {
        postedDate: "2026-05-15",
        amount: -654,
        description: "PAYNOW-FAST PD DOOR PTE LTD OTHR 133828 door",
        reference: digits,
      },
    ],
    ledger: [],
    knownReferenceKeys: new Set([referenceIdentity(pib, -654)]),
  });
  assert.deepEqual(fromPrefixed.verdicts, ["duplicate"]);

  const fromDigits = reconcileLines({
    incoming: [
      {
        postedDate: "2026-05-15",
        amount: -654,
        description: "PAYNOW-FAST PIB2605150339231952 P D DOOR PTE LTD",
        reference: pib,
      },
    ],
    ledger: [],
    knownBareDigitKeys: new Set([referenceIdentity(digits, -654)]),
  });
  assert.deepEqual(fromDigits.verdicts, ["duplicate"]);

  const twoCards = reconcileLines({
    incoming: [
      { postedDate: "2026-05-15", amount: -12, description: "STARBUCKS RAFFLES", reference: "4111111111111111" },
      { postedDate: "2026-05-15", amount: -12, description: "STARBUCKS ORCHARD", reference: "4111111111111111" },
    ],
    ledger: [],
    knownBareDigitKeys: new Set([referenceIdentity("4111111111111111", -12)]),
  });
  assert.deepEqual(twoCards.verdicts, ["new", "new"]);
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

test("learning: giro history cannot rename a different payee", () => {
  const spLine = "Inward DR - GIRO COLL 8954467737 SP SERVICES LTD GIRO Collection 8954467737";
  const aiaLine = "Inward DR - GIRO COLL L545500609 AIA L545500609";
  const rows = [
    ...Array.from({ length: 6 }, () =>
      history({
        rawDescription: spLine,
        merchantName: "sp services ltd",
        categoryId: 3,
        categorySource: "learned",
      }),
    ),
    history({ rawDescription: aiaLine, merchantName: "sp services ltd", categoryId: 3, categorySource: "learned" }),
    history({
      rawDescription: "Inward DR - GIRO OTHR L545500612 AIA SINGAPORE PTE LT L545500612",
      merchantName: "aia singapore pte lt",
      categoryId: 8,
      categorySource: "user",
    }),
    history({
      rawDescription: "Inward DR - GIRO OTHR L545500609 AIA SINGAPORE PTE LT L545500609",
      merchantName: "aia singapore pte lt",
      categoryId: 8,
      categorySource: "user",
    }),
    history({
      rawDescription: "Inward DR - GIRO OTHR L545500609 AIA SINGAPORE PTE LT L545500609",
      merchantName: "aia singapore pte lt",
      categoryId: 8,
      categorySource: "user",
      postedDate: "2025-07-22",
    }),
  ];
  const model = buildLearningModel(rows, NOW);
  const aia = learnedFor(model, { description: aiaLine, amount: -1809.7 });
  assert.equal(aia.merchantName, "aia singapore pte lt");
  assert.equal(aia.categoryId, 8);
  const utilities = learnedFor(model, { description: spLine, amount: -540 });
  assert.equal(utilities.merchantName, "sp services ltd");
  assert.equal(utilities.categoryId, 3);
});

test("learning: a legacy wrong name cannot outvote the payee's own history", () => {
  const aiaLine = "Inward DR - GIRO COLL L545500609 AIA L545500609";
  const rows = [
    ...Array.from({ length: 3 }, () =>
      history({ rawDescription: aiaLine, merchantName: "sp services ltd", categoryId: 3, categorySource: null }),
    ),
    ...Array.from({ length: 3 }, () =>
      history({
        rawDescription: "Inward DR - GIRO OTHR L545500609 AIA SINGAPORE PTE LT L545500609",
        merchantName: "aia singapore pte lt",
        categoryId: 8,
        categorySource: null,
      }),
    ),
  ];
  const learned = learnedFor(buildLearningModel(rows, NOW), { description: aiaLine, amount: -1809.7 });
  assert.equal(learned.merchantName, "aia singapore pte lt");
  assert.equal(learned.categoryId, 8);
});

test("learning: a shortening still applies to the same line", () => {
  const rows = [
    history({ rawDescription: "AMZN MKTP SG*111", merchantName: "amazon", categoryId: 12, categorySource: "ai" }),
    history({ rawDescription: "AMZN MKTP SG*222", merchantName: "amazon", categoryId: 12, categorySource: "ai" }),
  ];
  const learned = learnedFor(buildLearningModel(rows, NOW), { description: "AMZN MKTP SG*333", amount: -20 });
  assert.equal(learned.merchantName, "amazon");
  assert.equal(learned.categoryId, 12);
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
