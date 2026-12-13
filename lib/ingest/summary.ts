/** What an import did, in the numbers the user is shown. Shared by server and browser. */
export type IngestSummary = {
  v: 1;
  /** How rows were read: remembered layout, layout worked out now, or the model. */
  method: "memory" | "layout" | "ai";
  found: number;
  added: number;
  already: number;
  /** Rows the user deleted earlier and that were kept out. */
  deleted: number;
  /** Rows left out by the user's skip rules. */
  skipped: number;
  unreadable: number;
  /** Categorised from the user's own history and rules. */
  learned: number;
  /** Categorised by the model. */
  ai: number;
  uncategorized: number;
  /** Extracted totals against the totals printed on the statement. */
  verified: "ok" | "check" | null;
  /** The document may hold more rows than were read. */
  partial: boolean;
  /** A newer version of a file imported before. */
  updated: boolean;
  /** A month-to-date file: the month was still running when it was loaded. */
  interim?: boolean;
  /** Last day the file covers (YYYY-MM-DD). */
  asOf?: string | null;
  /** Lines not posted yet. Left out now, added by a later load once they post. */
  pending?: number;
  aiCalls: number;
  costUsd: number;
};

export function isIngestSummary(value: unknown): value is IngestSummary {
  const s = value as Partial<IngestSummary> | null;
  return !!s && typeof s === "object" && s.v === 1 && typeof s.added === "number" && typeof s.found === "number";
}

const count = (n: number) => n.toLocaleString("en-US");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-09" as "Dec 9". */
function shortDay(day: string): string {
  const m = parseInt(day.slice(5, 7), 10);
  const d = parseInt(day.slice(8, 10), 10);
  return m >= 1 && m <= 12 && d >= 1 ? `${MONTHS[m - 1]} ${d}` : day;
}

export type SummaryText = {
  /** The result in two or three words. */
  headline: string;
  /** Supporting facts, most useful first. */
  details: string[];
  /** Something the user should look at. */
  attention: boolean;
};

/** One import, said briefly. Falls back to bare counts for imports made before summaries existed. */
export function describeImport(
  summary: unknown,
  fallback: { imported?: number | null; duplicate?: number | null } = {},
): SummaryText {
  if (!isIngestSummary(summary)) {
    const imported = fallback.imported ?? 0;
    const duplicate = fallback.duplicate ?? 0;
    return {
      headline: imported > 0 ? `${count(imported)} new` : "Nothing new",
      details: duplicate > 0 ? [`${count(duplicate)} already in`] : [],
      attention: false,
    };
  }

  const s = summary;
  const details: string[] = [];
  if (s.interim) details.push(s.asOf ? `month to date, through ${shortDay(s.asOf)}` : "month to date");
  if (s.already > 0) details.push(`${count(s.already)} already in`);
  if (s.learned > 0 && s.added > 0) details.push(`${count(s.learned)} sorted your way`);
  if (s.skipped > 0) details.push(`${count(s.skipped)} skipped by your rules`);
  if (s.deleted > 0) details.push(`${count(s.deleted)} kept deleted`);
  if (s.uncategorized > 0) details.push(`${count(s.uncategorized)} to categorize`);
  if ((s.pending ?? 0) > 0) details.push(`${count(s.pending!)} pending, added once posted`);
  if (s.unreadable > 0) details.push(`${count(s.unreadable)} unreadable`);
  if (s.partial) details.push("partly read, re-scan to finish");
  if (s.verified === "ok") details.push("totals match");
  if (s.verified === "check") details.push("totals differ from the statement");

  return {
    headline: s.added > 0 ? `${count(s.added)} new` : "Nothing new",
    details,
    attention: s.partial || s.unreadable > 0 || s.verified === "check",
  };
}

/** What the worker is doing, for a statement still in the queue. */
export function describeStage(status: string, stage: string | null, attempts: number): string {
  if (status === "uploaded") return attempts > 0 ? "Waiting to retry" : "Waiting";
  switch (stage) {
    case "reading":
      return "Reading";
    case "matching":
      return "Finding what is new";
    case "sorting":
      return "Sorting";
    case "saving":
      return "Saving";
    default:
      return "Importing";
  }
}
