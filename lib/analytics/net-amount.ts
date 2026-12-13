/** Cents, matching ROUND(..., 2) on spend totals. */
export function roundMoney(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

/**
 * Net money out of signed ledger amounts.
 * A charge of -100 and a refund of +30 is 70, not 130.
 * A negative result means refunds exceeded charges.
 */
export function netOutflow(signedAmounts: readonly number[]): number {
  let signed = 0;
  for (const amount of signedAmounts) {
    if (Number.isFinite(amount)) signed += amount;
  }
  return roundMoney(-signed);
}

/** Header figure. Keeps the sign so a net refund is not shown as spend. */
export function formatNetAmount(n: number): string {
  const rounded = roundMoney(n);
  const abs = Math.abs(rounded).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return rounded < 0 ? `-${abs}` : abs;
}
