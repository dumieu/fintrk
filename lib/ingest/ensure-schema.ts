import "server-only";
import { rawSql, resilientRawSql } from "@/lib/db";

let ensurePromise: Promise<void> | null = null;

/**
 * Storage for the import queue, the learning signals, and the user's
 * automations. Everything here is additive and idempotent: new columns are
 * nullable or defaulted, so code that predates them keeps working.
 *
 * Call this before any Drizzle insert or whole-row select on `statements` or
 * `transactions`: those statements name every column, including the new ones.
 */
export function ensureIngestSchema(): Promise<void> {
  ensurePromise ??= (async () => {
    // One round trip when everything is already in place.
    const [probe] = (await resilientRawSql(() => rawSql`
      SELECT
        to_regclass('public.txn_rule_prompts_user_fp_idx') IS NOT NULL
        AND to_regclass('public.ingest_format_memory_user_sig_idx') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'statements' AND column_name = 'supersedes_id'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'category_source'
        ) AS ready
    `)) as { ready: boolean }[];
    if (probe?.ready) return;

    const run = (query: () => ReturnType<typeof rawSql>) => resilientRawSql(query);

    // ── Queue state on statements ───────────────────────────────────────────
    await run(() => rawSql`ALTER TABLE statements ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0`);
    await run(() => rawSql`ALTER TABLE statements ADD COLUMN IF NOT EXISTS stage varchar(24)`);
    await run(() => rawSql`ALTER TABLE statements ADD COLUMN IF NOT EXISTS summary jsonb`);
    await run(() => rawSql`ALTER TABLE statements ADD COLUMN IF NOT EXISTS supersedes_id integer`);
    await run(() => rawSql`
      CREATE INDEX IF NOT EXISTS statements_queue_idx ON statements (status, id)
      WHERE status IN ('uploaded', 'processing')
    `);

    // ── Who decided a transaction's category ────────────────────────────────
    await run(() => rawSql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS category_source varchar(12)`);

    // ── Large uploads arrive in pieces ──────────────────────────────────────
    await run(() => rawSql`
      CREATE TABLE IF NOT EXISTS ingest_chunks (
        user_id varchar(255) NOT NULL,
        upload_id varchar(64) NOT NULL,
        idx integer NOT NULL,
        data text NOT NULL,
        created_at timestamp with time zone DEFAULT now() NOT NULL,
        PRIMARY KEY (user_id, upload_id, idx)
      )
    `);

    // ── One import writes to a user's ledger at a time ──────────────────────
    await run(() => rawSql`
      CREATE TABLE IF NOT EXISTS ingest_locks (
        lock_key varchar(300) PRIMARY KEY,
        holder varchar(64) NOT NULL,
        expires_at timestamp with time zone NOT NULL
      )
    `);

    // ── Remembered export layouts: repeat files need no model call ──────────
    await run(() => rawSql`
      CREATE TABLE IF NOT EXISTS ingest_format_memory (
        id serial PRIMARY KEY,
        user_id varchar(255) NOT NULL,
        header_sig varchar(64) NOT NULL,
        mapping jsonb NOT NULL,
        meta jsonb NOT NULL,
        uses integer NOT NULL DEFAULT 1,
        updated_at timestamp with time zone DEFAULT now() NOT NULL
      )
    `);
    await run(() => rawSql`
      CREATE UNIQUE INDEX IF NOT EXISTS ingest_format_memory_user_sig_idx
      ON ingest_format_memory (user_id, header_sig)
    `);

    // ── Rows the user deleted: never imported again ─────────────────────────
    await run(() => rawSql`
      CREATE TABLE IF NOT EXISTS txn_tombstones (
        id serial PRIMARY KEY,
        user_id varchar(255) NOT NULL,
        account_id uuid NOT NULL,
        statement_id integer,
        dedupe_signature text NOT NULL,
        occurrence_index integer NOT NULL DEFAULT 0,
        posted_date date NOT NULL,
        base_amount numeric(15, 4) NOT NULL,
        raw_description text NOT NULL,
        reference_id varchar(128),
        created_at timestamp with time zone DEFAULT now() NOT NULL
      )
    `);
    await run(() => rawSql`
      CREATE UNIQUE INDEX IF NOT EXISTS txn_tombstones_identity_idx
      ON txn_tombstones (account_id, dedupe_signature, occurrence_index)
    `);
    await run(() => rawSql`
      CREATE INDEX IF NOT EXISTS txn_tombstones_account_date_idx
      ON txn_tombstones (user_id, account_id, posted_date)
    `);

    // ── What the user did by hand (evidence for automation offers) ──────────
    await run(() => rawSql`
      CREATE TABLE IF NOT EXISTS txn_learning_events (
        id serial PRIMARY KEY,
        user_id varchar(255) NOT NULL,
        kind varchar(12) NOT NULL,
        pattern_key varchar(255) NOT NULL,
        display_name varchar(255) NOT NULL,
        transaction_id uuid,
        account_id uuid,
        direction varchar(3) NOT NULL,
        value varchar(255),
        created_at timestamp with time zone DEFAULT now() NOT NULL
      )
    `);
    await run(() => rawSql`
      CREATE INDEX IF NOT EXISTS txn_learning_events_user_key_idx
      ON txn_learning_events (user_id, kind, pattern_key)
    `);

    // ── Automations the user agreed to ──────────────────────────────────────
    await run(() => rawSql`
      CREATE TABLE IF NOT EXISTS txn_rules (
        id serial PRIMARY KEY,
        user_id varchar(255) NOT NULL,
        kind varchar(12) NOT NULL,
        pattern_key varchar(255) NOT NULL,
        display_name varchar(255) NOT NULL,
        account_id uuid,
        direction varchar(3),
        value varchar(255),
        status varchar(8) NOT NULL DEFAULT 'active',
        hits integer NOT NULL DEFAULT 0,
        last_hit_at timestamp with time zone,
        created_at timestamp with time zone DEFAULT now() NOT NULL
      )
    `);
    await run(() => rawSql`
      CREATE UNIQUE INDEX IF NOT EXISTS txn_rules_identity_idx
      ON txn_rules (user_id, kind, pattern_key, (coalesce(account_id::text, '*')))
    `);

    // ── Offers shown to the user, and what they answered ────────────────────
    await run(() => rawSql`
      CREATE TABLE IF NOT EXISTS txn_rule_prompts (
        id serial PRIMARY KEY,
        user_id varchar(255) NOT NULL,
        fingerprint varchar(400) NOT NULL,
        kind varchar(12) NOT NULL,
        pattern_key varchar(255) NOT NULL,
        display_name varchar(255) NOT NULL,
        account_id uuid,
        direction varchar(3),
        value varchar(255),
        evidence integer NOT NULL DEFAULT 0,
        affected integer NOT NULL DEFAULT 0,
        status varchar(10) NOT NULL DEFAULT 'pending',
        snooze_evidence integer NOT NULL DEFAULT 0,
        created_at timestamp with time zone DEFAULT now() NOT NULL,
        updated_at timestamp with time zone DEFAULT now() NOT NULL
      )
    `);
    // Created last: the readiness probe above checks for this index.
    await run(() => rawSql`
      CREATE UNIQUE INDEX IF NOT EXISTS txn_rule_prompts_user_fp_idx
      ON txn_rule_prompts (user_id, fingerprint)
    `);
  })().catch((err) => {
    ensurePromise = null;
    throw err;
  });

  return ensurePromise;
}
