/**
 * Statement-line text normalisation shared by the ingest pipeline.
 *
 * A bank prints the same merchant many ways ("AMZN MKTP SG*2K3LM9",
 * "AMZN Mktp SG 88213"). The descriptor key drops the parts that change per
 * purchase (ids, store numbers, dates) and keeps the words that name the
 * merchant, so history can be looked up without a model call.
 */

/** Card-rail and wallet prefixes that sit in front of the real merchant. */
const RAIL_PREFIX =
  /^\s*(?:paypal|pypl|pp|sq|sqc|tst|sp|dd|cko|zip|klarna|afterpay|gpay|google pay|apple pay|applepay|shopeepay|grabpay|alipay|wechat pay|stripe|sumup|izettle|zettle|toast|fave|atome)\s*\*+\s*/i;

/**
 * Bank-rail words that sit in front of the payee ("Inward DR - GIRO COLL
 * 8954… SP SERVICES"). They are not the merchant. Stripped only from the
 * front, so the reference number (already dropped) cannot hide the payee
 * behind a shared prefix.
 */
const LEADING_RAIL = new Set([
  "inward",
  "outward",
  "dr",
  "cr",
  "giro",
  "coll",
  "collection",
  "othr",
  "ibg",
  "ach",
  "paynow",
]);

/** Words that describe how a card was used, not who was paid. */
const LEADING_NOISE = new Set([
  "pos",
  "purchase",
  "debit",
  "card",
  "visa",
  "mastercard",
  "contactless",
  "eftpos",
  "nets",
  "paywave",
  "recurring",
  "online",
  "intl",
  "international",
  "trx",
  "txn",
]);

/** Legal-form and web tokens that add no merchant identity. */
const STOP_TOKENS = new Set([
  "pte",
  "ltd",
  "llc",
  "inc",
  "corp",
  "co",
  "gmbh",
  "sdn",
  "bhd",
  "plc",
  "pty",
  "sa",
  "srl",
  "bv",
  "the",
  "and",
  "of",
  "www",
  "com",
  "net",
  "org",
  "http",
  "https",
]);

