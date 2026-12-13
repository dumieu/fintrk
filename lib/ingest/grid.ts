import { coerceAmount } from "../ai-statement-parse";
import { isPendingStatus } from "./interim";

/**
 * Reads a spreadsheet or CSV export without a model.
 *
 * A bank export is a grid: a few lines about the account, one header row, then
 * one transaction per row. Finding the header and naming its columns is enough
 * to read every row exactly, however many there are. A model is only asked
 * when the header cannot be named with confidence, and then only for the
 * column layout, never for the rows.
 */

export type DateOrder = "DMY" | "MDY";

export type ColumnMapping = {
  /** Grid index of the header row; -1 when the export has no header. */
  headerRow: number;
  date: number;
  /** One or more text columns, joined in order. */
  description: number[];
  amount: number | null;
  debit: number | null;
  credit: number | null;
  /** Column holding DR / CR style markers for a single amount column. */
  type: number | null;
  currency: number | null;
  balance: number | null;
  reference: number | null;
  foreignAmount: number | null;
  foreignCurrency: number | null;
  /** Column saying whether a line has posted. Absent on layouts saved before it existed. */
  status?: number | null;
  /** Single amount column only: positive numbers are money out. */
  positiveIsDebit: boolean;
  dateOrder: DateOrder;
};

export type ExtractedRow = {
  postedDate: string;
  description: string;
  /** Signed: negative is money out. */
  amount: number;
  currency: string | null;
  foreignAmount: number | null;
  foreignCurrency: string | null;
  reference: string | null;
  balance: number | null;
  /** The document marks this line as not posted yet. */
  pending?: boolean;
};

/** How sure the sign of a single amount column is. */
export type SignEvidence = "explicit" | "wording" | "majority" | "none";

export type GridHints = {
  lastFour: string | null;
  currency: string | null;
  accountType: "checking" | "savings" | "credit" | null;
};

export type GridAnalysis = {
  mapping: ColumnMapping | null;
  signEvidence: SignEvidence;
  /** Stable key for this export layout; "" when there is no header row. */
  headerSignature: string;
  /** Text above the header row: account name, number, period. */
  preamble: string[];
  hints: GridHints;
};

export type GridRows = {
  rows: ExtractedRow[];
  /** Rows under the header that carry any content. */
  dataRows: number;
  /** Rows with a date or an amount that could not be read as a transaction. */
  unreadable: number;
  /** Rows the export marks as not posted yet. They are left out of `rows`. */
  pending: number;
};

type Role =
  | "dateTxn"
  | "datePost"
  | "dateAny"
  | "description"
  | "descriptionExtra"
  | "amount"
  | "debit"
  | "credit"
  | "balance"
  | "currency"
  | "reference"
  | "type"
  | "status"
  | "foreignAmount"
  | "foreignCurrency";

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

