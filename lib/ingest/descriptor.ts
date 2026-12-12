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
 * Stable lookup key for "the same kind of line". Empty only when the line has
 * no letters at all; callers then fall back to {@link compactLine}.
 */
export function descriptorKey(raw: string): string {
  const tokens = descriptorTokens(raw);
  if (tokens.length === 0) return compactLine(raw).slice(0, 80);
  return tokens.slice(0, DESCRIPTOR_MAX_TOKENS).join(" ").slice(0, 80);
}

/** First merchant-naming word, used as a weaker brand-level signal. */
export function leadToken(raw: string): string | null {
  const tokens = descriptorTokens(raw);
  const lead = tokens[0];
  return lead && lead.length >= 3 ? lead : null;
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
  if (ia.size > 0 && ib.size > 0) {
    const [small, large] = ia.size <= ib.size ? [ia, ib] : [ib, ia];
    for (const id of small) if (!large.has(id)) return false;
  }

  const [short, long] = ca.length <= cb.length ? [ca, cb] : [cb, ca];
  if (short.length >= 6 && long.includes(short)) return true;
  return diceSimilarity(ca, cb) >= 0.86;
}
