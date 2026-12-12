/**
 * Turns repeated user actions into one-tap automation offers.
 *
 * Pure decision logic: the caller supplies what the user did and what the
 * ledger still holds, this decides whether there is a habit worth offering.
 * Nothing is automated here. An offer becomes a rule only when the user
 * accepts it, and a "Never" is remembered by fingerprint.
 */

export type PatternKind = "skip" | "category" | "label" | "rename" | "ignore";

export type ActionEvent = {
  /** The transaction acted on. Repeating an action on one row is one piece of evidence. */
  transactionId: string | null;
  accountId: string | null;
  direction: "in" | "out";
  /** Category id, label text, or new name. Null for delete and ignore. */
  value: string | null;
  at: string;
};

/** A row still in the ledger that matches the group's key. */
export type MatchingRow = {
  accountId: string;
  direction: "in" | "out";
  categoryId: number | null;
  label: string | null;
  merchantName: string | null;
};

export type ActionGroup = {
  kind: PatternKind;
  /** Descriptor key (skip, category, rename) or display-name key (label, ignore). */
  key: string;
  displayName: string;
  events: ActionEvent[];
  rows: MatchingRow[];
};

export type PriorDecision = {
  status: "pending" | "accepted" | "dismissed" | "snoozed";
  /** Evidence count when the user chose "Not now". */
  snoozeEvidence: number;
};

export type PromptDraft = {
  fingerprint: string;
  kind: PatternKind;
  key: string;
  displayName: string;
  /** Set when every action happened on one account: the rule stays on that account. */
  accountId: string | null;
  direction: "in" | "out" | null;
  value: string | null;
  /** How many times the user did this by hand. */
  evidence: number;
  /** How many existing rows accepting would change. */
  affected: number;
};

const MIN_EVIDENCE = 2;
/** A skip is offered once the user has deleted at least one in every six of these lines. */
const SKIP_KEPT_PER_DELETED = 5;

export function promptFingerprint(
  kind: PatternKind,
  key: string,
  accountId: string | null,
  value: string | null,
): string {
  return [kind, key, accountId ?? "*", value ?? ""].join("|").slice(0, 400);
}

function distinctEvents(events: ActionEvent[]): ActionEvent[] {
  const latest = new Map<string, ActionEvent>();
  let anonymous = 0;
  for (const e of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    latest.set(e.transactionId ?? `anon-${anonymous++}`, e);
  }
  return [...latest.values()].sort((a, b) => a.at.localeCompare(b.at));
}

function singleAccount(events: ActionEvent[]): string | null {
  const ids = new Set(events.map((e) => e.accountId));
  if (ids.size !== 1) return null;
  return events[0]?.accountId ?? null;
}

function singleDirection(events: ActionEvent[]): "in" | "out" | null {
  const dirs = new Set(events.map((e) => e.direction));
  return dirs.size === 1 ? events[0]!.direction : null;
}

