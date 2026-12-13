import {
  buildDedupeSignature,
  isBareDigitReference,
  isStrongReferenceId,
  normalizeBaseAmount,
  referenceAliases,
} from "../txn-dedupe";
import { sameStatementLine } from "./descriptor";

/**
 * Decides which lines of an incoming statement are missing from the ledger.
 *
 * A line is "already in" only when an existing row on the same account has the
 * same date, the same signed amount, and the same printed description (spacing,
 * case, and clipped tails aside). Matching is one-to-one, so two coffees on one
 * day stay two rows, and a re-export that adds a third adds exactly one.
 *
 * A line the user deleted earlier is a tombstone. It matches the same way and
 * is never imported again.
 */

export type IncomingLine = {
  postedDate: string;
  amount: number;
  description: string;
  /** Sanitised bank reference, or null. Only strong references are identity. */
  reference: string | null;
};

export type LedgerLine = {
  postedDate: string;
  amount: number | string;
  description: string;
  dedupeSignature: string;
  occurrenceIndex: number;
  /** True for a row the user deleted; it blocks re-import. */
  tombstone?: boolean;
};

export type ReconcileVerdict = "new" | "duplicate" | "deleted";

export type ReconcileResult = {
  verdicts: ReconcileVerdict[];
  /** Signature per incoming line, aligned with `verdicts`. */
  signatures: string[];
  /** Free occurrence index for each "new" line; -1 otherwise. */
  occurrenceIndices: number[];
  counts: { fresh: number; duplicate: number; deleted: number };
};

export function referenceIdentity(reference: string, signedAmount: number | string): string {
  const aliases = referenceAliases(reference);
  const key = aliases.length > 1 ? aliases[aliases.length - 1]! : (aliases[0] ?? reference.trim());
  return `${key}\u0000${normalizeBaseAmount(signedAmount)}`;
}

function bucketKey(postedDate: string, amount: number | string): string {
  return `${postedDate}|${normalizeBaseAmount(amount)}`;
}

export function reconcileLines(input: {
  incoming: IncomingLine[];
  /** Rows and tombstones on the SAME account, covering the incoming dates. */
  ledger: LedgerLine[];
  /** `referenceIdentity` keys of strong or letter-prefixed references. */
  knownReferenceKeys?: ReadonlySet<string>;
  /**
   * `referenceIdentity` keys of bare 12–22 digit references. A PayNow id
   * printed as digits only. Not used to collapse two card numbers.
   */
  knownBareDigitKeys?: ReadonlySet<string>;
}): ReconcileResult {
  const { incoming, ledger } = input;
  const knownRefs = input.knownReferenceKeys ?? new Set<string>();
  const knownBare = input.knownBareDigitKeys ?? new Set<string>();

  const signatures = incoming.map((l) =>
    buildDedupeSignature(l.postedDate, l.amount, l.description),
  );
  const verdicts: ReconcileVerdict[] = new Array(incoming.length).fill("new");

  // 1. A strong bank reference with the same signed amount is the same
  //    transaction, whatever the date column or description wording says.
  const seenRefs = new Set<string>();
  for (let i = 0; i < incoming.length; i++) {
    const ref = incoming[i]!.reference?.trim();
    if (!ref) continue;
    const key = referenceIdentity(ref, incoming[i]!.amount);
    const strong = isStrongReferenceId(ref) || referenceAliases(ref).length > 1;
    if (strong) {
      if (knownRefs.has(key) || knownBare.has(key) || seenRefs.has(key)) verdicts[i] = "duplicate";
      else seenRefs.add(key);
      continue;
    }
    // Digits-only PayNow id: the same payment as a stored PIB… id. Two bare
    // card numbers with the same amount stay two rows.
    if (isBareDigitReference(ref) && (knownRefs.has(key) || seenRefs.has(key))) {
      verdicts[i] = "duplicate";
    }
  }

  // 2. Same date and amount: pair off lines that print the same description.
  const ledgerByBucket = new Map<string, number[]>();
  ledger.forEach((row, idx) => {
    const key = bucketKey(row.postedDate, row.amount);
    const list = ledgerByBucket.get(key);
    if (list) list.push(idx);
    else ledgerByBucket.set(key, [idx]);
  });

  const incomingByBucket = new Map<string, number[]>();
  incoming.forEach((line, idx) => {
    if (verdicts[idx] !== "new") return;
    const key = bucketKey(line.postedDate, line.amount);
    const list = incomingByBucket.get(key);
    if (list) list.push(idx);
    else incomingByBucket.set(key, [idx]);
  });

  const ledgerTaken = new Set<number>();
  const take = (incomingIdx: number, ledgerIdx: number) => {
    ledgerTaken.add(ledgerIdx);
    verdicts[incomingIdx] = ledger[ledgerIdx]!.tombstone ? "deleted" : "duplicate";
  };

  for (const [key, incomingIdxs] of incomingByBucket) {
    const ledgerIdxs = ledgerByBucket.get(key);
    if (!ledgerIdxs) continue;

    // Exact signature first, so identical text always wins over a near match.
    for (const i of incomingIdxs) {
      const hit = ledgerIdxs.find(
        (l) => !ledgerTaken.has(l) && ledger[l]!.dedupeSignature === signatures[i],
      );
      if (hit !== undefined) take(i, hit);
    }
    // Then the same printed line read with different spacing or a clipped tail.
    for (const i of incomingIdxs) {
      if (verdicts[i] !== "new") continue;
      const hit = ledgerIdxs.find(
        (l) =>
          !ledgerTaken.has(l) &&
          sameStatementLine(incoming[i]!.description, ledger[l]!.description),
      );
      if (hit !== undefined) take(i, hit);
    }
  }

  // 3. Give each new line an occurrence index nothing else on the account uses.
  const usedBySignature = new Map<string, Set<number>>();
  for (const row of ledger) {
    const used = usedBySignature.get(row.dedupeSignature) ?? new Set<number>();
    used.add(row.occurrenceIndex);
    usedBySignature.set(row.dedupeSignature, used);
  }
  const occurrenceIndices = new Array<number>(incoming.length).fill(-1);
  for (let i = 0; i < incoming.length; i++) {
    if (verdicts[i] !== "new") continue;
    const used = usedBySignature.get(signatures[i]!) ?? new Set<number>();
    let next = 0;
    while (used.has(next)) next++;
    used.add(next);
    usedBySignature.set(signatures[i]!, used);
    occurrenceIndices[i] = next;
  }

  const counts = { fresh: 0, duplicate: 0, deleted: 0 };
  for (const v of verdicts) {
    if (v === "new") counts.fresh++;
    else if (v === "duplicate") counts.duplicate++;
    else counts.deleted++;
  }
  return { verdicts, signatures, occurrenceIndices, counts };
}
