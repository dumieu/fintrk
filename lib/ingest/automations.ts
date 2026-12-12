import "server-only";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";

import { db, rawSql, resilientQuery } from "@/lib/db";
import {
  accounts,
  merchantLabelRules,
  transactionIgnores,
  transactions,
  txnLearningEvents,
  txnRulePrompts,
  txnRules,
  txnTombstones,
  userCategories,
} from "@/lib/db/schema";
import { eqTransactionMerchantKey, transactionMerchantKey } from "@/lib/transaction-merchant-key";
import { ignoreNameKey } from "@/lib/db/excluded-transactions";
import { ensureTransactionIgnoresTable } from "@/lib/ensure-transaction-ignores";
import { ensureTransactionWarningFlagColumn } from "@/lib/ensure-transaction-warning-flag";
import { logServerError } from "@/lib/safe-error";
import { descriptorKey } from "./descriptor";
import { ensureIngestSchema } from "./ensure-schema";
import {
  promptCopy,
  proposePrompts,
  type ActionEvent,
  type ActionGroup,
  type MatchingRow,
  type PatternKind,
  type PriorDecision,
} from "./patterns";

/**
 * The server side of "learn from what the user does, then ask".
 *
 * Routes report hand-made actions here. Evidence is stored, mined for habits,
 * and a habit becomes an offer. Only an accepted offer becomes a rule; rules
 * are listed, pausable and removable, so the user stays in charge.
 */

/** The transaction fields an action needs. */
export type ActedRow = {
  id: string;
  accountId: string;
  rawDescription: string;
  merchantName: string | null;
  baseAmount: string | number;
};

const DESCRIPTOR_KINDS: ReadonlySet<PatternKind> = new Set(["skip", "category", "rename"]);
const EVIDENCE_WINDOW_DAYS = 365;
const MAX_GROUPS_PER_ACTION = 12;

/**
 * How rows are grouped for each kind of action. Skip, category and rename
 * follow the statement line, which is all a future import has to go on. Label
 * and ignore follow the display name, the key those features already use.
 */
function keyFor(kind: PatternKind, row: Pick<ActedRow, "rawDescription" | "merchantName">): string {
  if (DESCRIPTOR_KINDS.has(kind)) return descriptorKey(row.rawDescription).slice(0, 255);
  if (kind === "ignore") return ignoreNameKey(row.merchantName, row.rawDescription);
  return transactionMerchantKey(row.merchantName, row.rawDescription);
}

/** SQL twin of {@link keyFor} for the display-name kinds. */
function nameKeyMatches(kind: PatternKind, key: string) {
  return kind === "ignore"
    ? sql`lower(btrim(coalesce(${transactions.merchantName}, ${transactions.rawDescription}))) = ${key}`
    : eqTransactionMerchantKey(key);
}

const direction = (amount: string | number): "in" | "out" => (Number(amount) < 0 ? "out" : "in");

// ─── Recording ───────────────────────────────────────────────────────────────

/**
 * Note that the user did `kind` to these rows by hand, then look for a habit.
 * Never throws: learning must not break the action that triggered it.
 */
export async function recordUserAction(
  userId: string,
  kind: PatternKind,
  rows: ActedRow[],
  value: string | null = null,
): Promise<void> {
  if (rows.length === 0) return;
  try {
    await ensureIngestSchema();
    const events = rows
      .map((row) => {
        const key = keyFor(kind, row);
        return key
          ? {
              userId,
              kind,
              patternKey: key,
              displayName: key,
              transactionId: row.id,
              accountId: row.accountId,
              direction: direction(row.baseAmount),
              value: value?.slice(0, 255) ?? null,
            }
          : null;
      })
      .filter((e): e is NonNullable<typeof e> => e !== null);
    if (events.length === 0) return;

    for (let i = 0; i < events.length; i += 200) {
      const batch = events.slice(i, i + 200);
      await resilientQuery(() => db.insert(txnLearningEvents).values(batch));
    }
    await mineOffers(userId, kind, [...new Set(events.map((e) => e.patternKey))]);
  } catch (err) {
    logServerError("ingest/automations/record", err);
  }
}

export type DeletedRow = ActedRow & {
  statementId: number | null;
  postedDate: string;
  dedupeSignature: string;
  occurrenceIndex: number;
  referenceId: string | null;
};

/**
 * Remember deleted transactions so a later upload of the same statement does
 * not bring them back, and treat the deletion as evidence for a skip rule.
 */
