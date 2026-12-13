import "server-only";

import { completeLunaJson, LunaError, type LunaFile, type LunaUsage } from "@/lib/openai-complete";
import { coerceAmount, coerceIsoDate, parseModelJson } from "@/lib/ai-statement-parse";
import { isTransientFetchError } from "@/lib/db";
import type { AccountMeta } from "./account";
import type { ColumnMapping, ExtractedRow } from "./grid";

/**
 * Every model call the import makes. Three small, separate jobs:
 *
 *  1. read a PDF or photo into rows (the only job that sees the document),
 *  2. name the columns of a spreadsheet export (a few sample rows, never the data),
 *  3. name and categorise descriptors the user's history has not seen before.
 *
 * Output is positional arrays, not objects: a row costs a fraction of the
 * tokens, and a cut-off reply still parses up to its last whole row.
 */

/** The model or network failed in a way that is worth trying again later. */
export class TransientIngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientIngestError";
  }
}

export type UsageTotals = LunaUsage & { calls: number };

export function emptyUsage(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, calls: 0 };
}

function addUsage(total: UsageTotals, usage: LunaUsage) {
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  total.cachedInputTokens += usage.cachedInputTokens;
  total.cacheWriteTokens += usage.cacheWriteTokens;
  total.calls++;
}

function isTransient(err: unknown): boolean {
  if (err instanceof LunaError) {
    return err.status === 408 || err.status === 409 || err.status === 429 || err.status >= 500;
  }
  return isTransientFetchError(err);
}

async function ask(
  usage: UsageTotals,
  input: Parameters<typeof completeLunaJson>[0],
): Promise<{ json: unknown | null; truncated: boolean }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await completeLunaJson(input);
      addUsage(usage, result.usage);
      let json: unknown | null = null;
      try {
        json = parseModelJson(result.text);
      } catch {
        json = null;
      }
      return { json, truncated: result.finishReason === "length" };
    } catch (err) {
      lastError = err;
      if (!isTransient(err)) throw err;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1) ** 2));
    }
  }
  throw new TransientIngestError(
    lastError instanceof Error ? lastError.message : "The AI service is not responding",
  );
}

// ─── Shared coercion ─────────────────────────────────────────────────────────

const ACCOUNT_TYPES = new Set(["checking", "savings", "credit", "investment", "unknown"]);
const NETWORKS = new Set(["visa", "mastercard", "amex", "discover", "jcb", "unionpay", "diners"]);

function text(value: unknown): string | null {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return null;
  const t = value.trim();
  return !t || /^null$/i.test(t) ? null : t;
}

/** Keep the statement's own line breaks. Collapse only padding spaces. */
function statementText(value: string | null): string | null {
  if (!value) return null;
  const t = value
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return t || null;
}

function currency(value: unknown): string | null {
  const t = text(value)?.toUpperCase().replace(/[^A-Z]/g, "") ?? "";
  return t.length === 3 ? t : null;
}

