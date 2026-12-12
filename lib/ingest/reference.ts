/** Reject model mistakes: merchant name, raw description, or narrative copied as "reference". */
export function sanitizeAiReferenceId(
  ref: string | null | undefined,
  merchantName: string | null | undefined,
  rawDescription?: string | null,
): string | undefined {
  const t = ref?.trim();
  if (!t) return undefined;

  const collapsed = t.replace(/\s+/g, " ");
  if (collapsed.length > 128) return collapsed.slice(0, 128).trim() || undefined;

  // Must contain at least one digit - real bank references always do.
  if (!/\d/.test(collapsed)) return undefined;

  // Reject PAN / account-number shaped values (15–19 all-digit) - reused across lines.
  const compact = collapsed.replace(/[\s-]/g, "");
  const digitsOnly = compact.replace(/\D/g, "");
  if (
    digitsOnly.length >= 15 &&
    digitsOnly.length <= 19 &&
    digitsOnly.length === compact.length
  ) {
    return undefined;
  }
  // Reject masked account tails like xxxxxx3050
  if (/x{2,}/i.test(collapsed)) return undefined;
  // Short codes (< 12) are usually auth codes / shared bank codes, not unique txn ids.
  // Keep them out of reference_id storage; line signature + occurrence handles dedupe.
  if (collapsed.length < 12) return undefined;

  const strip = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const refStripped = strip(collapsed);
  if (refStripped.length < 3) return undefined;

  // Block if it matches merchant_name
  const m = merchantName?.trim();
  if (m) {
    if (collapsed.toLowerCase() === m.toLowerCase()) return undefined;
    const ms = strip(m);
    if (ms.length >= 3 && refStripped === ms) return undefined;
    // Block "merchant + number suffix" patterns like "AMAZON RETAIL SG" being kept
    // because of digits in the merchant code - check if ref is a substring of merchant or vice-versa
    if (ms.length >= 4 && refStripped.length >= 4) {
      if (refStripped.includes(ms) || ms.includes(refStripped)) return undefined;
    }
  }

  // Block if it matches raw_description (the AI sometimes echoes back the raw line)
  const rd = rawDescription?.trim();
  if (rd) {
    if (collapsed.toLowerCase() === rd.toLowerCase()) return undefined;
    const rds = strip(rd);
    if (rds.length >= 4 && refStripped === rds) return undefined;
  }

  return collapsed;
}