export async function recordDeletions(userId: string, rows: DeletedRow[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    await ensureIngestSchema();
    const stones = rows.map((r) => ({
      userId,
      accountId: r.accountId,
      statementId: r.statementId,
      dedupeSignature: r.dedupeSignature,
      occurrenceIndex: r.occurrenceIndex,
      postedDate: r.postedDate,
      baseAmount: String(r.baseAmount),
      rawDescription: r.rawDescription,
      referenceId: r.referenceId,
    }));
    for (let i = 0; i < stones.length; i += 200) {
      const batch = stones.slice(i, i + 200);
      await resilientQuery(() => db.insert(txnTombstones).values(batch).onConflictDoNothing());
    }
  } catch (err) {
    logServerError("ingest/automations/tombstones", err);
  }
  await recordUserAction(userId, "skip", rows);
}

// ─── Mining ──────────────────────────────────────────────────────────────────

type LedgerMatch = {
  id: string;
  accountId: string;
  baseAmount: string;
  categoryId: number | null;
  label: string | null;
  merchantName: string | null;
  rawDescription: string;
};

const MATCH_COLUMNS = {
  id: transactions.id,
  accountId: transactions.accountId,
  baseAmount: transactions.baseAmount,
  categoryId: transactions.categoryId,
  label: transactions.label,
  merchantName: transactions.merchantName,
  rawDescription: transactions.rawDescription,
};

/** Rows whose statement line reduces to `key`. SQL narrows, the key decides. */
async function descriptorRows(userId: string, key: string): Promise<LedgerMatch[]> {
  const needle = key.split(" ")[0] ?? "";
  const narrowed =
    needle.length >= 3
      ? sql`${transactions.rawDescription} ILIKE ${`%${needle.replace(/[%_\\]/g, "\\$&")}%`}`
      : sql`true`;
  const rows = await resilientQuery(() =>
    db
      .select(MATCH_COLUMNS)
      .from(transactions)
      .where(and(eq(transactions.userId, userId), narrowed))
      .limit(20000),
  );
  return rows.filter((r) => descriptorKey(r.rawDescription).slice(0, 255) === key);
}

async function matchingRows(userId: string, kind: PatternKind, key: string): Promise<MatchingRow[]> {
  const rows = DESCRIPTOR_KINDS.has(kind)
    ? await descriptorRows(userId, key)
    : await resilientQuery(() =>
        db
          .select(MATCH_COLUMNS)
          .from(transactions)
          .where(and(eq(transactions.userId, userId), nameKeyMatches(kind, key)))
          .limit(5000),
      );
  return rows.map((r) => ({
    accountId: r.accountId,
    direction: direction(r.baseAmount),
    categoryId: r.categoryId,
    label: r.label,
    merchantName: r.merchantName,
  }));
}