function iso2(value: unknown): string | null {
  const t = text(value)?.toUpperCase().replace(/[^A-Z]/g, "") ?? "";
  return t.length === 2 ? t : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export type PartialAccountMeta = Omit<AccountMeta, "primary_currency"> & {
  primary_currency: string | null;
};

function readAccount(input: unknown): PartialAccountMeta {
  const a = record(input);
  const typeRaw = (text(a.type) ?? "").toLowerCase();
  const type = typeRaw.includes("credit")
    ? "credit"
    : typeRaw.includes("sav")
      ? "savings"
      : /check|debit|current/.test(typeRaw)
        ? "checking"
        : ACCOUNT_TYPES.has(typeRaw)
          ? typeRaw
          : "unknown";
  const networkRaw = (text(a.network) ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const network = networkRaw.includes("master")
    ? "mastercard"
    : networkRaw.includes("american") || networkRaw === "amex"
      ? "amex"
      : NETWORKS.has(networkRaw)
        ? networkRaw
        : null;
  const lastFour = (text(a.last_four) ?? "").replace(/\D/g, "").slice(-4);
  return {
    institution_name: text(a.institution)?.slice(0, 120) ?? null,
    account_type: type as AccountMeta["account_type"],
    card_network: network,
    primary_currency: currency(a.currency),
    country_iso: iso2(a.country),
    statement_period_start: coerceIsoDate(a.period_start),
    statement_period_end: coerceIsoDate(a.period_end),
    masked_last_four: lastFour.length >= 2 ? lastFour : null,
    interim: a.interim === true,
    as_of: coerceIsoDate(a.as_of),
  };
}

const ACCOUNT_SHAPE = `"account":{"institution":string|null,"type":"checking"|"savings"|"credit"|"investment"|"unknown","network":"visa"|"mastercard"|"amex"|"discover"|"jcb"|"unionpay"|"diners"|null,"currency":"ISO 4217 code","country":"ISO 3166 alpha-2"|null,"period_start":"YYYY-MM-DD"|null,"period_end":"YYYY-MM-DD"|null,"last_four":"last 4 digits of the card or account number"|null,"interim":true|false,"as_of":"YYYY-MM-DD"|null}`;

const ACCOUNT_RULES = `ACCOUNT
- type: "credit" for a credit card statement (credit limit, minimum payment, statement balance). "checking" for a current, chequing, debit card or transaction account. "savings" for a savings account.
- A file name with CC_ or CARD suggests a credit card; ACC_ or ACCOUNT suggests a bank account.
- network: only for cards, from the printed brand or the first digit of a visible card number (4 visa, 5 or 2 mastercard, 3 amex/jcb/diners). null for a plain bank account.
- last_four: digits only. Never output a full card or account number.
- interim: true when this is NOT a closed statement but a view of a period still in progress: "transaction history", "recent transactions", "current activity", "unbilled transactions", "transactions since last statement", "month to date", an online banking print-out or screenshot, or a period with no closing balance or statement date. false for an issued statement of a finished period.
- as_of: the date the document says it was produced or is current to ("as of", "as at", "printed on", "generated on", "transactions up to"). null when it prints none. Never guess it from the rows.`;

// ─── 1. Read a document ──────────────────────────────────────────────────────

const EXTRACT_SYSTEM = `You read bank and card statements and return every transaction as JSON.

Return ONE JSON object:
{${ACCOUNT_SHAPE},
"totals":{"money_out":number|null,"money_in":number|null},
"rows":[[date,description,amount,foreign_amount,foreign_currency,reference], ...],
"done":true}

A row has six items. Add a seventh item, true, ONLY for a line the document itself marks as not posted yet: "pending", "authorised", "on hold", "processing", or a line listed under a heading such as "Pending transactions". Never add it for any other reason. "Unbilled" lines that have posted are not pending.

ROWS
- One row per money movement, in the order printed. Include every one, on every page.
- date: "YYYY-MM-DD". When a line prints two dates, use the transaction (purchase / value) date, not the posting date. Use the same choice for the whole statement. Take the year from the statement period. Decide day/month order from the statement's country and its other dates.
- description: every word the statement prints for that transaction, unchanged. Include the description, the payee, the city, and any comment, remark, message, or purpose on the following lines. Do not stop at the merchant name. Do not drop or shorten a comment. Keep a line break between the statement's own lines. Join only a word that is split across a line wrap.
- amount: a number in the account currency. NEGATIVE for money out (purchases, fees, withdrawals, payments made from an account). POSITIVE for money in (payments to a card, refunds, deposits, salary). "CR" on a card statement means money in.
- foreign_amount, foreign_currency: only when the line shows an original amount in another currency. Otherwise null.
- reference: a bank-issued transaction code printed on the line (Ref No, ARN, Trace, Transaction ID, FIT ID). null when the line has none. Never the merchant, never a card or account number.
- A line that shows two dates, wraps, or repeats a reference is still ONE row.
- Leave out everything that is not a transaction: headers, opening and closing balances, totals, minimum payment, credit limit, points, interest rate tables, adverts.

TOTALS
- money_out: the statement's own printed total of debits / purchases / withdrawals for the period, as a positive number. money_in: its printed total of credits / payments / deposits. null when the statement does not print that total. Never add them up yourself.

${ACCOUNT_RULES}

Set "done" to true only when the last transaction of the document is in "rows".`;

export type DocumentRead = {
  account: PartialAccountMeta;
  rows: ExtractedRow[];
  totals: { moneyOut: number | null; moneyIn: number | null };
  /** False when the model kept getting cut off and rows may be missing. */
  complete: boolean;
};

function readRows(input: unknown, period: { start: string | null; end: string | null }): ExtractedRow[] {
  if (!Array.isArray(input)) return [];
  const rows: ExtractedRow[] = [];
  for (const item of input) {
    let cells: unknown[];
    if (Array.isArray(item)) cells = item;
    else if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      cells = [
        o.date ?? o.posted_date,
        o.description ?? o.raw_description,
        o.amount ?? o.base_amount,
        o.foreign_amount,
        o.foreign_currency,
        o.reference ?? o.reference_id,
      ];
    } else continue;

    const postedDate = coerceIsoDate(cells[0], period);
    const description = statementText(text(cells[1]));
    const amount = coerceAmount(cells[2]);
    if (!postedDate || !description || amount === null || amount === 0) continue;
    const foreignAmount = coerceAmount(cells[3]);
    rows.push({
      postedDate,
      description: description.slice(0, 4000),
      amount,
      currency: null,
      foreignAmount: foreignAmount !== null && foreignAmount !== 0 ? Math.abs(foreignAmount) : null,
      foreignCurrency: currency(cells[4]),
      reference: text(cells[5]),
      balance: null,
      ...(cells[6] === true || cells[6] === "true" || (item && !Array.isArray(item) && (item as Record<string, unknown>).pending === true)
        ? { pending: true }
        : {}),
    });
  }
  return rows;
}

const sameRow = (a: ExtractedRow, b: ExtractedRow) =>
  a.postedDate === b.postedDate && a.amount === b.amount && a.description === b.description;

/** Add a continuation reply to what is already read, without repeating rows. */
function appendContinuation(have: ExtractedRow[], more: ExtractedRow[]): number {
  if (more.length === 0) return 0;
  const last = have[have.length - 1];
  let start = 0;
  if (last) {
    const at = more.findIndex((r) => sameRow(r, last));
    if (at >= 0) start = at + 1;
    // The model started over from the top: keep only what lies past our count.
    else if (have[0] && sameRow(more[0]!, have[0])) start = Math.min(more.length, have.length);
  }
  const fresh = more.slice(start);
  have.push(...fresh);
  return fresh.length;
}

const MAX_PASSES = 6;
const EXTRACT_MAX_TOKENS = 65536;

async function readWithModel(
  usage: UsageTotals,
  input: { fileName: string; file?: LunaFile; body?: string },
): Promise<DocumentRead> {
  const head = `File name: ${input.fileName}\n`;
  const body = input.body ? `\nStatement data:\n${input.body}` : "";
  let account: PartialAccountMeta | null = null;
  let totals = { moneyOut: null as number | null, moneyIn: null as number | null };
  const rows: ExtractedRow[] = [];
  let complete = false;
  let invalidReplies = 0;

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const last = rows[rows.length - 1];
    const instruction =
      pass === 0 || !last
        ? `${head}Return the JSON for this statement.${
            invalidReplies > 0 ? " Your last reply was not valid JSON. Return one JSON object only." : ""
          }${body}`
        : `${head}You already returned ${rows.length} rows. The last one was ${JSON.stringify([
            last.postedDate,
            last.description,
            last.amount,
          ])}. Return the JSON with ONLY the rows that come after it, in printed order. Set "done" to true when you reach the end of the document.${body}`;

    const { json, truncated } = await ask(usage, {
      system: EXTRACT_SYSTEM,
      user: instruction,
      file: input.file,
      temperature: 0,
      maxOutputTokens: EXTRACT_MAX_TOKENS,
    });

    if (json === null) {
      if (++invalidReplies >= 2) break;
      continue;
    }
    const root = Array.isArray(json) ? { rows: json } : record(json);
    if (!account && root.account) {
      account = readAccount(root.account);
      const t = record(root.totals);
      const out = coerceAmount(t.money_out);
      const inn = coerceAmount(t.money_in);
      totals = {
        moneyOut: out !== null && out !== 0 ? Math.abs(out) : null,
        moneyIn: inn !== null && inn !== 0 ? Math.abs(inn) : null,
      };
    }
    const period = {
      start: account?.statement_period_start ?? null,
      end: account?.statement_period_end ?? null,
    };
    const batch = readRows(root.rows ?? root.transactions, period);
    // A cut-off reply may end on a half-written row. Drop it; the next pass re-reads it.
    if (truncated && batch.length > 0) batch.pop();
    const added = rows.length === 0 ? (rows.push(...batch), batch.length) : appendContinuation(rows, batch);

    if (!truncated) {
      complete = true;
      break;
    }
    if (added === 0) break;
  }

  return {
    account: account ?? readAccount(null),
    rows,
    totals,
    complete,
  };
}

