/**
 * Month-to-date statements.
 *
 * A file downloaded part way through a month is not a closed statement: it
 * ends on the day it was downloaded, it may list charges the bank has not
 * posted yet, and the same file will be loaded again, longer, a few days
 * later. Two things follow from that and both are decided here, with no model
 * and no database:
 *
 *  - how far the file really reaches (`asOf`), so "spent by the 12th" is
 *    compared with the same twelve days of earlier months;
 *  - which lines are pending. A pending charge posts later with its final
 *    date and amount, so it is left out now and picked up by the next load.
 *    Loading it twice would count it twice.
 *
 * Rows that are already in the ledger are matched by the reconciler, not here.
 */

export type InterimInput = {
  /** Dates (YYYY-MM-DD) of the posted rows read from the file. */
  rowDates: readonly string[];
  /** The period end printed on the document, if any. */
  printedEnd: string | null;
  /** The "as of" / "transactions up to" date printed on the document, if any. */
  printedAsOf: string | null;
  /** The reader's own view that the document is a month-to-date view. */
  flagged: boolean;
  /** Day the file was uploaded (YYYY-MM-DD). */
  uploadedOn: string;
};

export type InterimResult = {
  /** The file ends inside a month that was still running when it was uploaded. */
  interim: boolean;
  /** Last day the file is known to cover. Null when it has no rows and no dates. */
  asOf: string | null;
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function addDays(day: string, by: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function resolveInterim(input: InterimInput): InterimResult {
  const uploadedOn = ISO.test(input.uploadedOn) ? input.uploadedOn : null;
  let lastRow: string | null = null;
  for (const d of input.rowDates) if (ISO.test(d) && (!lastRow || d > lastRow)) lastRow = d;
  const printedEnd = input.printedEnd && ISO.test(input.printedEnd) ? input.printedEnd : null;
  const printedAsOf = input.printedAsOf && ISO.test(input.printedAsOf) ? input.printedAsOf : null;

  if (!uploadedOn) return { interim: input.flagged, asOf: printedAsOf ?? printedEnd ?? lastRow };

  /* A statement cannot cover a day that had not happened when it was uploaded.
     One day of slack absorbs the time zone between the bank and the server. */
  const ceiling = addDays(uploadedOn, 1);
  const real = (d: string | null) => (d && d <= ceiling && (!lastRow || d >= lastRow) ? d : null);

  /* The month was still running: rows in the upload month, or a printed period
     that ends after the upload. */
  const sameMonth = lastRow != null && lastRow.slice(0, 7) === uploadedOn.slice(0, 7);
  const openPeriod = printedEnd != null && printedEnd > ceiling;
  const interim = sameMonth || openPeriod || (input.flagged && (lastRow == null || daysBetween(lastRow, uploadedOn) <= 45));

  let asOf = real(printedAsOf) ?? real(printedEnd);
  if (!asOf) {
    /* Nothing usable is printed. A month-to-date file is downloaded and loaded
       in one sitting, so when its last row is only a few days old it reaches
       to the day before the upload: quiet days are covered days. */
    if (interim && lastRow && daysBetween(lastRow, uploadedOn) >= 1 && daysBetween(lastRow, uploadedOn) <= 4) {
      asOf = addDays(uploadedOn, -1);
    } else {
      asOf = lastRow;
    }
  }
  if (asOf && asOf > uploadedOn) asOf = uploadedOn;
  if (asOf && lastRow && asOf < lastRow) asOf = lastRow;
  return { interim, asOf };
}

/** Words a bank uses for a charge that has not posted. */
const PENDING_WORDING =
  /\b(pending|pend|authori[sz]ed|authori[sz]ation|on hold|hold|processing|in process|unposted|not posted|uncleared|reserved|memo post(ed)?|vorgemerkt|en attente|pendiente|in sospeso)\b/i;
const POSTED_WORDING = /\b(posted|cleared|settled|completed?|booked|gebucht)\b/i;

/** Does a status cell say the line has not posted? "Posted" and blanks do not. */
export function isPendingStatus(cell: string | null | undefined): boolean {
  const t = (cell ?? "").trim();
  if (!t || t.length > 40) return false;
  if (POSTED_WORDING.test(t) && !/\b(not|un)\s*(posted|cleared|settled)\b/i.test(t)) return false;
  return PENDING_WORDING.test(t);
}