async function mineOffers(userId: string, kind: PatternKind, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const since = new Date(Date.now() - EVIDENCE_WINDOW_DAYS * 86400000);

  const eventRows = await resilientQuery(() =>
    db
      .select({
        patternKey: txnLearningEvents.patternKey,
        displayName: txnLearningEvents.displayName,
        transactionId: txnLearningEvents.transactionId,
        accountId: txnLearningEvents.accountId,
        direction: txnLearningEvents.direction,
        value: txnLearningEvents.value,
        createdAt: txnLearningEvents.createdAt,
      })
      .from(txnLearningEvents)
      .where(
        and(
          eq(txnLearningEvents.userId, userId),
          eq(txnLearningEvents.kind, kind),
          inArray(txnLearningEvents.patternKey, keys.slice(0, 500)),
          gte(txnLearningEvents.createdAt, since),
        ),
      ),
  );

  const byKey = new Map<string, { displayName: string; events: ActionEvent[] }>();
  for (const row of eventRows) {
    const group = byKey.get(row.patternKey) ?? { displayName: row.displayName, events: [] };
    group.events.push({
      transactionId: row.transactionId,
      accountId: row.accountId,
      direction: row.direction === "in" ? "in" : "out",
      value: row.value,
      at: row.createdAt.toISOString(),
    });
    byKey.set(row.patternKey, group);
  }

  // Only keys with repeated evidence are worth a ledger lookup.
  const candidates = [...byKey.entries()]
    .filter(([, g]) => new Set(g.events.map((e) => e.transactionId)).size >= 2)
    .sort((a, b) => b[1].events.length - a[1].events.length)
    .slice(0, MAX_GROUPS_PER_ACTION);

  const groups: ActionGroup[] = await Promise.all(
    candidates.map(async ([key, g]) => ({
      kind,
      key,
      displayName: g.displayName,
      events: g.events,
      rows: await matchingRows(userId, kind, key),
    })),
  );

  const priorRows = await resilientQuery(() =>
    db
      .select({
        fingerprint: txnRulePrompts.fingerprint,
        status: txnRulePrompts.status,
        snoozeEvidence: txnRulePrompts.snoozeEvidence,
      })
      .from(txnRulePrompts)
      .where(and(eq(txnRulePrompts.userId, userId), eq(txnRulePrompts.kind, kind))),
  );
  const prior = new Map<string, PriorDecision>();
  for (const row of priorRows) {
    if (row.status === "expired") continue;
    prior.set(row.fingerprint, {
      status: row.status as PriorDecision["status"],
      snoozeEvidence: row.snoozeEvidence,
    });
  }

  const drafts = proposePrompts(groups, prior);
  for (const draft of drafts) {
    await resilientQuery(() =>
      db
        .insert(txnRulePrompts)
        .values({
          userId,
          fingerprint: draft.fingerprint,
          kind: draft.kind,
          patternKey: draft.key,
          displayName: draft.displayName,
          accountId: draft.accountId,
          direction: draft.direction,
          value: draft.value,
          evidence: draft.evidence,
          affected: draft.affected,
          status: "pending",
        })
        .onConflictDoUpdate({
          target: [txnRulePrompts.userId, txnRulePrompts.fingerprint],
          set: {
            evidence: draft.evidence,
            affected: draft.affected,
            status: "pending",
            updatedAt: new Date(),
          },
        }),
    );
  }

  // An open offer the latest action contradicts is withdrawn, not left to nag.
  const live = new Set(drafts.map((d) => d.fingerprint));
  const touched = groups.map((g) => g.key);
  if (touched.length > 0) {
    const open = await resilientQuery(() =>
      db
        .select({ id: txnRulePrompts.id, fingerprint: txnRulePrompts.fingerprint })
        .from(txnRulePrompts)
        .where(
          and(
            eq(txnRulePrompts.userId, userId),
            eq(txnRulePrompts.kind, kind),
            eq(txnRulePrompts.status, "pending"),
            inArray(txnRulePrompts.patternKey, touched),
          ),
        ),
    );
    const stale = open.filter((p) => !live.has(p.fingerprint)).map((p) => p.id);
    if (stale.length > 0) {
      await resilientQuery(() =>
        db
          .update(txnRulePrompts)
          .set({ status: "expired", updatedAt: new Date() })
          .where(and(eq(txnRulePrompts.userId, userId), inArray(txnRulePrompts.id, stale))),
      );
    }
  }
}

// ─── Offers ──────────────────────────────────────────────────────────────────

export type AutomationPrompt = {
  id: number;
  kind: PatternKind;
  question: string;
  detail: string;
  accept: string;
};

async function labelLookups(userId: string) {
  const [accountRows, categoryRows] = await Promise.all([
    resilientQuery(() =>
      db
        .select({ id: accounts.id, maskedNumber: accounts.maskedNumber, accountType: accounts.accountType })
        .from(accounts)
        .where(eq(accounts.userId, userId)),
    ),
    resilientQuery(() =>
      db
        .select({ id: userCategories.id, name: userCategories.name })
        .from(userCategories)
        .where(eq(userCategories.userId, userId)),
    ),
  ]);
  const accountLabel = new Map<string, string>();
  for (const a of accountRows) {
    const digits = (a.maskedNumber ?? "").replace(/\D/g, "").slice(-4);
    const noun = a.accountType === "credit" ? "card" : "account";
    accountLabel.set(a.id, digits ? `${noun} ••${digits}` : `this ${noun}`);
  }
  const categoryName = new Map(categoryRows.map((c) => [String(c.id), c.name]));
  return { accountLabel, categoryName };
}