/** Read a PDF or image statement. */
export function readDocument(
  usage: UsageTotals,
  input: { fileName: string; file: LunaFile },
): Promise<DocumentRead> {
  return readWithModel(usage, input);
}

const TEXT_CHUNK_ROWS = 150;

/**
 * Last resort for a spreadsheet whose columns could not be named: hand the
 * rows to the model in slices. Each slice is small enough to never be cut off.
 */
export async function readGridWithModel(
  usage: UsageTotals,
  input: { fileName: string; grid: string[][] },
): Promise<DocumentRead> {
  const lines = input.grid
    .filter((row) => row.some((c) => c.trim()))
    .map((row) => row.map((c) => c.replace(/\s+/g, " ").trim()).join(" | "));
  const headLines = lines.slice(0, 12);
  const merged: DocumentRead = {
    account: readAccount(null),
    rows: [],
    totals: { moneyOut: null, moneyIn: null },
    complete: true,
  };
  for (let at = 0; at < lines.length; at += TEXT_CHUNK_ROWS) {
    const slice = lines.slice(at, at + TEXT_CHUNK_ROWS);
    const body = at === 0 ? slice.join("\n") : [...headLines, "...", ...slice].join("\n");
    const part = await readWithModel(usage, { fileName: input.fileName, body });
    if (at === 0) merged.account = part.account;
    // Later slices repeat the header lines for context; never re-add their rows.
    const fresh = at === 0 ? part.rows : part.rows.filter((r) => !merged.rows.slice(0, 40).some((h) => sameRow(h, r)));
    merged.rows.push(...fresh);
    merged.complete &&= part.complete;
  }
  return merged;
}

