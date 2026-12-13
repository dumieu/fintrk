import "server-only";
import type { IngestSummary } from "./ingest/summary";
import { resolveInterim } from "./ingest/interim";
import { createHash } from "crypto";
import Papa from "papaparse";
import { and, asc, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";

import { db, rawSql, resilientQuery, resilientRawSql } from "@/lib/db";
import {
  fileUploadLog,
  ingestFormatMemory,
  merchantLabelRules,
  merchantWarningRules,
  statements,
  transactions,
  txnTombstones,
  userCategories,
  users,
} from "@/lib/db/schema";
import { aiCostUsd, logAiCost } from "@/lib/ai-cost";
import { df, ef } from "@/lib/crypto/encryption";
import { excludeCardPaymentsSql, excludeIgnoredSql } from "@/lib/db/excluded-transactions";
import { ensureTransactionWarningFlagColumn } from "@/lib/ensure-transaction-warning-flag";
import { ensureUserCategories } from "@/lib/ensure-user-categories";
import { LUNA_MODEL } from "@/lib/openai-complete";
import { logServerError } from "@/lib/safe-error";
import {
  isBareDigitReference,
  isStrongReferenceId,
  recoverPrefixedReference,
  referenceAliases,
} from "@/lib/txn-dedupe";
import { applyFileNameAccountType, resolveAccount, type AccountMeta } from "@/lib/ingest/account";
import {
  classifyDescriptors,
  classifyTravelCountries,
  describeGrid,
  emptyUsage,
  readDocument,
  readGridWithModel,
  TransientIngestError,
  type ClassifyItem,
  type PartialAccountMeta,
  type UsageTotals,
} from "@/lib/ingest/ai";
import { loadImportRules, saveRuleHits } from "@/lib/ingest/automations";
import { descriptorKey } from "@/lib/ingest/descriptor";
import { statementForeignCharge } from "@/lib/ingest/foreign";
import {
  analyzeGrid,
  inferDateOrder,
  mappingFitsGrid,
  readGridRows,
  readRate,
  type ColumnMapping,
  type ExtractedRow,
} from "@/lib/ingest/grid";
import {
  buildLearningModel,
  learnedFor,
  nearestKnownMerchants,
  type HistoryRow,
  type Learned,
} from "@/lib/ingest/learning";
import { fail, LockTimeoutError, MAX_ATTEMPTS, requeue, setStage, withUserLock, type Claimed } from "@/lib/ingest/queue";
import { reconcileLines, referenceIdentity, type LedgerLine } from "@/lib/ingest/reconcile";
import { sanitizeAiReferenceId } from "@/lib/ingest/reference";
import { buildTravelMatcher, isTravelOverrideMatch } from "@/lib/ingest/travel";
import { countryFromModel, decideTravelCountry, travelRowLabel } from "@/lib/ingest/travel-place";

/**
 * Imports one statement.
 *
 *   read      rows out of the file (spreadsheets without a model; PDFs with one)
 *   match     against the ledger: only rows that are missing go further
 *   sort      name and categorise them from the user's own history first,
 *             and ask the model only about descriptors never seen before
 *   save      under a per-user lock, after matching once more
 *
 * A file can be dropped any number of times. Rows already in the ledger are
 * left alone, rows the user deleted stay deleted, and whatever is missing is
 * added.
 */

export type { IngestSummary } from "./ingest/summary";

type Payload =
  | { type: "binary"; mimeType: string; base64: string }
  | { type: "structured"; headers: string[]; data: Record<string, unknown>[] }
  | { type: "grid"; rows: string[][] };

type ReadResult = {
  meta: AccountMeta;
  rows: ExtractedRow[];
  method: IngestSummary["method"];
  unreadable: number;
  verified: IngestSummary["verified"];
  partial: boolean;
  /** Lines the file marks as not posted, already left out of `rows`. */
  pending: number;
  /** The period end as printed, before a missing one is filled from the rows. */
  printedEnd: string | null;
};

class PermanentIngestError extends Error {}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// ─── Reading ─────────────────────────────────────────────────────────────────

function toGrid(payload: Payload, fileName: string): string[][] | null {
  if (payload.type === "grid") {
    return payload.rows.map((row) => row.map((c) => (c == null ? "" : String(c))));
  }
  if (payload.type === "structured") {
    return [
      payload.headers.map(String),
      ...payload.data.map((row) => payload.headers.map((h) => (row[h] == null ? "" : String(row[h])))),
    ];
  }
  const mime = (payload.mimeType || "").toLowerCase();
  if (mime.startsWith("text/") || /\.(csv|txt|tsv)$/i.test(fileName)) {
    const text = Buffer.from(payload.base64, "base64").toString("utf8").replace(/^\uFEFF/, "");
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
    return (parsed.data as unknown[]).filter(Array.isArray).map((row) => (row as unknown[]).map((c) => String(c ?? "")));
  }
  return null;
}

function completeMeta(
  account: PartialAccountMeta,
  fallback: { currency: string | null; lastFour: string | null; accountType: AccountMeta["account_type"] | null },
  rows: ExtractedRow[],
): AccountMeta {
  const rowCurrencies = new Map<string, number>();
  for (const r of rows) if (r.currency) rowCurrencies.set(r.currency, (rowCurrencies.get(r.currency) ?? 0) + 1);
  const majority = [...rowCurrencies.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const primary = account.primary_currency ?? majority ?? fallback.currency;
  if (!primary) {
    throw new PermanentIngestError("The currency of this statement could not be worked out.");
  }
  const dates = rows.map((r) => r.postedDate).sort();
  return {
    ...account,
    primary_currency: primary,
    account_type:
      account.account_type === "unknown" && fallback.accountType ? fallback.accountType : account.account_type,
    masked_last_four: account.masked_last_four ?? fallback.lastFour,
    statement_period_start: account.statement_period_start ?? dates[0] ?? null,
    statement_period_end: account.statement_period_end ?? dates[dates.length - 1] ?? null,
  };
}

const EMPTY_ACCOUNT: PartialAccountMeta = {
  institution_name: null,
  account_type: "unknown",
  card_network: null,
  primary_currency: null,
  country_iso: null,
  statement_period_start: null,
  statement_period_end: null,
  masked_last_four: null,
};

async function readGrid(
  grid: string[][],
  ctx: { userId: string; fileName: string; usage: UsageTotals; mainCurrency: string | null; lastAttempt: boolean },
): Promise<ReadResult> {
  const analysis = analyzeGrid(grid, { fileName: ctx.fileName });
  const fallback = {
    currency: analysis.hints.currency ?? ctx.mainCurrency,
    lastFour: analysis.hints.lastFour,
    accountType: analysis.hints.accountType,
  };
  const finish = (
    account: PartialAccountMeta,
    rows: ExtractedRow[],
    method: IngestSummary["method"],
    unreadable: number,
    partial = false,
    pending = 0,
  ): ReadResult => ({
    meta: completeMeta(account, fallback, rows),
    rows,
    method,
    unreadable,
    verified: null,
    partial,
    pending,
    printedEnd: account.statement_period_end,
  });
  /** What one upload said about its own dates says nothing about the next one. */
  const timeless = (account: PartialAccountMeta): PartialAccountMeta => ({
    ...account,
    statement_period_start: null,
    statement_period_end: null,
    interim: false,
    as_of: null,
  });

  // The same export layout for the same account: nothing to ask anyone.
  const memoryKey = analysis.headerSignature
    ? sha256(
        [
          analysis.headerSignature,
          analysis.hints.lastFour ?? "",
          analysis.hints.accountType ?? "",
          analysis.hints.currency ?? "",
        ].join("\u0000"),
      )
    : null;
  if (memoryKey && analysis.mapping) {
    const [memory] = await resilientQuery(() =>
      db
        .select({ id: ingestFormatMemory.id, mapping: ingestFormatMemory.mapping, meta: ingestFormatMemory.meta })
        .from(ingestFormatMemory)
        .where(and(eq(ingestFormatMemory.userId, ctx.userId), eq(ingestFormatMemory.headerSig, memoryKey)))
        .limit(1),
    );
    if (memory) {
      const remembered = memory.mapping as ColumnMapping;
      const mapping: ColumnMapping = {
        ...remembered,
        headerRow: analysis.mapping.headerRow,
        status: remembered.status ?? analysis.mapping.status ?? null,
      };
      if (mappingFitsGrid(mapping, grid)) {
        mapping.dateOrder = inferDateOrder(
          grid.slice(mapping.headerRow + 1).map((r) => r[mapping.date] ?? ""),
          remembered.dateOrder,
        );
        const read = readGridRows(grid, mapping);
        if (read.rows.length > 0 && readRate(read) >= 0.9) {
          await resilientQuery(() =>
            db
              .update(ingestFormatMemory)
              .set({ uses: sql`${ingestFormatMemory.uses} + 1`, updatedAt: new Date() })
              .where(eq(ingestFormatMemory.id, memory.id)),
          ).catch(() => {});
          return finish(timeless(memory.meta as PartialAccountMeta), read.rows, "memory", read.unreadable, false, read.pending);
        }
      }
    }
  }

  const own = analysis.mapping ? readGridRows(grid, analysis.mapping) : null;
  const ownRate = own ? readRate(own) : 0;

  // One small call: which account is this, and (as a second opinion) which column is what.
  let described: Awaited<ReturnType<typeof describeGrid>> | null = null;
  try {
    described = await describeGrid(ctx.usage, {
      fileName: ctx.fileName,
      grid,
      headerRowGuess: Math.max(0, analysis.mapping?.headerRow ?? 0),
    });
  } catch (err) {
    // The model is down. Wait for it, unless this is the last try and the file reads cleanly without it.
    const readable = own && own.rows.length > 0 && ownRate >= 0.9 && fallback.currency;
    if (!(err instanceof TransientIngestError) || !ctx.lastAttempt || !readable) throw err;
  }

  let mapping: ColumnMapping | null = null;
  let read = own;
  const signIsSure = analysis.signEvidence === "explicit" || analysis.signEvidence === "wording";
  const theirs = described?.mapping && mappingFitsGrid(described.mapping, grid) ? described.mapping : null;

  if (analysis.mapping && own && own.rows.length > 0 && ownRate >= 0.9) {
    mapping = { ...analysis.mapping };
    // The printed sign convention is the one thing a header cannot say. Take the model's word when ours is a guess.
    if (!signIsSure && mapping.amount !== null && theirs && theirs.amount !== null) {
      if (mapping.positiveIsDebit !== theirs.positiveIsDebit) {
        mapping.positiveIsDebit = theirs.positiveIsDebit;
        read = readGridRows(grid, mapping);
      }
    }
  }
  if (theirs && (!mapping || ownRate < 0.98)) {
    const candidate: ColumnMapping = {
      ...theirs,
      status: theirs.status ?? (theirs.headerRow === analysis.mapping?.headerRow ? (analysis.mapping?.status ?? null) : null),
      dateOrder: inferDateOrder(
        grid.slice(theirs.headerRow + 1).map((r) => r[theirs.date] ?? ""),
        theirs.dateOrder,
      ),
    };
    const candidateRead = readGridRows(grid, candidate);
    const candidateRate = readRate(candidateRead);
    if (candidateRead.rows.length > 0 && candidateRate >= 0.9 && (!mapping || candidateRate > ownRate)) {
      mapping = candidate;
      read = candidateRead;
    }
  }

  const account = described?.account ?? EMPTY_ACCOUNT;

  if (!mapping || !read || read.rows.length === 0) {
    // The layout defeated both readers. Let the model read the rows themselves, in slices.
    const modelRead = await readGridWithModel(ctx.usage, { fileName: ctx.fileName, grid });
    if (modelRead.rows.length === 0) {
      throw new PermanentIngestError("No transactions were found in this file.");
    }
    const merged = { ...modelRead.account };
    for (const key of Object.keys(account) as (keyof PartialAccountMeta)[]) {
      if (merged[key] == null || merged[key] === "unknown") Object.assign(merged, { [key]: account[key] });
    }
    return finish(merged, modelRead.rows, "ai", 0, !modelRead.complete);
  }

  if (memoryKey && described) {
    const meta = timeless(account);
    await resilientQuery(() =>
      db
        .insert(ingestFormatMemory)
        .values({ userId: ctx.userId, headerSig: memoryKey, mapping, meta })
        .onConflictDoUpdate({
          target: [ingestFormatMemory.userId, ingestFormatMemory.headerSig],
          set: { mapping, meta, updatedAt: new Date() },
        }),
    ).catch((err) => logServerError("ingest/format-memory", err));
  }
  return finish(account, read.rows, "layout", read.unreadable, false, read.pending);
}

async function readBinary(
  payload: Extract<Payload, { type: "binary" }>,
  ctx: { fileName: string; usage: UsageTotals; mainCurrency: string | null },
): Promise<ReadResult> {
  const doc = await readDocument(ctx.usage, {
    fileName: ctx.fileName,
    file: { filename: ctx.fileName, mimeType: payload.mimeType, base64: payload.base64 },
  });
  if (doc.rows.length === 0) {
    throw new PermanentIngestError("No transactions were found in this file.");
  }

  let verified: IngestSummary["verified"] = null;
  const close = (a: number, b: number) => Math.abs(a - b) <= 0.011;
  /** Printed totals may or may not count lines that have not posted. Either reading can match. */
  const matches = (rows: ExtractedRow[]): boolean | null => {
    const out = rows.reduce((n, r) => (r.amount < 0 ? n - r.amount : n), 0);
    const inn = rows.reduce((n, r) => (r.amount > 0 ? n + r.amount : n), 0);
    const checks: boolean[] = [];
    if (doc.totals.moneyOut !== null) checks.push(close(out, doc.totals.moneyOut));
    if (doc.totals.moneyIn !== null) checks.push(close(inn, doc.totals.moneyIn));
    return checks.length > 0 ? checks.every(Boolean) : null;
  };
  const all = matches(doc.rows);
  if (all !== null) {
    const posted = doc.rows.some((r) => r.pending) ? matches(doc.rows.filter((r) => !r.pending)) : null;
    verified = all || posted ? "ok" : "check";
  }

  return {
    meta: completeMeta(doc.account, { currency: ctx.mainCurrency, lastFour: null, accountType: null }, doc.rows),
    rows: doc.rows,
    method: "ai",
    unreadable: 0,
    verified,
    partial: !doc.complete,
    pending: 0,
    printedEnd: doc.account.statement_period_end,
  };
}

// ─── Ledger lookups ──────────────────────────────────────────────────────────

function referenceNeedles(references: string[]): string[] {
  const out = new Set<string>();
  for (const ref of references) {
    const trimmed = ref.trim();
    if (!trimmed) continue;
    out.add(trimmed.toUpperCase());
    for (const alias of referenceAliases(trimmed)) out.add(alias);
  }
  return [...out];
}

function referenceCompact(column: typeof transactions.referenceId | typeof txnTombstones.referenceId) {
  return sql`regexp_replace(upper(${column}), '[^A-Z0-9]', '', 'g')`;
}

function referenceIn(
  column: typeof transactions.referenceId | typeof txnTombstones.referenceId,
  needles: string[],
) {
  return sql`${referenceCompact(column)} in (${sql.join(
    needles.map((needle) => sql`${needle}`),
    sql`, `,
  )})`;
}

async function loadLedger(
  userId: string,
  accountId: string,
  from: string,
  to: string,
  references: string[],
): Promise<{
  ledger: LedgerLine[];
  knownReferenceKeys: Set<string>;
  knownBareDigitKeys: Set<string>;
}> {
  const needles = referenceNeedles(references);
  const [rows, stones, refRows, refStones] = await Promise.all([
    resilientQuery(() =>
      db
        .select({
          postedDate: transactions.postedDate,
          amount: transactions.baseAmount,
          description: transactions.rawDescription,
          dedupeSignature: transactions.dedupeSignature,
          occurrenceIndex: transactions.occurrenceIndex,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId),
            eq(transactions.accountId, accountId),
            gte(transactions.postedDate, from),
            lte(transactions.postedDate, to),
          ),
        ),
    ),
    resilientQuery(() =>
      db
        .select({
          postedDate: txnTombstones.postedDate,
          amount: txnTombstones.baseAmount,
          description: txnTombstones.rawDescription,
          dedupeSignature: txnTombstones.dedupeSignature,
          occurrenceIndex: txnTombstones.occurrenceIndex,
        })
        .from(txnTombstones)
        .where(
          and(
            eq(txnTombstones.userId, userId),
            eq(txnTombstones.accountId, accountId),
            gte(txnTombstones.postedDate, from),
            lte(txnTombstones.postedDate, to),
          ),
        ),
    ),
    needles.length === 0
      ? Promise.resolve([])
      : resilientQuery(() =>
          db
            .select({ referenceId: transactions.referenceId, amount: transactions.baseAmount })
            .from(transactions)
            .where(and(eq(transactions.userId, userId), referenceIn(transactions.referenceId, needles))),
        ),
    needles.length === 0
      ? Promise.resolve([])
      : resilientQuery(() =>
          db
            .select({ referenceId: txnTombstones.referenceId, amount: txnTombstones.baseAmount })
            .from(txnTombstones)
            .where(and(eq(txnTombstones.userId, userId), referenceIn(txnTombstones.referenceId, needles))),
        ),
  ]);

  const knownReferenceKeys = new Set<string>();
  const knownBareDigitKeys = new Set<string>();
  for (const r of [...refRows, ...refStones]) {
    if (!r.referenceId) continue;
    const id = referenceIdentity(r.referenceId, r.amount);
    if (isStrongReferenceId(r.referenceId) || referenceAliases(r.referenceId).length > 1) {
      knownReferenceKeys.add(id);
    } else if (isBareDigitReference(r.referenceId)) {
      knownBareDigitKeys.add(id);
    }
  }
  return {
    ledger: [...rows, ...stones.map((s) => ({ ...s, tombstone: true }))],
    knownReferenceKeys,
    knownBareDigitKeys,
  };
}

async function loadHistory(userId: string): Promise<HistoryRow[]> {
  const since = new Date();
  since.setMonth(since.getMonth() - 24);
  const rows = await resilientQuery(() =>
    db
      .select({
        rawDescription: transactions.rawDescription,
        merchantName: transactions.merchantName,
        categoryId: transactions.categoryId,
        categorySource: transactions.categorySource,
        label: transactions.label,
        note: transactions.note,
        amount: transactions.baseAmount,
        isRecurring: transactions.isRecurring,
        countryIso: transactions.countryIso,
        postedDate: transactions.postedDate,
      })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), gte(transactions.postedDate, since.toISOString().slice(0, 10))))
      .orderBy(desc(transactions.postedDate))
      .limit(12000),
  );
  return rows.map((r) => ({
    ...r,
    amount: Number(r.amount),
    note: r.note ? df(r.note) : null,
  }));
}