export async function listPrompts(userId: string): Promise<AutomationPrompt[]> {
  await ensureIngestSchema();
  const rows = await resilientQuery(() =>
    db
      .select()
      .from(txnRulePrompts)
      .where(and(eq(txnRulePrompts.userId, userId), eq(txnRulePrompts.status, "pending")))
      .orderBy(desc(txnRulePrompts.updatedAt))
      .limit(5),
  );
  if (rows.length === 0) return [];
  const { accountLabel, categoryName } = await labelLookups(userId);
  return rows.map((row) => {
    const copy = promptCopy(
      {
        kind: row.kind as PatternKind,
        displayName: row.displayName,
        evidence: row.evidence,
        affected: row.affected,
        value: row.value,
      },
      {
        accountLabel: row.accountId ? accountLabel.get(row.accountId) ?? null : null,
        categoryName: row.value ? categoryName.get(row.value) ?? null : null,
      },
    );
    return { id: row.id, kind: row.kind as PatternKind, ...copy };
  });
}

export type PromptDecision = "accept" | "later" | "never";

export async function decidePrompt(
  userId: string,
  promptId: number,
  decision: PromptDecision,
): Promise<{ ok: boolean; changed: number }> {
  await ensureIngestSchema();
  const [prompt] = await resilientQuery(() =>
    db
      .select()
      .from(txnRulePrompts)
      .where(and(eq(txnRulePrompts.id, promptId), eq(txnRulePrompts.userId, userId)))
      .limit(1),
  );
  if (!prompt || prompt.status !== "pending") return { ok: false, changed: 0 };

  if (decision !== "accept") {
    await resilientQuery(() =>
      db
        .update(txnRulePrompts)
        .set({
          status: decision === "never" ? "dismissed" : "snoozed",
          snoozeEvidence: prompt.evidence,
          updatedAt: new Date(),
        })
        .where(eq(txnRulePrompts.id, prompt.id)),
    );
    return { ok: true, changed: 0 };
  }

  const kind = prompt.kind as PatternKind;
  if (kind === "category") {
    const categoryId = Number(prompt.value);
    const [owned] = await resilientQuery(() =>
      db
        .select({ id: userCategories.id })
        .from(userCategories)
        .where(and(eq(userCategories.id, categoryId), eq(userCategories.userId, userId)))
        .limit(1),
    );
    if (!owned) {
      await resilientQuery(() =>
        db.update(txnRulePrompts).set({ status: "expired" }).where(eq(txnRulePrompts.id, prompt.id)),
      );
      return { ok: false, changed: 0 };
    }
  }

  await upsertRule(userId, {
    kind,
    patternKey: prompt.patternKey,
    displayName: prompt.displayName,
    accountId: prompt.accountId,
    direction: prompt.direction,
    value: prompt.value,
  });
  const changed = await applyRuleToLedger(userId, {
    kind,
    patternKey: prompt.patternKey,
    displayName: prompt.displayName,
    accountId: prompt.accountId,
    direction: prompt.direction,
    value: prompt.value,
  });
  await resilientQuery(() =>
    db
      .update(txnRulePrompts)
      .set({ status: "accepted", updatedAt: new Date() })
      .where(eq(txnRulePrompts.id, prompt.id)),
  );
  return { ok: true, changed };
}

// ─── Rules ───────────────────────────────────────────────────────────────────

type RuleInput = {
  kind: PatternKind;
  patternKey: string;
  displayName: string;
  accountId: string | null;
  direction: string | null;
  value: string | null;
};

async function upsertRule(userId: string, rule: RuleInput): Promise<void> {
  await rawSql.query(
    `INSERT INTO txn_rules (user_id, kind, pattern_key, display_name, account_id, direction, value, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')
     ON CONFLICT (user_id, kind, pattern_key, (coalesce(account_id::text, '*')))
     DO UPDATE SET value = EXCLUDED.value, direction = EXCLUDED.direction, status = 'active'`,
    [userId, rule.kind, rule.patternKey, rule.displayName, rule.accountId, rule.direction, rule.value],
  );
}