// ─── 2. Name the columns of an export ────────────────────────────────────────

const GRID_SYSTEM = `You are shown the first lines of a bank or card export (CSV or spreadsheet). Each line is "r<row>: [<column>] cell [<column>] cell ...". Say which account it is and which column holds what. Return ONE JSON object:

{${ACCOUNT_SHAPE},
"header_row": row number of the column header line, or -1 when there is none,
"columns":{"date":n,"description":[n,...],"amount":n|null,"debit":n|null,"credit":n|null,"type":n|null,"currency":n|null,"balance":n|null,"reference":n|null,"foreign_amount":n|null,"foreign_currency":n|null,"status":n|null},
"positive_is_spend":true|false,
"date_order":"DMY"|"MDY"}

COLUMNS
- date: the transaction date column. When there are two date columns, the transaction / purchase / value date, not the posting date.
- description: the text column(s) describing the transaction, in reading order.
- amount: use when ONE column holds the amount. debit and credit: use when money out and money in are in SEPARATE columns; then amount is null.
- type: a column of DR / CR or Debit / Credit markers next to a single amount column. Otherwise null.
- reference: a column of bank transaction codes. Not a card number. Otherwise null.
- status: a column saying whether each line is Posted or Pending. Otherwise null.
- positive_is_spend: for a single amount column, true when a purchase is printed as a positive number (common on card exports), false when a purchase is printed as a negative number.
- date_order: "DMY" when dates read day first, "MDY" when month first. For unambiguous formats (2026-03-09, 9 Mar 2026) answer "DMY".

${ACCOUNT_RULES}
- period_start, period_end: null unless printed above the header.`;