// ─── Bookkeeping ─────────────────────────────────────────────────────────────

/** Users whose categories this process has already made sure of. */
const categoriesReady = new Set<string>();

/**
 * A new user's first statements arrive together. Seeding their categories is
 * many inserts, so it is done by one worker while the others wait, never by
 * two at once and never read half-finished.
 */
async function ensureCategories(userId: string): Promise<void> {
  if (categoriesReady.has(userId)) return;
  await withUserLock(userId, () => ensureUserCategories(userId));
  categoriesReady.add(userId);
}

async function markUploadLogFailed(userId: string, fileName: string, fileSize: number, fileHash: string | null) {
  const hashClause =
    fileHash == null || fileHash === "" ? isNull(fileUploadLog.fileHash) : eq(fileUploadLog.fileHash, fileHash);
  await db
    .update(fileUploadLog)
    .set({ outcome: "failed" })
    .where(
      and(
        eq(fileUploadLog.userId, userId),
        eq(fileUploadLog.fileName, fileName),
        eq(fileUploadLog.fileSize, fileSize),
        hashClause,
      ),
    )
    .catch(() => {});
}

async function updateUserMainCurrency(userId: string) {
  const [topCurrencies, totals] = await Promise.all([
    resilientQuery(() =>
      db
        .select({
          baseCurrency: transactions.baseCurrency,
          txCount: sql<number>`count(distinct ${transactions.id})::int`,
        })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), excludeCardPaymentsSql(), excludeIgnoredSql()))
        .groupBy(transactions.baseCurrency)
        .orderBy(desc(sql`count(distinct ${transactions.id})`), asc(transactions.baseCurrency))
        .limit(1),
    ),
    resilientQuery(() =>
      db
        .select({ txCount: sql<number>`count(distinct ${transactions.id})::int` })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), excludeCardPaymentsSql(), excludeIgnoredSql())),
    ),
  ]);

  const topCurrency = topCurrencies[0];
  const mainCurrency = topCurrency?.baseCurrency ?? null;
  const mainCurrencyTransactions = topCurrency?.txCount ?? 0;
  const totalTransactions = totals[0]?.txCount ?? 0;
  const mainCurrencyPercentage =
    totalTransactions > 0 ? (mainCurrencyTransactions / totalTransactions).toFixed(2) : "0.00";

  await resilientQuery(() =>
    db
      .insert(users)
      .values({ clerkUserId: userId, mainCurrency, mainCurrencyTransactions, mainCurrencyPercentage, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: users.clerkUserId,
        set: { mainCurrency, mainCurrencyTransactions, mainCurrencyPercentage, updatedAt: new Date() },
      }),
  );
}