function draftFor(group: ActionGroup): PromptDraft | null {
  const events = distinctEvents(group.events);
  if (events.length < MIN_EVIDENCE) return null;

  if (group.kind === "skip" || group.kind === "ignore") {
    const accountId = group.kind === "skip" ? singleAccount(events) : null;
    const direction = singleDirection(events);
    const kept = group.rows.filter(
      (r) => (!accountId || r.accountId === accountId) && (!direction || r.direction === direction),
    ).length;
    // Deleting two rides out of three hundred is tidying up, not a habit.
    // Deleting two card payments out of twelve is: the rest are simply the
    // ones the user has not got to yet, and the offer covers them too.
    if (group.kind === "skip" && kept > events.length * SKIP_KEPT_PER_DELETED) return null;
    if (group.kind === "ignore" && kept === 0) return null;
    return {
      fingerprint: promptFingerprint(group.kind, group.key, accountId, null),
      kind: group.kind,
      key: group.key,
      displayName: group.displayName,
      accountId,
      direction: group.kind === "skip" ? direction : null,
      value: null,
      evidence: events.length,
      affected: kept,
    };
  }

  // Category, label, rename: the last two hand edits must agree.
  const last = events[events.length - 1]!;
  const previous = events[events.length - 2]!;
  if (!last.value || last.value !== previous.value) return null;
  const value = last.value;
  const agreeing = events.filter((e) => e.value === value);
  const direction = group.kind === "category" ? singleDirection(agreeing) : null;

  const affected = group.rows.filter((r) => {
    if (direction && r.direction !== direction) return false;
    if (group.kind === "category") return String(r.categoryId ?? "") !== value;
    if (group.kind === "label") return (r.label ?? "") !== value;
    return (r.merchantName ?? "").trim().toLowerCase() !== value.trim().toLowerCase();
  }).length;
  // Nothing left to change: history already teaches future imports, no need to ask.
  if (affected === 0) return null;

  return {
    fingerprint: promptFingerprint(group.kind, group.key, null, value),
    kind: group.kind,
    key: group.key,
    displayName: group.displayName,
    accountId: null,
    direction,
    value,
    evidence: agreeing.length,
    affected,
  };
}

/**
 * Offers worth showing now. An accepted or refused offer never returns; a
 * postponed one returns only after the user repeats the action again.
 */
export function proposePrompts(
  groups: ActionGroup[],
  prior: Map<string, PriorDecision>,
): PromptDraft[] {
  const drafts: PromptDraft[] = [];
  for (const group of groups) {
    const draft = draftFor(group);
    if (!draft) continue;
    const before = prior.get(draft.fingerprint);
    if (before?.status === "accepted" || before?.status === "dismissed") continue;
    if (before?.status === "snoozed" && draft.evidence <= before.snoozeEvidence) continue;
    drafts.push(draft);
  }
  return drafts;
}

const MAX_NAME = 40;

function shortName(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  const titled = clean.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return titled.length > MAX_NAME ? `${titled.slice(0, MAX_NAME - 1).trimEnd()}…` : titled;
}

/** The one-line question shown to the user. Short enough to read at a glance. */
export function promptCopy(
  draft: Pick<PromptDraft, "kind" | "displayName" | "evidence" | "affected" | "value">,
  context: { accountLabel?: string | null; categoryName?: string | null } = {},
): { question: string; detail: string; accept: string } {
  const name = shortName(draft.displayName);
  const more = (n: number) => `${n} more ${n === 1 ? "transaction matches" : "transactions match"}.`;
  switch (draft.kind) {
    case "skip":
      return {
        question: context.accountLabel
          ? `Always skip "${name}" on ${context.accountLabel}?`
          : `Always skip "${name}"?`,
        detail:
          draft.affected > 0
            ? `You deleted it ${draft.evidence} times. Removes the ${draft.affected} still here and leaves it out of future imports.`
            : `You deleted it ${draft.evidence} times. Future imports will leave it out.`,
        accept: "Always skip",
      };
    case "ignore":
      return {
        question: `Hide every "${name}"?`,
        detail: `You hid ${draft.evidence}. ${more(draft.affected)}`,
        accept: "Hide all",
      };
    case "category":
      return {
        question: `File every "${name}" under ${context.categoryName ?? "this category"}?`,
        detail: `You chose it ${draft.evidence} times. ${more(draft.affected)}`,
        accept: "Always file",
      };
    case "label":
      return {
        question: `Label every "${name}" as "${draft.value ?? ""}"?`,
        detail: `You did it ${draft.evidence} times. ${more(draft.affected)}`,
        accept: "Always label",
      };
    case "rename":
      return {
        question: `Rename every "${name}" to "${shortName(draft.value ?? "")}"?`,
        detail: `You did it ${draft.evidence} times. ${more(draft.affected)}`,
        accept: "Always rename",
      };
  }
}