export function normalizeHeader(cell: string): string {
  return cell
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const ROLE_PATTERNS: [Role, RegExp][] = [
  ["foreignAmount", /^(foreign|original|orig|fcy|transaction currency)( currency)? (amount|amt)$|^amount in foreign currency$/],
  ["foreignCurrency", /^(foreign|original|orig|transaction) (currency|ccy)$|^fcy$/],
  ["dateTxn", /^(transaction|trans|tran|txn|purchase|sale|trade|effective) date$|^date( of transaction)?$|^datum$|^fecha( de operacion)?$|^data( operazione)?$|^date operation$/],
  ["datePost", /^(posting|posted|post|booking|settlement|settled|value|process|processed|processing|entry) date$|^valuta$|^wertstellung$|^buchungstag$/],
  ["debit", /^(debit|debits|debit amount|debit amt|withdrawal|withdrawals|withdrawal amount|paid out|money out|dr|outflow|spent|soll|sortie|debito|cargo|af)( [a-z]{3})?$/],
  ["credit", /^(credit|credits|credit amount|credit amt|deposit|deposits|deposit amount|paid in|money in|cr|inflow|received|haben|entree|credito|abono|bij)( [a-z]{3})?$/],
  ["balance", /balance|saldo|solde|kontostand/],
  ["amount", /^(transaction |billing |local |net |total |base )?(amount|amt|betrag|montant|importe|importo|bedrag|value)( [a-z]{3})?( in [a-z ]+)?$/],
  ["currency", /^(currency|ccy|curr|currency code|wahrung|devise|moneda)$/],
  ["type", /^(type|transaction type|dr cr|cr dr|debit credit|credit debit|indicator|d c)$/],
  ["status", /^(status|transaction status|txn status|posting status|state|cleared|pending)$/],
  ["reference", /^(reference|ref|ref no|reference no|reference number|transaction id|txn id|trans id|transaction reference|cheque no|cheque number|check no|check number|fitid|id)$/],
  ["descriptionExtra", /^(description 2|memo|note|notes|additional info|additional details|details 2|extended details|remarks|remark|narrative 2|comment|comments|your comment|your comments|client reference|payment details|payment detail|message|purpose|transaction remarks)$/],
  ["description", /^(description|description 1|desc|details|transaction details|transaction description|narrative|narration|particulars|payee|merchant|merchant name|name|transaction|text|beschreibung|verwendungszweck|buchungstext|libelle|concepto|descripcion|descrizione|omschrijving)$/],
  ["dateAny", /\b(date|datum|fecha)\b/],
];

function headerRole(cell: string): Role | null {
  const h = normalizeHeader(cell);
  if (!h || h.length > 48) return null;
  for (const [role, pattern] of ROLE_PATTERNS) if (pattern.test(h)) return role;
  return null;
}

function realIso(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function expandYear(raw: string): number {
  const n = Number(raw);
  if (raw.length === 4) return n;
  return n >= 70 ? 1900 + n : 2000 + n;
}

const NUMERIC_DATE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/;

/** Parse one date cell. `order` settles 03/04/2026; unambiguous shapes ignore it. */
export function parseDateCell(raw: string, order: DateOrder): string | null {
  const s = raw.trim();
  if (!s) return null;

  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s);
  if (iso) return realIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (compact) return realIso(Number(compact[1]), Number(compact[2]), Number(compact[3]));

  const numeric = NUMERIC_DATE.exec(s);
  if (numeric) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const year = expandYear(numeric[3]!);
    if (a > 12) return realIso(year, b, a);
    if (b > 12) return realIso(year, a, b);
    return order === "DMY" ? realIso(year, b, a) : realIso(year, a, b);
  }

  const dmy = /^(\d{1,2})[ .\-/]*([A-Za-z]{3,9})\.?[ .\-/,]*(\d{4}|\d{2})(?!\d)/.exec(s);
  if (dmy) {
    const month = MONTHS[dmy[2]!.slice(0, 3).toLowerCase()];
    return month ? realIso(expandYear(dmy[3]!), month, Number(dmy[1])) : null;
  }

  const mdy = /^([A-Za-z]{3,9})\.?[ .\-/]*(\d{1,2})(?:st|nd|rd|th)?,?[ .\-/]+(\d{4}|\d{2})(?!\d)/.exec(s);
  if (mdy) {
    const month = MONTHS[mdy[1]!.slice(0, 3).toLowerCase()];
    return month ? realIso(expandYear(mdy[3]!), month, Number(mdy[2])) : null;
  }

  // Excel serial day (a date cell that reached us as a bare number).
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial >= 32874 && serial <= 73415) {
      const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return realIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
  }
  return null;
}

/**
 * Day-first or month-first, decided over the whole column: one cell with a
 * part above 12 settles it; otherwise the reading that spans fewer days wins,
 * because one statement covers weeks, not a scattered year.
 */