// ─── The import ──────────────────────────────────────────────────────────────

type Sorted = {
  merchantName: string | null;
  categoryId: number | null;
  categorySource: "rule" | "learned" | "ai" | null;
  /** The category is the user's own choice (a rule, or learned from hand edits). Nothing overrides it. */
  locked: boolean;
  confidence: number | null;
  countryIso: string | null;
  isRecurring: boolean;
  label: string | null;
  note: string | null;
};

/** Process a statement this worker has claimed. Always leaves it settled: completed, failed, or back in the queue. */
export async function processClaimedStatement(claimed: Claimed): Promise<void> {
  const statementId = claimed.id;
  const [stmt] = await resilientQuery(() =>
    db
      .select({
        userId: statements.userId,
        fileName: statements.fileName,
        fileSize: statements.fileSize,
        fileHash: statements.fileHash,
        fileData: statements.fileData,
        status: statements.status,
        supersedesId: statements.supersedesId,
        createdAt: statements.createdAt,
      })
      .from(statements)
      .where(eq(statements.id, statementId)),
  );
  if (!stmt || stmt.status !== "processing") return;
  const userId = stmt.userId;
  const usage = emptyUsage();

  const settleFailed = async (message: string) => {
    await fail(statementId, message);
    await markUploadLogFailed(userId, stmt.fileName, stmt.fileSize, stmt.fileHash);
  };

  try {
    const raw = df(stmt.fileData);
    if (!raw) throw new PermanentIngestError("The uploaded file is no longer stored. Upload it again.");
    let payload: Payload;
    try {
      payload = JSON.parse(raw) as Payload;
    } catch {
      throw new PermanentIngestError("The uploaded file could not be opened. Upload it again.");
    }

    await ensureCategories(userId);
    const [userRow] = await resilientQuery(() =>
      db
        .select({ mainCurrency: users.mainCurrency, detectTravel: users.detectTravel })
        .from(users)
        .where(eq(users.clerkUserId, userId))
        .limit(1),
    );
    const mainCurrency = userRow?.mainCurrency?.toUpperCase() ?? null;
    const detectTravel: "Yes" | "No" = userRow?.detectTravel === "No" ? "No" : "Yes";

    // ── Read ────────────────────────────────────────────────────────────────
    const grid = toGrid(payload, stmt.fileName);
    const read = grid
      ? await readGrid(grid, {
          userId,
          fileName: stmt.fileName,
          usage,
          mainCurrency,
          lastAttempt: claimed.attempts >= MAX_ATTEMPTS,
        })
      : await readBinary(payload as Extract<Payload, { type: "binary" }>, {
          fileName: stmt.fileName,
          usage,
          mainCurrency,
        });

    /* A month-to-date file: work out the day it really reaches, and leave out
       lines that have not posted. They come back, final, with the next load. */
    const flagged = read.rows.filter((r) => r.pending);
    const posted = flagged.length > 0 ? read.rows.filter((r) => !r.pending) : read.rows;
    const span = resolveInterim({
      rowDates: (posted.length > 0 ? posted : read.rows).map((r) => r.postedDate),
      printedEnd: read.printedEnd,
      printedAsOf: read.meta.as_of ?? null,
      flagged: read.meta.interim === true,
      uploadedOn: (stmt.createdAt ?? new Date()).toISOString().slice(0, 10),
    });
    /* Only a file that is still open can list a pending line. On a closed
       statement the mark is a misreading, and the row is kept. */
    const rowsIn = span.interim ? posted : read.rows;
    const pendingCount = read.pending + (span.interim ? flagged.length : 0);

    const meta = applyFileNameAccountType(
      {
        ...read.meta,
        statement_period_end: span.interim && span.asOf ? span.asOf : read.meta.statement_period_end,
      },
      stmt.fileName,
    );
    const accountId = await resolveAccount(userId, statementId, meta);

    // ── Match ───────────────────────────────────────────────────────────────
    await setStage(statementId, "matching");
    const rules = await loadImportRules(userId);
    let skipped = 0;
    const lines = rowsIn
      .map((row) => {
        const reference =
          sanitizeAiReferenceId(row.reference, null, row.description) ??
          recoverPrefixedReference(row.reference, row.description);
        const baseCurrency = row.currency ?? meta.primary_currency;
        const printed = statementForeignCharge(row.description, baseCurrency);
        let foreignAmount = row.foreignAmount && row.foreignAmount > 0 ? row.foreignAmount : null;
        let foreignCurrency = foreignAmount ? row.foreignCurrency ?? null : null;
        if (printed) {
          if (!foreignAmount) {
            foreignAmount = printed.amount;
            foreignCurrency = printed.currency;
          } else if (!foreignCurrency && Math.abs(foreignAmount - printed.amount) < 0.01) {
            foreignCurrency = printed.currency;
          }
        }
        return {
          ...row,
          description: row.description.trim(),
          reference: reference && isStrongReferenceId(reference) ? reference : null,
          foreignAmount,
          foreignCurrency,
        };
      })
      .filter((row) => {
        if (rules.skip(row, accountId) === null) return true;
        skipped++;
        return false;
      });

    const dates = lines.map((l) => l.postedDate).sort();
    const from = dates[0] ?? "1900-01-01";
    const to = dates[dates.length - 1] ?? "1900-01-01";
    const references = [...new Set(lines.map((l) => l.reference).filter((r): r is string => r !== null))];
    const incoming = lines.map((l) => ({
      postedDate: l.postedDate,
      amount: l.amount,
      description: l.description,
      reference: l.reference,
    }));

    const first = reconcileLines({ incoming, ...(await loadLedger(userId, accountId, from, to, references)) });

    // ── Sort ────────────────────────────────────────────────────────────────
    await setStage(statementId, "sorting");
    const sorted = new Map<number, Sorted>();
    const missing = first.verdicts.map((v, i) => (v === "new" ? i : -1)).filter((i) => i >= 0);

    if (missing.length > 0) {
      await ensureTransactionWarningFlagColumn();
      const [allCategories, history, labelRuleRows] = await Promise.all([
        resilientQuery(() =>
          db
            .select({
              id: userCategories.id,
              name: userCategories.name,
              slug: userCategories.slug,
              parentId: userCategories.parentId,
              sortOrder: userCategories.sortOrder,
            })
            .from(userCategories)
            .where(eq(userCategories.userId, userId)),
        ),
        loadHistory(userId),
        resilientQuery(() =>
          db
            .select({ merchantName: merchantLabelRules.merchantName, label: merchantLabelRules.label })
            .from(merchantLabelRules)
            .where(eq(merchantLabelRules.userId, userId)),
        ),
      ]);

      const categoryById = new Map(allCategories.map((c) => [c.id, c]));
      const idBySlug = new Map(allCategories.map((c) => [c.slug.trim().toLowerCase(), c.id]));
      const leaves = allCategories.filter((c) => c.parentId != null);
      const categoryLines = leaves
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((c) => `${c.slug} = ${categoryById.get(c.parentId!)?.name ?? ""} > ${c.name}`);
      const slugOf = (id: number | null) => (id != null ? categoryById.get(id)?.slug ?? null : null);
      const labelsByMerchant = new Map(
        labelRuleRows.map((r) => [r.merchantName.trim().toLowerCase(), r.label.trim().slice(0, 20)] as const),
      );

      const model = buildLearningModel(history);
      const learnedByIndex = new Map<number, Learned>();
      const askFor = new Map<string, { item: ClassifyItem; indexes: number[] }>();

      for (const i of missing) {
        const line = lines[i]!;
        const learned = learnedFor(model, line);
        learnedByIndex.set(i, learned);
        const ruleCategory = rules.category(line);
        const learnedCategory =
          learned.categoryId != null && categoryById.has(learned.categoryId) ? learned.categoryId : null;
        const categoryId = ruleCategory != null && categoryById.has(ruleCategory) ? ruleCategory : learnedCategory;
        sorted.set(i, {
          merchantName: rules.rename(line) ?? learned.merchantName,
          categoryId,
          categorySource: categoryId == null ? null : categoryId === ruleCategory ? "rule" : "learned",
          locked: categoryId != null && (categoryId === ruleCategory || learned.byUser),
          confidence: categoryId == null ? null : categoryId === ruleCategory ? 1 : learned.confidence,
          countryIso: learned.countryIso,
          isRecurring: learned.isRecurring ?? false,
          label: learned.label,
          note: learned.note,
        });
        if (categoryId != null) continue;

        // Unknown to history: one question per distinct descriptor, however many rows share it.
        const key = `${descriptorKey(line.description)}|${line.amount < 0 ? "-" : "+"}`;
        const entry = askFor.get(key);
        if (entry) entry.indexes.push(i);
        else {
          askFor.set(key, {
            indexes: [i],
            item: {
              description: line.description,
              amount: line.amount,
              currency: line.currency ?? meta.primary_currency,
              foreignCurrency: line.foreignCurrency,
              similar: nearestKnownMerchants(model, line.description, 3).map((m) => ({
                merchantName: m.merchantName,
                categorySlug: slugOf(m.categoryId),
              })),
            },
          });
        }
      }

      if (askFor.size > 0) {
        const groups = [...askFor.values()];
        const { results } = await classifyDescriptors(usage, {
          items: groups.map((g) => g.item),
          categoryLines,
          accountType: meta.account_type,
        });
        groups.forEach((group, g) => {
          const answer = results[g];
          if (!answer) return;
          const categoryId = answer.categorySlug ? idBySlug.get(answer.categorySlug) ?? null : null;
          for (const i of group.indexes) {
            const s = sorted.get(i)!;
            const learned = learnedByIndex.get(i)!;
            // A name the user's history already uses for this exact line wins over a fresh one.
            if (!(s.merchantName && learned.basis === "exact")) s.merchantName = answer.merchantName ?? s.merchantName;
            s.categoryId = categoryId;
            s.categorySource = categoryId != null ? "ai" : null;
            s.confidence = categoryId != null ? answer.confidence : null;
            s.countryIso = answer.countryIso ?? s.countryIso;
            if (learned.isRecurring == null) s.isRecurring = answer.isRecurring;
          }
        });
      }

      // Foreign-currency spend goes under Travel when the user has that on. A
      // category the user chose by hand, or by rule, is never overridden.
      const travelParents = new Set(
        allCategories
          .filter((c) => c.parentId == null && (c.name.toLowerCase() === "travel" || c.slug === "travel"))
          .map((c) => c.id),
      );
      const travelChildren = allCategories
        .filter((c) => c.parentId != null && travelParents.has(c.parentId))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      if (travelChildren.length > 0 && detectTravel === "Yes") {
        const other =
          travelChildren.find((c) => /\bother\b/i.test(c.name) || /\bother\b/.test(c.slug)) ??
          travelChildren[travelChildren.length - 1]!;
        const pickTravel = buildTravelMatcher(travelChildren, other.slug);
        const travelIds = new Set(travelChildren.map((c) => c.id));
        for (const i of missing) {
          const line = lines[i]!;
          const s = sorted.get(i)!;
          if (s.locked) continue;
          if (s.categoryId != null && travelIds.has(s.categoryId)) continue;
          const matches = isTravelOverrideMatch(
            { foreign_currency: line.foreignCurrency, base_currency: line.currency ?? meta.primary_currency },
            detectTravel,
            mainCurrency,
          );
          if (!matches) continue;
          const current = s.categoryId != null ? categoryById.get(s.categoryId) : null;
          const slug = pickTravel(current ? `${current.slug} ${current.name}` : s.merchantName ?? "");
          const id = idBySlug.get(slug.toLowerCase());
          if (id == null) continue;
          s.categoryId = id;
          s.categorySource = s.categorySource ?? "ai";
          s.confidence = s.confidence ?? 0.6;
        }
      }

      const labelLocked = new Set<number>();
      for (const i of missing) {
        const s = sorted.get(i)!;
        const nameKey = s.merchantName?.trim().toLowerCase();
        const ruleLabel = nameKey ? labelsByMerchant.get(nameKey) : undefined;
        if (ruleLabel) {
          s.label = ruleLabel;
          labelLocked.add(i);
        }
      }

      const travelCategoryIds = new Set<number>([...travelParents, ...travelChildren.map((c) => c.id)]);
      const homeCountry = (meta.country_iso ?? "").toUpperCase();
      const travelAt = (i: number, currentCountry: string | null) => {
        const line = lines[i]!;
        const s = sorted.get(i)!;
        return {
          description: line.description,
          merchantName: s.merchantName ?? line.description,
          foreignCurrency: line.foreignCurrency,
          baseCurrency: line.currency ?? meta.primary_currency,
          currentCountry,
          homeCountry,
          isTravel: s.categoryId != null && travelCategoryIds.has(s.categoryId),
        };
      };

      // A cleared country was a false home or a seller's office. Do not ask the model to put it back.
      const askCountry: number[] = [];
      for (const i of missing) {
        const s = sorted.get(i)!;
        const before = s.countryIso;
        const decision = decideTravelCountry(travelAt(i, before));
        if (decision.apply) s.countryIso = decision.countryIso;
        const isTravel = s.categoryId != null && travelCategoryIds.has(s.categoryId);
        const cleared = Boolean(before) && decision.apply && !s.countryIso;
        if (isTravel && !s.countryIso && !cleared) askCountry.push(i);
      }

      if (askCountry.length > 0) {
        const groups = new Map<string, number[]>();
        for (const i of askCountry) {
          const line = lines[i]!;
          const key = `${line.description.trim().toLowerCase()}|${line.foreignCurrency ?? ""}`;
          const list = groups.get(key);
          if (list) list.push(i);
          else groups.set(key, [i]);
        }
        const grouped = [...groups.values()];
        const guesses = await classifyTravelCountries(
          usage,
          grouped.map((indexes) => {
            const i = indexes[0]!;
            const line = lines[i]!;
            const s = sorted.get(i)!;
            return {
              description: line.description,
              merchantName: s.merchantName,
              currency: line.currency ?? meta.primary_currency,
              foreignCurrency: line.foreignCurrency,
            };
          }),
        );
        grouped.forEach((indexes, g) => {
          const guess = guesses[g];
          if (!guess || guess.confidence < 0.85 || !guess.countryIso) return;
          for (const i of indexes) {
            const country = countryFromModel(travelAt(i, null), guess.countryIso);
            if (country) sorted.get(i)!.countryIso = country;
          }
        });
      }

      for (const i of missing) {
        const s = sorted.get(i)!;
        s.label = travelRowLabel({
          isTravel: s.categoryId != null && travelCategoryIds.has(s.categoryId),
          countryIso: s.countryIso,
          label: s.label,
          labelLocked: labelLocked.has(i),
        });
      }
    }

    // ── Save ────────────────────────────────────────────────────────────────
    await setStage(statementId, "saving");
    const warningRuleRows = await resilientQuery(() =>
      db
        .select({ merchantName: merchantWarningRules.merchantName })
        .from(merchantWarningRules)
        .where(eq(merchantWarningRules.userId, userId)),
    ).catch(() => [] as { merchantName: string }[]);
    const warned = new Set(warningRuleRows.map((r) => r.merchantName.trim().toLowerCase()).filter(Boolean));

    const saved = await withUserLock(userId, async () => {
      // Match again now that no other import can write: this is the answer that counts.
      const final = reconcileLines({ incoming, ...(await loadLedger(userId, accountId, from, to, references)) });
      const rows = final.verdicts
        .map((verdict, i) => {
          if (verdict !== "new") return null;
          const line = lines[i]!;
          const s = sorted.get(i);
          const merchantName = s?.merchantName?.trim().toLowerCase().slice(0, 255) || undefined;
          const baseCurrency = line.currency ?? meta.primary_currency;
          const fx =
            line.foreignAmount && line.foreignAmount > 0 ? Math.abs(line.amount) / line.foreignAmount : null;
          return {
            userId,
            accountId,
            statementId,
            postedDate: line.postedDate,
            rawDescription: line.description,
            dedupeSignature: final.signatures[i]!,
            occurrenceIndex: final.occurrenceIndices[i]!,
            referenceId: line.reference ?? undefined,
            merchantName,
            categoryId: s?.categoryId ?? undefined,
            categorySource: s?.categorySource ?? undefined,
            categoryConfidence: s?.confidence != null ? s.confidence.toFixed(2) : undefined,
            baseAmount: line.amount.toString(),
            baseCurrency,
            foreignAmount: line.foreignAmount?.toString() ?? undefined,
            foreignCurrency: line.foreignAmount ? line.foreignCurrency ?? undefined : undefined,
            implicitFxRate: fx && Number.isFinite(fx) && fx < 1e6 ? fx.toFixed(6) : undefined,
            countryIso: s?.countryIso ?? (line.foreignCurrency ? undefined : meta.country_iso ?? undefined),
            isRecurring: s?.isRecurring ?? false,
            warningFlag: merchantName ? warned.has(merchantName) : false,
            label: s?.label ?? undefined,
            note: s?.note ? ef(s.note) ?? undefined : undefined,
            aiConfidence: s?.confidence != null ? s.confidence.toFixed(2) : undefined,
            balanceAfter: line.balance != null ? line.balance.toString() : undefined,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      let added = 0;
      const counts = { learned: 0, ai: 0, uncategorized: 0 };
      for (let i = 0; i < rows.length; i += 200) {
        const batch = rows.slice(i, i + 200);
        const inserted = await resilientQuery(() =>
          db
            .insert(transactions)
            .values(batch)
            .onConflictDoNothing({
              target: [transactions.accountId, transactions.dedupeSignature, transactions.occurrenceIndex],
            })
            .returning({ id: transactions.id, source: transactions.categorySource, categoryId: transactions.categoryId }),
        );
        added += inserted.length;
        for (const row of inserted) {
          if (row.categoryId == null) counts.uncategorized++;
          else if (row.source === "ai") counts.ai++;
          else counts.learned++;
        }
      }
      return { added, conflicts: rows.length - added, final, counts };
    });

    const summary: IngestSummary = {
      v: 1,
      method: read.method,
      found: rowsIn.length,
      added: saved.added,
      already: saved.final.counts.duplicate + saved.conflicts,
      deleted: saved.final.counts.deleted,
      skipped,
      unreadable: read.unreadable,
      learned: saved.counts.learned,
      ai: saved.counts.ai,
      uncategorized: saved.counts.uncategorized,
      verified: read.verified,
      partial: read.partial,
      updated: stmt.supersedesId != null,
      ...(span.interim ? { interim: true, asOf: span.asOf } : {}),
      ...(pendingCount > 0 ? { pending: pendingCount } : {}),
      aiCalls: usage.calls,
      costUsd: Number(aiCostUsd(LUNA_MODEL, usage).toFixed(5)),
    };

    // The statement's own count is what it holds now, not what this pass added:
    // a re-scan that finds nothing new must not make it look empty.
    await resilientRawSql(() => rawSql`
      UPDATE statements
      SET status = 'completed', stage = NULL, ai_error = NULL,
          ai_model = ${usage.calls > 0 ? LUNA_MODEL : null}, ai_processed_at = now(),
          account_id = ${accountId},
          transactions_imported = held.n,
          transactions_duplicate = GREATEST(0, ${summary.found} - held.n),
          period_start = ${meta.statement_period_start}, period_end = ${meta.statement_period_end},
          summary = ${JSON.stringify(summary)}::jsonb,
          file_data = NULL
      FROM (
        SELECT count(*)::int AS n FROM transactions
        WHERE statement_id = ${statementId} AND user_id = ${userId}
      ) AS held
      WHERE id = ${statementId}
    `);

    await Promise.all([
      saveRuleHits(userId, rules.hits),
      saved.added > 0 ? updateUserMainCurrency(userId).catch((err) => logServerError("ingest/main-currency", err)) : null,
    ]);
  } catch (err) {
    if (err instanceof PermanentIngestError) {
      await settleFailed(err.message);
    } else {
      // Anything else may pass on its own (model or network down, a database
      // hiccup), so the statement goes back in line until its tries run out.
      // Only the known, worded failures are shown; the rest is for the log.
      const worded = err instanceof TransientIngestError || err instanceof LockTimeoutError;
      if (!worded) logServerError(`process-statement/${statementId}`, err);
      await requeue(statementId, claimed.attempts, worded ? err.message : "Something went wrong while importing this file. Try again.");
      if (claimed.attempts >= MAX_ATTEMPTS) {
        await markUploadLogFailed(userId, stmt.fileName, stmt.fileSize, stmt.fileHash);
      }
    }
  } finally {
    if (usage.calls > 0) {
      logAiCost({
        userId,
        model: LUNA_MODEL,
        query: "ingest",
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedInputTokens: usage.cachedInputTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
      }).catch(() => {});
    }
  }
}
