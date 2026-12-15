export type PaidWindow = { start: number; end: number };

/** One full UTC calendar month, clamping the 29th through 31st to month end. */
export function nextIssue(issued: number) {
  const d = new Date(issued);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 2, 0);
  d.setUTCDate(Math.min(day, d.getUTCDate()));
  return d.getTime();
}

export function canIssue(window: PaidWindow | null, issued: number | null, now: number) {
  if (!window || !(window.start <= now && now < window.end)) return false;
  return issued === null || (issued < window.start && now >= nextIssue(issued));
}