export type GridDescription = {
  account: PartialAccountMeta;
  mapping: ColumnMapping | null;
};

function columnIndex(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

export async function describeGrid(
  usage: UsageTotals,
  input: { fileName: string; grid: string[][]; headerRowGuess: number },
): Promise<GridDescription> {
  // The lines above the header, the header, and a handful of rows under it.
  const end = Math.min(input.grid.length, Math.max(14, input.headerRowGuess + 9));
  const start = Math.max(0, Math.min(input.headerRowGuess - 10, end - 24));
  const lines: string[] = [];
  for (let r = start; r < end; r++) {
    const row = input.grid[r] ?? [];
    const cells = row
      .map((c, i) => (c.trim() ? `[${i}] ${c.replace(/\s+/g, " ").trim().slice(0, 80)}` : ""))
      .filter(Boolean);
    if (cells.length > 0) lines.push(`r${r}: ${cells.join(" ")}`);
  }

  const { json } = await ask(usage, {
    system: GRID_SYSTEM,
    user: `File name: ${input.fileName}\n\n${lines.join("\n")}\n\nReturn the JSON.`,
    temperature: 0,
    maxOutputTokens: 900,
  });
  const root = record(json);
  const cols = record(root.columns);
  const date = columnIndex(cols.date);
  const description = (Array.isArray(cols.description) ? cols.description : [cols.description])
    .map(columnIndex)
    .filter((n): n is number => n !== null);
  const headerRow =
    typeof root.header_row === "number" && Number.isInteger(root.header_row) ? root.header_row : -1;

  const mapping: ColumnMapping | null =
    date === null || description.length === 0
      ? null
      : {
          headerRow,
          date,
          description,
          amount: columnIndex(cols.amount),
          debit: columnIndex(cols.debit),
          credit: columnIndex(cols.credit),
          type: columnIndex(cols.type),
          currency: columnIndex(cols.currency),
          balance: columnIndex(cols.balance),
          reference: columnIndex(cols.reference),
          foreignAmount: columnIndex(cols.foreign_amount),
          foreignCurrency: columnIndex(cols.foreign_currency),
          status: columnIndex(cols.status),
          positiveIsDebit: root.positive_is_spend === true,
          dateOrder: root.date_order === "MDY" ? "MDY" : "DMY",
        };
  if (mapping && (mapping.debit !== null || mapping.credit !== null)) mapping.amount = null;

  return { account: readAccount(root.account), mapping };
}

// ─── 3. Name and categorise new descriptors ──────────────────────────────────

export type ClassifyItem = {
  description: string;
  amount: number;
  currency: string;
  foreignCurrency: string | null;
  /** Names this user already uses for similar lines. */
  similar: { merchantName: string; categorySlug: string | null }[];
};

export type Classified = {
  merchantName: string | null;
  categorySlug: string | null;
  countryIso: string | null;
  isRecurring: boolean;
  confidence: number;
};

function classifySystem(categoryLines: string[]): string {
  return `You name and categorise bank transaction lines for a personal finance app. Return ONE JSON object:
{"r":[[index,merchant,category,country,recurring,confidence], ...]}
One entry per input line, same index.

- merchant: the business or counterparty as a person would say it, all lowercase ("AMZN*2847362" is "amazon", "UBER *EATS" is "uber eats", "SQ *BLUE BOTTLE 4411" is "blue bottle"). Drop store numbers, cities, card rails and codes. When a line is listed with "known:" names and one of them is the same business, use that exact name.
- category: exactly one slug from the list below. Read the whole line, not only the merchant: words like rent, salary, insurance, fuel, groceries decide it. When a "known:" name for the same business shows a category, use it.
- country: ISO 3166 alpha-2 where the purchase happened. Use a city, a card-terminal country code, or a currency that belongs to one country. null when unclear. EUR and USD alone are not a country. A booking site or an airline's home city is not where the money was spent.
- recurring: 1 when this is a subscription, rent, salary, insurance, loan or utility that repeats on a schedule. Otherwise 0.
- confidence: 0 to 1 for the category.

SPECIAL CASES (use when the slug exists in the list)
- card-payments: a payment that settles a credit card balance. On a card: money in such as "PAYMENT THANK YOU", "AUTOPAY", "ONLINE PAYMENT". On a bank account: money out such as "CREDIT CARD PAYMENT", "PAYMENT TO VISA". Never a purchase.
- atm-withdrawal-outflow: cash taken from an ATM ("ATM WDL", "CASH WITHDRAWAL", "RETRAIT DAB", "CAJERO", "GELDAUTOMAT").
- bank-fees: a fee or interest charged by the bank or card issuer ("ANNUAL FEE", "LATE FEE", "FINANCE CHARGE", "FOREIGN TRANSACTION FEE"). Not a fee charged by a merchant.

CATEGORIES (slug = group > name)
${categoryLines.join("\n")}`;
}

const CLASSIFY_BATCH = 100;
const CLASSIFY_CONCURRENCY = 4;

/**
 * Categorise descriptors history could not. A failed batch returns nulls for
 * its items, so the rows still import and can be categorised later.
 */
export async function classifyDescriptors(
  usage: UsageTotals,
  input: {
    items: ClassifyItem[];
    categoryLines: string[];
    accountType: string;
  },
): Promise<{ results: (Classified | null)[]; failed: number }> {
  const results: (Classified | null)[] = new Array(input.items.length).fill(null);
  if (input.items.length === 0) return { results, failed: 0 };
  const system = classifySystem(input.categoryLines);

  const batches: number[][] = [];
  for (let at = 0; at < input.items.length; at += CLASSIFY_BATCH) {
    batches.push(Array.from({ length: Math.min(CLASSIFY_BATCH, input.items.length - at) }, (_, i) => at + i));
  }

  let failed = 0;
  const runBatch = async (indexes: number[]) => {
    const lines = indexes.map((itemIndex, i) => {
      const item = input.items[itemIndex]!;
      const known = item.similar
        .slice(0, 3)
        .map((s) => (s.categorySlug ? `${s.merchantName} (${s.categorySlug})` : s.merchantName))
        .join("; ");
      const fx = item.foreignCurrency && item.foreignCurrency !== item.currency ? ` fx:${item.foreignCurrency}` : "";
      return `${i}. ${item.description.slice(0, 160)} | ${item.amount < 0 ? "out" : "in"} ${Math.abs(item.amount).toFixed(2)} ${item.currency}${fx}${known ? ` | known: ${known}` : ""}`;
    });
    try {
      const { json } = await ask(usage, {
        system,
        user: `Account type: ${input.accountType}\n\n${lines.join("\n")}\n\nReturn the JSON.`,
        temperature: 0,
        maxOutputTokens: Math.min(16000, 400 + indexes.length * 60),
      });
      const root = record(json);
      const list = Array.isArray(root.r) ? root.r : Array.isArray(json) ? json : [];
      for (const entry of list) {
        if (!Array.isArray(entry)) continue;
        const local = typeof entry[0] === "number" ? entry[0] : Number(entry[0]);
        const itemIndex = indexes[local];
        if (itemIndex === undefined) continue;
        const confidence = typeof entry[5] === "number" ? Math.min(1, Math.max(0, entry[5])) : 0.6;
        results[itemIndex] = {
          merchantName: text(entry[1])?.toLowerCase().slice(0, 255) ?? null,
          categorySlug: text(entry[2])?.toLowerCase() ?? null,
          countryIso: iso2(entry[3]),
          isRecurring: entry[4] === 1 || entry[4] === true || entry[4] === "1",
          confidence,
        };
      }
      failed += indexes.filter((i) => results[i] === null).length;
    } catch {
      failed += indexes.length;
    }
  };

  for (let at = 0; at < batches.length; at += CLASSIFY_CONCURRENCY) {
    await Promise.all(batches.slice(at, at + CLASSIFY_CONCURRENCY).map(runBatch));
  }
  return { results, failed };
}

// ─── 4. Country of a travel charge the statement did not already prove ───────

export type TravelCountryItem = {
  description: string;
  merchantName: string | null;
  currency: string;
  foreignCurrency: string | null;
};

export type TravelCountryGuess = {
  countryIso: string | null;
  confidence: number;
};

const TRAVEL_COUNTRY_SYSTEM = `You name the country where a travel purchase happened. Return ONE JSON object:
{"r":[[index,country,confidence], ...]}
One entry per input line, same index.

- country: ISO 3166 alpha-2 of the place the money was spent. Read the city, the shop, and a currency that belongs to one country.
- null when the line does not prove one country. EUR and USD are used in many countries. A booking site, an airline, or a car-rental brand's home city is the company's office, not the trip. The card's own country is not the trip unless the line names a place there.
- confidence: 0 to 1 that this is the country of the purchase. 0 when country is null.`;

/**
 * Asks where an unresolved travel charge happened. A failed batch leaves
 * those rows unlabeled, and the import still saves.
 */
export async function classifyTravelCountries(
  usage: UsageTotals,
  items: TravelCountryItem[],
): Promise<(TravelCountryGuess | null)[]> {
  const results: (TravelCountryGuess | null)[] = new Array(items.length).fill(null);
  if (items.length === 0) return results;

  const batches: number[][] = [];
  for (let at = 0; at < items.length; at += CLASSIFY_BATCH) {
    batches.push(Array.from({ length: Math.min(CLASSIFY_BATCH, items.length - at) }, (_, i) => at + i));
  }

  const runBatch = async (indexes: number[]) => {
    const lines = indexes.map((itemIndex, i) => {
      const item = items[itemIndex]!;
      const fx = item.foreignCurrency && item.foreignCurrency !== item.currency ? ` fx:${item.foreignCurrency}` : "";
      const merchant = item.merchantName ? ` | merchant: ${item.merchantName.slice(0, 80)}` : "";
      return `${i}. ${item.description.slice(0, 180)}${merchant} | ${item.currency}${fx}`;
    });
    try {
      const { json } = await ask(usage, {
        system: TRAVEL_COUNTRY_SYSTEM,
        user: `${lines.join("\n")}\n\nReturn the JSON.`,
        temperature: 0,
        maxOutputTokens: Math.min(8000, 200 + indexes.length * 24),
      });
      const root = record(json);
      const list = Array.isArray(root.r) ? root.r : Array.isArray(json) ? json : [];
      for (const entry of list) {
        if (!Array.isArray(entry)) continue;
        const local = typeof entry[0] === "number" ? entry[0] : Number(entry[0]);
        const itemIndex = indexes[local];
        if (itemIndex === undefined) continue;
        const confidence = typeof entry[2] === "number" ? Math.min(1, Math.max(0, entry[2])) : 0;
        results[itemIndex] = { countryIso: iso2(entry[1]), confidence };
      }
    } catch {
      // Leave this batch unlabeled. The rows still import.
    }
  };

  for (let at = 0; at < batches.length; at += CLASSIFY_CONCURRENCY) {
    await Promise.all(batches.slice(at, at + CLASSIFY_CONCURRENCY).map(runBatch));
  }
  return results;
}
