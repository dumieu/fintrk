/**
 * Transaction-level dedupe helpers.
 *
 * File-level gating only skips byte-identical uploads (content SHA-256).
 * Every distinct statement byteset is processed; these helpers keep the
 * ledger waterproof when the same month is re-uploaded with more rows.
 */

/** Collapse AI / bank whitespace noise while keeping a stable comparison key. */
export function normalizeRawDescription(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Canonical amount string so 12.5 and 12.5000 share a signature. */
export function normalizeBaseAmount(amount: number | string): string {
  const n = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(n)) return "0.0000";
  return n.toFixed(4);
}

/**
 * Only treat a reference as a soft identity hint when it looks like a real
 * per-transaction bank id (ARN / FIT / long trace). Card PANs, masked
 * account tails, NRICs, and short auth codes are reused across many lines
 * and must NEVER unique-collapse the ledger.
 */
export function isStrongReferenceId(ref: string | null | undefined): boolean {
  const t = ref?.trim();
  if (!t) return false;
  if (t.length < 12 || t.length > 64) return false;
  if (/x{2,}/i.test(t)) return false;
  if (!/\d/.test(t)) return false;

  const compact = t.replace(/[\s-]/g, "");
  const digitsOnly = compact.replace(/\D/g, "");
  // 15–19 digit all-numeric strings are almost always PANs / account numbers.
  if (
    digitsOnly.length >= 15 &&
    digitsOnly.length <= 19 &&
    digitsOnly.length === compact.length
  ) {
    return false;
  }
  return true;
}

/**
 * Spellings of one bank reference. `PIB2605150339231952` and `2605150339231952`
 * are the same PayNow id. A bare 15–19 digit string stays a single alias so a
 * card number is never treated as that prefix.
 */
export function referenceAliases(reference: string): string[] {
  const compact = reference.replace(/[\s-]/g, "").toUpperCase();
  if (!compact) return [];
  const aliases = [compact];
  const prefixed = /^[A-Z]{2,6}(\d{12,22})$/.exec(compact);
  if (prefixed?.[1]) aliases.push(prefixed[1]);
  return aliases;
}

/** 12–22 digits and nothing else. These are not strong ids on their own. */
export function isBareDigitReference(reference: string | null | undefined): boolean {
  const compact = reference?.replace(/[\s-]/g, "") ?? "";
  return /^\d{12,22}$/.test(compact);
}

/**
 * The model often returns only the digits of a PayNow id. When the statement
 * line prints the letter prefix in front of those digits, that is the real id.
 */
export function recoverPrefixedReference(
  ref: string | null | undefined,
  rawDescription: string | null | undefined,
): string | undefined {
  const bare = ref?.replace(/[\s-]/g, "") ?? "";
  if (!/^\d{12,22}$/.test(bare) || !rawDescription) return undefined;
  const match = new RegExp(`(?:^|[^A-Za-z0-9])([A-Za-z]{2,6})${bare}(?![0-9])`, "i").exec(
    rawDescription,
  );
  return match?.[1] ? `${match[1].toUpperCase()}${bare}` : undefined;
}

/**
 * Line signature used with occurrence_index for unique ledger keys.
 * Stable across AI whitespace/case variance; occurrence keeps N identical lines.
 */
export function buildDedupeSignature(
  postedDate: string,
  baseAmount: number | string,
  rawDescription: string,
): string {
  return `${postedDate}|${normalizeBaseAmount(baseAmount)}|${normalizeRawDescription(rawDescription)}`;
}

/**
 * Assign occurrence indices within one extract so two identical lines on the
 * same day (same amount + description) are both kept: indices 0 and 1.
 * On a later re-upload with three such lines, only occurrence 2 is new.
 */
export function assignOccurrenceIndices(signatures: string[]): number[] {
  const counts = new Map<string, number>();
  return signatures.map((sig) => {
    const next = counts.get(sig) ?? 0;
    counts.set(sig, next + 1);
    return next;
  });
}
