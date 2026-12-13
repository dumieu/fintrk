/** Fired on `window` when transaction data changes so client UIs can refresh (e.g. category mind map totals). */
export const FINTRK_TRANSACTIONS_CHANGED = "fintrk:transactions-changed";

/** Opens the transactions list filtered to warning flags. */
export const FINTRK_SHOW_WARNINGS = "fintrk:show-warnings";

export type TransactionsChangedDetail = {
  source?: string;
  /** The user just set or cleared a warning. Do not announce those rows. */
  quietWarnings?: boolean;
};

export function dispatchTransactionsChanged(detail?: TransactionsChangedDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(FINTRK_TRANSACTIONS_CHANGED, { detail }));
}