/** Bring existing rows in line with a rule the user just agreed to. */
async function applyRuleToLedger(userId: string, rule: RuleInput): Promise<number> {
  const value = rule.value;

  if (rule.kind === "skip") {
    // The lines the user had not got to yet. No tombstones: the rule keeps them
    // out, and removing the rule lets a re-scan bring them back.
    const rows = await descriptorRows(userId, rule.patternKey);
    const ids = rows
      .filter(
        (r) =>
          (!rule.accountId || r.accountId === rule.accountId) &&
          (!rule.direction || direction(r.baseAmount) === rule.direction),
      )
      .map((r) => r.id);
    if (ids.length === 0) return 0;
    await ensureTransactionIgnoresTable();
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500);
      await resilientQuery(() =>
        db
          .delete(transactionIgnores)
          .where(and(eq(transactionIgnores.userId, userId), inArray(transactionIgnores.transactionId, batch))),
      );
      await resilientQuery(() =>
        db.delete(transactions).where(and(eq(transactions.userId, userId), inArray(transactions.id, batch))),
      );
    }
    return ids.length;
  }

  if (rule.kind === "label" && value) {
    await ensureTransactionWarningFlagColumn();
    const label = value.slice(0, 20);
    await resilientQuery(() =>
      db
        .insert(merchantLabelRules)
        .values({ userId, merchantName: rule.patternKey, label })
        .onConflictDoUpdate({
          target: [merchantLabelRules.userId, merchantLabelRules.merchantName],
          set: { label, updatedAt: new Date() },
        }),
    );
    const updated = await resilientQuery(() =>
      db
        .update(transactions)
        .set({ label, updatedAt: new Date() })
        .where(
          and(
            eq(transactions.userId, userId),
            eqTransactionMerchantKey(rule.patternKey),
            sql`coalesce(${transactions.label}, '') <> ${label}`,
          ),
        )
        .returning({ id: transactions.id }),
    );
    return updated.length;
  }

  if (rule.kind === "ignore") {
    await ensureTransactionIgnoresTable();
    await resilientQuery(() =>
      db
        .insert(transactionIgnores)
        .values({
          userId,
          scope: "name",
          transactionId: null,
          nameKey: rule.patternKey,
          displayName: rule.displayName,
        })
        .onConflictDoNothing({ target: [transactionIgnores.userId, transactionIgnores.nameKey] }),
    );
    const [row] = await resilientQuery(() =>
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), nameKeyMatches("ignore", rule.patternKey))),
    );
    return row?.n ?? 0;
  }

  if ((rule.kind === "category" || rule.kind === "rename") && value) {
    const rows = await descriptorRows(userId, rule.patternKey);
    const categoryId = Number(value);
    const newName = value.trim().toLowerCase();
    const ids = rows
      .filter((r) => {
        if (rule.direction && direction(r.baseAmount) !== rule.direction) return false;
        return rule.kind === "category"
          ? r.categoryId !== categoryId
          : (r.merchantName ?? "").trim().toLowerCase() !== newName;
      })
      .map((r) => r.id);
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500);
      await resilientQuery(() =>
        db
          .update(transactions)
          .set(
            rule.kind === "category"
              ? { categoryId, categorySource: "rule", updatedAt: new Date() }
              : { merchantName: newName, updatedAt: new Date() },
          )
          .where(and(eq(transactions.userId, userId), inArray(transactions.id, batch))),
      );
    }
    return ids.length;
  }

  return 0;
}

export type AutomationRule = {
  id: number;
  kind: PatternKind;
  summary: string;
  status: "active" | "paused";
  hits: number;
};

function ruleSummary(
  rule: { kind: string; displayName: string; value: string | null; accountId: string | null },
  lookups: Awaited<ReturnType<typeof labelLookups>>,
): string {
  const name = `"${rule.displayName.replace(/\b[a-z]/g, (c) => c.toUpperCase()).slice(0, 40)}"`;
  const where = rule.accountId ? ` on ${lookups.accountLabel.get(rule.accountId) ?? "one account"}` : "";
  switch (rule.kind) {
    case "skip":
      return `Skip ${name}${where}`;
    case "ignore":
      return `Hide ${name}`;
    case "category":
      return `File ${name} under ${lookups.categoryName.get(rule.value ?? "") ?? "a removed category"}`;
    case "label":
      return `Label ${name} as "${rule.value ?? ""}"`;
    default:
      return `Rename ${name} to "${rule.value ?? ""}"`;
  }
}

export async function listRules(userId: string): Promise<AutomationRule[]> {
  await ensureIngestSchema();
  const rows = await resilientQuery(() =>
    db.select().from(txnRules).where(eq(txnRules.userId, userId)).orderBy(desc(txnRules.createdAt)).limit(200),
  );
  if (rows.length === 0) return [];
  const lookups = await labelLookups(userId);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as PatternKind,
    summary: ruleSummary(r, lookups),
    status: r.status === "paused" ? "paused" : "active",
    hits: r.hits,
  }));
}