export function normalizeLineText(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Letters and digits only. Punctuation and spacing never change this key. */
export function compactLine(raw: string): string {
  return normalizeLineText(raw).replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Merchant-naming words of a statement line, in order. Chunks that carry a
 * digit are dropped whole: they are ids, dates, or store numbers.
 */
export function descriptorTokens(raw: string): string[] {
  const text = normalizeLineText(raw).replace(RAIL_PREFIX, "");
  const chunks = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const words = chunks.filter(
    (c) => !/\p{N}/u.test(c) && c.length >= 2 && !STOP_TOKENS.has(c),
  );
  let start = 0;
  while (start < words.length - 1 && LEADING_NOISE.has(words[start]!)) start++;
  return words.slice(start);
}

const DESCRIPTOR_MAX_TOKENS = 4;

/**
 * Merchant-naming words with a leading bank rail removed. "Inward DR - GIRO
 * COLL {ref} AIA" and "… SP SERVICES" must not share a key: the reference is
 * dropped, so the payee has to become the start of the key.
 */
export function identityTokens(raw: string): string[] {
  const tokens = descriptorTokens(raw);
  let start = 0;
  while (start < tokens.length - 1 && LEADING_RAIL.has(tokens[start]!)) start++;
  return tokens.slice(start);
}

/**
 * Stable lookup key for "the same kind of line". Empty only when the line has
 * no letters at all; callers then fall back to {@link compactLine}.
 */
export function descriptorKey(raw: string): string {
  const tokens = identityTokens(raw);
  if (tokens.length === 0) return compactLine(raw).slice(0, 80);
  return tokens.slice(0, DESCRIPTOR_MAX_TOKENS).join(" ").slice(0, 80);
}

/** First merchant-naming word, used as a weaker brand-level signal. */
export function leadToken(raw: string): string | null {
  const lead = identityTokens(raw)[0];
  return lead && lead.length >= 3 ? lead : null;
}

/**
 * True when the display name shares a payee word with the statement line.
 * A shortening that shares no word ("amazon" for "AMZN MKTP") is false here.
 * Callers may still keep that shortening when every history row is the same
 * line. A different business ("sp services" on a line that says AIA) is false
 * and must not be copied.
 */
/** Words that describe the rail or the payment, not the business that was paid. */
const FILLER_TOKENS = new Set([
  ...LEADING_RAIL,
  "sala",
  "salary",
  "payment",
  "other",
  "fast",
  "service",
  "charge",
  "credit",
  "debit",
  "interest",
  "transfer",
  "bill",
  "billing",
  "fee",
  "fees",
  "misc",
  "plus",
  "general",
  "nets",
  "consumer",
  "card",
  "misc",
  "thru",
  "paymt",
  "pymt",
  "funds",
  "trf",
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
  "sgd",
  "usd",
  "eur",
  "gbp",
  "aud",
  "jpy",
  "cny",
  "hkd",
  "ron",
  "singapore",
  "hong",
  "kong",
  "italia",
  "italy",
  "dublin",
]);

/**
 * Payee words only. Rail and payment words are left out, so "AIA" stays and
 * "GIRO", "PAYNOW", and "Salary Payment" do not.
 */
export function substantiveTokens(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of identityTokens(raw)) {
    if (token.length < 3 || FILLER_TOKENS.has(token) || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

export function samePayee(description: string, merchantName: string): boolean {
  const line = new Set(identityTokens(description).filter((t) => !LEADING_RAIL.has(t)));
  const name = identityTokens(merchantName).filter((t) => !LEADING_RAIL.has(t));
  if (line.size === 0 || name.length === 0) return true;
  return name.some((t) => line.has(t));
}

/**
 * `PIB2605…` and `2605…` are one id. A letter prefix of 2–6 characters in
 * front of 12–22 digits is the same reference as the digits alone.
 */
function idsAgree(a: Set<string>, b: Set<string>): boolean {
  const expand = (ids: Set<string>) => {
    const out = new Set(ids);
    for (const id of ids) {
      const prefixed = /^[a-z]{2,6}(\d{12,22})$/.exec(id);
      if (prefixed?.[1]) out.add(prefixed[1]);
    }
    return out;
  };
  const ca = expand(a);
  const cb = expand(b);
  const [small, large] = ca.size <= cb.size ? [ca, cb] : [cb, ca];
  for (const id of small) if (!large.has(id)) return false;
  return true;
}

/** Digit-bearing chunks of three or more characters (ids, references). */
function idChunks(raw: string): Set<string> {
  const out = new Set<string>();
  for (const chunk of normalizeLineText(raw).split(/[^\p{L}\p{N}]+/u)) {
    if (chunk.length >= 3 && /\p{N}/u.test(chunk)) out.add(chunk);
  }
  return out;
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Sorensen-Dice similarity over character bigrams, 0..1. */
export function diceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const ga = bigrams(a);
  const gb = bigrams(b);
  let overlap = 0;
  for (const [g, n] of ga) overlap += Math.min(n, gb.get(g) ?? 0);
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

/**
 * True when two descriptions are the same printed statement line read twice
 * (a re-export, or a model transcribing a PDF with different spacing, case,
 * or a clipped tail). Callers must already have matched date and amount.
 *
 * Two lines whose ids disagree are never the same line: "GRAB*A-123" and
 * "GRAB*A-456" are two rides.
 */
export function sameStatementLine(a: string, b: string): boolean {
  const ca = compactLine(a);
  const cb = compactLine(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;

  const ia = idChunks(a);
  const ib = idChunks(b);
  if (ia.size > 0 && ib.size > 0 && !idsAgree(ia, ib)) return false;

  const [short, long] = ca.length <= cb.length ? [ca, cb] : [cb, ca];
  if (short.length >= 6 && long.includes(short)) return true;
  return diceSimilarity(ca, cb) >= 0.86;
}