export function inferDateOrder(cells: string[], preferred: DateOrder): DateOrder {
  let dmyVotes = 0;
  let mdyVotes = 0;
  for (const cell of cells) {
    const m = NUMERIC_DATE.exec(cell.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dmyVotes++;
    else if (Number(m[2]) > 12) mdyVotes++;
  }
  if (dmyVotes > 0 && mdyVotes === 0) return "DMY";
  if (mdyVotes > 0 && dmyVotes === 0) return "MDY";
  if (dmyVotes > 0 || mdyVotes > 0) return dmyVotes >= mdyVotes ? "DMY" : "MDY";

  const span = (order: DateOrder): number => {
    let min = Infinity;
    let max = -Infinity;
    for (const cell of cells) {
      const iso = parseDateCell(cell, order);
      if (!iso) continue;
      const t = Date.parse(iso);
      if (t < min) min = t;
      if (t > max) max = t;
    }
    return max >= min ? (max - min) / 86400000 : Infinity;
  };
  const dmySpan = span("DMY");
  const mdySpan = span("MDY");
  if (Math.abs(dmySpan - mdySpan) > 20) return dmySpan < mdySpan ? "DMY" : "MDY";
  return preferred;
}

/** Amount cell to a number. Handles 1,234.56 / 1.234,56 / (12.00) / 12.00- / 12.00 DR. */
export function parseAmountCell(raw: string): number | null {
  let s = raw.trim();
  if (!s) return null;
  const trailingMinus = /^(.*\d)\s*-$/.exec(s);
  if (trailingMinus) s = `-${trailingMinus[1]}`;
  return coerceAmount(s);
}

function looksLikeDate(cell: string): boolean {
  return parseDateCell(cell, "DMY") !== null || parseDateCell(cell, "MDY") !== null;
}

function cell(row: string[] | undefined, idx: number | null): string {
  if (!row || idx === null || idx < 0) return "";
  return (row[idx] ?? "").trim();
}

function isBlankRow(row: string[]): boolean {
  return row.every((c) => !c || !c.trim());
}

const CARD_PAYMENT_WORDING =
  /payment[\s-]*(received|thank\s*you)|thank\s*you\s*for\s*your\s*payment|autopay\s*payment/i;
const MONEY_IN_WORDING = /\b(salary|payroll|refund|cashback|cash back|interest (paid|earned|credit))\b/i;

function findHeaderRow(grid: string[][]): { index: number; roles: (Role | null)[] } | null {
  const limit = Math.min(grid.length, 60);
  for (let r = 0; r < limit; r++) {
    const roles = grid[r]!.map(headerRole);
    const has = (role: Role) => roles.includes(role);
    const hasDate = has("dateTxn") || has("datePost") || has("dateAny");
    const hasMoney = has("amount") || has("debit") || has("credit");
    if (hasDate && hasMoney) return { index: r, roles };
  }
  return null;
}

function firstIndex(roles: (Role | null)[], role: Role): number | null {
  const i = roles.indexOf(role);
  return i >= 0 ? i : null;
}

function allIndexes(roles: (Role | null)[], role: Role): number[] {
  const out: number[] = [];
  roles.forEach((r, i) => {
    if (r === role) out.push(i);
  });
  return out;
}

function readHints(preamble: string[], headerCells: string[], fileName: string): GridHints {
  const text = preamble.join("\n");
  let lastFour: string | null = null;
  const masked = /[xX*\u2022]{2,}[\s-]*(\d{4})\b/.exec(text) ?? /ending(?: in)?\s*(\d{4})\b/i.exec(text);
  if (masked) lastFour = masked[1]!;
  if (!lastFour) {
    const labelled = /(?:account|card|acct)[^\n\d]{0,30}((?:\d[\s-]?){6,24})/i.exec(text);
    const digits = labelled?.[1]?.replace(/\D/g, "") ?? "";
    if (digits.length >= 6) lastFour = digits.slice(-4);
  }

  let currency: string | null = null;
  const labelledCurrency = /currency[^A-Za-z\n]{0,6}([A-Z]{3})\b/.exec(text);
  if (labelledCurrency) currency = labelledCurrency[1]!;
  if (!currency) {
    for (const h of headerCells) {
      const m = /\b(?:amount|debit|credit|balance)\s*\(?([A-Z]{3})\)?$/i.exec(h.trim());
      if (m) {
        currency = m[1]!.toUpperCase();
        break;
      }
    }
  }

  let accountType: GridHints["accountType"] = null;
  const haystack = `${fileName}\n${text}`;
  if (/\bACC[_\s]?TXN\b|ACCOUNT[_\s]?(TXN|STATEMENT)|\b(savings|current|checking|chequing) account\b/i.test(haystack)) {
    accountType = /\bsavings account\b/i.test(haystack) ? "savings" : "checking";
  } else if (/\bCC[_\s]?TXN\b|CARD[_\s]?TXN|credit\s*card|card statement/i.test(haystack)) {
    accountType = "credit";
  }
  return { lastFour, currency, accountType };
}

/** Find the header row, name its columns, and decide the sign convention. */
export function analyzeGrid(
  grid: string[][],
  options: { fileName?: string; preferredDateOrder?: DateOrder } = {},
): GridAnalysis {
  const fileName = options.fileName ?? "";
  const preferred = options.preferredDateOrder ?? "DMY";
  const header = findHeaderRow(grid);

  if (!header) {
    return {
      mapping: inferHeaderless(grid, preferred),
      signEvidence: "none",
      headerSignature: "",
      preamble: [],
      hints: readHints([], [], fileName),
    };
  }

  const { roles } = header;
  const headerCells = grid[header.index]!;
  const preamble = grid
    .slice(0, header.index)
    .map((row) => row.map((c) => c.trim()).filter(Boolean).join(" "))
    .filter(Boolean);
  const hints = readHints(preamble, headerCells, fileName);
  const body = grid.slice(header.index + 1).filter((row) => !isBlankRow(row));

  const date =
    firstIndex(roles, "dateTxn") ?? firstIndex(roles, "datePost") ?? firstIndex(roles, "dateAny");
  const description = [...allIndexes(roles, "description"), ...allIndexes(roles, "descriptionExtra")];
  const debit = firstIndex(roles, "debit");
  const credit = firstIndex(roles, "credit");
  const amount = debit !== null || credit !== null ? null : firstIndex(roles, "amount");
  const type = firstIndex(roles, "type");

  if (date === null) {
    return { mapping: null, signEvidence: "none", headerSignature: "", preamble, hints };
  }

  // No named description column: take the widest text column that has no role.
  if (description.length === 0) {
    let best = -1;
    let bestLen = 0;
    const width = Math.max(...body.slice(0, 200).map((r) => r.length), headerCells.length);
    for (let c = 0; c < width; c++) {
      if (roles[c]) continue;
      const sample = body.slice(0, 200).map((r) => cell(r, c));
      const textual = sample.filter((v) => v && parseAmountCell(v) === null && !looksLikeDate(v));
      const avg = textual.reduce((n, v) => n + v.length, 0) / Math.max(1, sample.length);
      if (avg > bestLen) {
        bestLen = avg;
        best = c;
      }
    }
    if (best >= 0) description.push(best);
  }
  if (description.length === 0) {
    return { mapping: null, signEvidence: "none", headerSignature: "", preamble, hints };
  }

  const dateOrder = inferDateOrder(body.map((r) => cell(r, date)), preferred);

  let signEvidence: SignEvidence = "explicit";
  let positiveIsDebit = false;
  if (amount !== null) {
    const typed =
      type !== null &&
      body.filter((r) => /^(dr|cr|debit|credit|d|c)$/i.test(cell(r, type))).length >= body.length * 0.8;
    if (!typed) {
      const decided = decideSign(body, amount, description, hints.accountType);
      signEvidence = decided.evidence;
      positiveIsDebit = decided.positiveIsDebit;
    }
  }

  const mapping: ColumnMapping = {
    headerRow: header.index,
    date,
    description,
    amount,
    debit,
    credit,
    type: amount !== null ? type : null,
    currency: firstIndex(roles, "currency"),
    balance: firstIndex(roles, "balance"),
    reference: firstIndex(roles, "reference"),
    foreignAmount: firstIndex(roles, "foreignAmount"),
    foreignCurrency: firstIndex(roles, "foreignCurrency"),
    status: firstIndex(roles, "status"),
    positiveIsDebit,
    dateOrder,
  };

  const headerSignature = headerCells
    .map(normalizeHeader)
    .filter(Boolean)
    .join("|")
    .slice(0, 240);

  return { mapping, signEvidence, headerSignature, preamble, hints };
}

function decideSign(
  body: string[][],
  amountCol: number,
  descriptionCols: number[],
  accountType: GridHints["accountType"],
): { positiveIsDebit: boolean; evidence: SignEvidence } {
  let negatives = 0;
  let positives = 0;
  let wordingSaysFlip = 0;
  let wordingSaysKeep = 0;
  for (const row of body) {
    const value = parseAmountCell(cell(row, amountCol));
    if (value === null || value === 0) continue;
    if (value < 0) negatives++;
    else positives++;
    const text = descriptionCols.map((c) => cell(row, c)).join(" ");
    // A card payment or a salary is money in. Its printed sign tells us the convention.
    const moneyIn =
      MONEY_IN_WORDING.test(text) || (accountType !== "checking" && CARD_PAYMENT_WORDING.test(text));
    if (moneyIn) {
      if (value < 0) wordingSaysFlip++;
      else wordingSaysKeep++;
    }
  }
  if (wordingSaysFlip + wordingSaysKeep > 0 && wordingSaysFlip !== wordingSaysKeep) {
    return { positiveIsDebit: wordingSaysFlip > wordingSaysKeep, evidence: "wording" };
  }
  if (negatives === 0 && positives === 0) return { positiveIsDebit: false, evidence: "none" };
  // Spending lines outnumber income lines on almost every statement.
  return { positiveIsDebit: positives > negatives, evidence: "majority" };
}

/** Exports with no header row: name columns from what their cells look like. */
function inferHeaderless(grid: string[][], preferred: DateOrder): ColumnMapping | null {
  const body = grid.filter((row) => !isBlankRow(row));
  if (body.length < 2) return null;
  const width = Math.max(...body.map((r) => r.length));
  const sample = body.slice(0, 400);

  const stats = Array.from({ length: width }, (_, c) => {
    let dates = 0;
    let numbers = 0;
    let filled = 0;
    let textLen = 0;
    for (const row of sample) {
      const v = cell(row, c);
      if (!v) continue;
      filled++;
      if (looksLikeDate(v)) dates++;
      else if (parseAmountCell(v) !== null && /\d/.test(v) && !/[A-Za-z]{3,}/.test(v)) numbers++;
      else textLen += v.length;
    }
    return { c, dates, numbers, filled, textLen };
  });

  const dateCol = stats
    .filter((s) => s.dates >= sample.length * 0.7)
    .sort((a, b) => b.dates - a.dates)[0];
  if (!dateCol) return null;
  const numeric = stats.filter((s) => s.c !== dateCol.c && s.numbers >= sample.length * 0.3);
  const textCol = stats
    .filter((s) => s.c !== dateCol.c && !numeric.includes(s))
    .sort((a, b) => b.textLen - a.textLen)[0];
  if (!textCol || textCol.textLen === 0 || numeric.length === 0) return null;

  let amount: number | null = null;
  let debit: number | null = null;
  let credit: number | null = null;
  let balance: number | null = null;
  if (numeric.length === 1) {
    amount = numeric[0]!.c;
  } else {
    const [first, second, third] = numeric;
    const bothFilled = sample.filter((r) => cell(r, first!.c) && cell(r, second!.c)).length;
    if (bothFilled <= sample.length * 0.1) {
      debit = first!.c;
      credit = second!.c;
      balance = third?.c ?? null;
    } else {
      amount = first!.c;
      balance = second!.c;
    }
  }

  const positiveIsDebit =
    amount !== null ? decideSign(body, amount, [textCol.c], null).positiveIsDebit : false;

  return {
    headerRow: -1,
    date: dateCol.c,
    description: [textCol.c],
    amount,
    debit,
    credit,
    type: null,
    currency: null,
    balance,
    reference: null,
    foreignAmount: null,
    foreignCurrency: null,
    positiveIsDebit,
    dateOrder: inferDateOrder(body.map((r) => cell(r, dateCol.c)), preferred),
  };
}

const FOOTER_WORDING = /\b(total|balance|page|statement|carried|brought|subtotal|summary)\b/i;

/** Read every row under the header with a known column layout. */
export function readGridRows(grid: string[][], mapping: ColumnMapping): GridRows {
  const rows: ExtractedRow[] = [];
  let dataRows = 0;
  let unreadable = 0;
  let pending = 0;
  const statusCol = mapping.status ?? null;

  for (let r = mapping.headerRow + 1; r < grid.length; r++) {
    const row = grid[r]!;
    if (isBlankRow(row)) continue;
    dataRows++;

    const dateText = cell(row, mapping.date);
    const postedDate = dateText ? parseDateCell(dateText, mapping.dateOrder) : null;
    const description = mapping.description
      .map((c) => cell(row, c))
      .filter(Boolean)
      .join("\n")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    let amount: number | null = null;
    if (mapping.amount !== null) {
      const value = parseAmountCell(cell(row, mapping.amount));
      if (value !== null) {
        const marker = cell(row, mapping.type).toLowerCase();
        if (/^(dr|debit|d)$/.test(marker)) amount = -Math.abs(value);
        else if (/^(cr|credit|c)$/.test(marker)) amount = Math.abs(value);
        else amount = mapping.positiveIsDebit ? -value : value;
      }
    } else {
      const out = parseAmountCell(cell(row, mapping.debit));
      const inn = parseAmountCell(cell(row, mapping.credit));
      if (out !== null || inn !== null) amount = Math.abs(inn ?? 0) - Math.abs(out ?? 0);
    }

    if (!postedDate && amount === null) {
      // A wrapped description line belongs to the row above it.
      const onlyText =
        description &&
        !FOOTER_WORDING.test(description) &&
        row.every((c, i) => !c.trim() || mapping.description.includes(i));
      const prev = rows[rows.length - 1];
      if (onlyText && prev) prev.description = `${prev.description} ${description}`;
      continue;
    }
    if (!postedDate || amount === null || !description) {
      // Totals and balance lines carry an amount but no date; they are not transactions.
      if (postedDate || (amount !== null && !FOOTER_WORDING.test(row.join(" ")))) unreadable++;
      continue;
    }
    if (amount === 0) continue;
    /* Not posted yet: it comes back with its final date and amount. */
    if (statusCol !== null && isPendingStatus(cell(row, statusCol))) {
      pending++;
      continue;
    }

    const currencyCell = cell(row, mapping.currency).toUpperCase();
    const foreignCurrencyCell = cell(row, mapping.foreignCurrency).toUpperCase();
    const foreignAmount = parseAmountCell(cell(row, mapping.foreignAmount));
    const reference = cell(row, mapping.reference);

    rows.push({
      postedDate,
      description,
      amount,
      currency: /^[A-Z]{3}$/.test(currencyCell) ? currencyCell : null,
      foreignAmount: foreignAmount !== null && foreignAmount !== 0 ? Math.abs(foreignAmount) : null,
      foreignCurrency: /^[A-Z]{3}$/.test(foreignCurrencyCell) ? foreignCurrencyCell : null,
      reference: reference || null,
      balance: parseAmountCell(cell(row, mapping.balance)),
    });
  }
  return { rows, dataRows, unreadable, pending };
}

/** Share of content rows that became transactions. 1 means every row was read. */
export function readRate(result: GridRows): number {
  const readable = result.rows.length + result.unreadable;
  return readable === 0 ? 0 : result.rows.length / readable;
}

/** Reject a column layout whose indexes do not exist in this grid. */
export function mappingFitsGrid(mapping: ColumnMapping, grid: string[][]): boolean {
  const width = Math.max(0, ...grid.slice(0, 200).map((r) => r.length));
  const inRange = (i: number | null) => i === null || (Number.isInteger(i) && i >= 0 && i < width);
  if (!Number.isInteger(mapping.date) || mapping.date < 0 || mapping.date >= width) return false;
  if (mapping.description.length === 0 || !mapping.description.every((i) => inRange(i))) return false;
  if (mapping.amount === null && mapping.debit === null && mapping.credit === null) return false;
  if (mapping.headerRow < -1 || mapping.headerRow >= grid.length) return false;
  return [
    mapping.amount, mapping.debit, mapping.credit, mapping.type, mapping.currency,
    mapping.balance, mapping.reference, mapping.foreignAmount, mapping.foreignCurrency,
    mapping.status ?? null,
  ].every(inRange);
}