export async function setRuleStatus(
  userId: string,
  ruleId: number,
  status: "active" | "paused",
): Promise<boolean> {
  await ensureIngestSchema();
  const updated = await resilientQuery(() =>
    db
      .update(txnRules)
      .set({ status })
      .where(and(eq(txnRules.id, ruleId), eq(txnRules.userId, userId)))
      .returning({ id: txnRules.id }),
  );
  return updated.length > 0;
}

/**
 * Remove a rule. Rows it already changed stay as they are, and the matching
 * offer is cleared so the habit can be offered again later.
 */
export async function deleteRule(userId: string, ruleId: number): Promise<boolean> {
  await ensureIngestSchema();
  const [rule] = await resilientQuery(() =>
    db
      .delete(txnRules)
      .where(and(eq(txnRules.id, ruleId), eq(txnRules.userId, userId)))
      .returning(),
  );
  if (!rule) return false;

  if (rule.kind === "label") {
    await resilientQuery(() =>
      db
        .delete(merchantLabelRules)
        .where(and(eq(merchantLabelRules.userId, userId), eq(merchantLabelRules.merchantName, rule.patternKey))),
    );
  }
  if (rule.kind === "ignore") {
    await resilientQuery(() =>
      db
        .delete(transactionIgnores)
        .where(and(eq(transactionIgnores.userId, userId), eq(transactionIgnores.nameKey, rule.patternKey))),
    );
  }
  await resilientQuery(() =>
    db
      .update(txnRulePrompts)
      .set({ status: "expired", updatedAt: new Date() })
      .where(
        and(
          eq(txnRulePrompts.userId, userId),
          eq(txnRulePrompts.kind, rule.kind),
          eq(txnRulePrompts.patternKey, rule.patternKey),
          eq(txnRulePrompts.status, "accepted"),
        ),
      ),
  );
  return true;
}

// ─── Rules at import time ────────────────────────────────────────────────────

export type ImportRules = {
  /** Should this incoming line be left out? Returns the rule id when so. */
  skip(line: { description: string; amount: number }, accountId: string): number | null;
  category(line: { description: string; amount: number }): number | null;
  rename(line: { description: string }): string | null;
  /** Rule ids with how many lines each one handled, for the hit counters. */
  hits: Map<number, number>;
};

export async function loadImportRules(userId: string): Promise<ImportRules> {
  const rows = await resilientQuery(() =>
    db
      .select()
      .from(txnRules)
      .where(and(eq(txnRules.userId, userId), eq(txnRules.status, "active"))),
  );
  const byKindKey = new Map<string, typeof rows>();
  for (const row of rows) {
    const k = `${row.kind}|${row.patternKey}`;
    const list = byKindKey.get(k) ?? [];
    list.push(row);
    byKindKey.set(k, list);
  }
  const hits = new Map<number, number>();
  const hit = (id: number) => hits.set(id, (hits.get(id) ?? 0) + 1);
  const find = (kind: string, description: string, amount: number | null, accountId: string | null) => {
    if (rows.length === 0) return null;
    const list = byKindKey.get(`${kind}|${descriptorKey(description).slice(0, 255)}`);
    if (!list) return null;
    const dir = amount === null ? null : direction(amount);
    return (
      list.find(
        (r) =>
          (!r.accountId || r.accountId === accountId) && (!r.direction || !dir || r.direction === dir),
      ) ?? null
    );
  };

  return {
    hits,
    skip(line, accountId) {
      const rule = find("skip", line.description, line.amount, accountId);
      if (rule) hit(rule.id);
      return rule?.id ?? null;
    },
    category(line) {
      const rule = find("category", line.description, line.amount, null);
      const id = rule ? Number(rule.value) : NaN;
      if (!rule || !Number.isInteger(id)) return null;
      hit(rule.id);
      return id;
    },
    rename(line) {
      const rule = find("rename", line.description, null, null);
      if (!rule?.value) return null;
      hit(rule.id);
      return rule.value;
    },
  };
}

export async function saveRuleHits(userId: string, hits: Map<number, number>): Promise<void> {
  for (const [id, n] of hits) {
    await resilientQuery(() =>
      db
        .update(txnRules)
        .set({ hits: sql`${txnRules.hits} + ${n}`, lastHitAt: new Date() })
        .where(and(eq(txnRules.id, id), eq(txnRules.userId, userId))),
    ).catch(() => {});
  }
}
