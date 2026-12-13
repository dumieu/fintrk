/**
 * The original charge printed on a statement line, when it is not the
 * account currency. "EUR 5,422.38" and "RON 35.00" are that charge.
 * Month tokens and reference numbers are not.
 */

const ISO_CURRENCY = new Set([
  "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN",
  "BAM", "BBD", "BDT", "BGN", "BHD", "BIF", "BMD", "BND", "BOB", "BRL",
  "BSD", "BTN", "BWP", "BYN", "BZD", "CAD", "CDF", "CHF", "CLP", "CNY",
  "COP", "CRC", "CUP", "CVE", "CZK", "DJF", "DKK", "DOP", "DZD", "EGP",
  "ERN", "ETB", "EUR", "FJD", "FKP", "GBP", "GEL", "GHS", "GIP", "GMD",
  "GNF", "GTQ", "GYD", "HKD", "HNL", "HRK", "HTG", "HUF", "IDR", "ILS",
  "INR", "IQD", "IRR", "ISK", "JMD", "JOD", "JPY", "KES", "KGS", "KHR",
  "KMF", "KRW", "KWD", "KYD", "KZT", "LAK", "LBP", "LKR", "LRD", "LSL",
  "LYD", "MAD", "MDL", "MGA", "MKD", "MMK", "MNT", "MOP", "MRU", "MUR",
  "MVR", "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK", "NPR",
  "NZD", "OMR", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "PYG", "QAR",
  "RON", "RSD", "RUB", "RWF", "SAR", "SBD", "SCR", "SDG", "SEK", "SGD",
  "SHP", "SLE", "SOS", "SRD", "STN", "SYP", "SZL", "THB", "TJS", "TMT",
  "TND", "TOP", "TRY", "TTD", "TWD", "TZS", "UAH", "UGX", "USD", "UYU",
  "UZS", "VES", "VND", "VUV", "WST", "XAF", "XCD", "XOF", "XPF", "YER",
  "ZAR", "ZMW",
]);

const AMOUNT = String.raw`[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?`;
const PRINTED = new RegExp(String.raw`\b([A-Z]{3})\s+(${AMOUNT})\b`, "g");

export type PrintedForeignCharge = { currency: string; amount: number };

/** Last original-currency amount printed on the line, or null. */
export function statementForeignCharge(
  description: string | null | undefined,
  baseCurrency: string | null | undefined,
): PrintedForeignCharge | null {
  if (!description) return null;
  const base = baseCurrency?.trim().toUpperCase() ?? "";
  let found: PrintedForeignCharge | null = null;
  for (const match of description.toUpperCase().matchAll(PRINTED)) {
    const currency = match[1] ?? "";
    if (!ISO_CURRENCY.has(currency) || currency === base) continue;
    const amount = Number((match[2] ?? "").replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount <= 0) continue;
    found = { currency, amount };
  }
  return found;
}
