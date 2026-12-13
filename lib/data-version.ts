import "server-only";
import { rawSql, resilientQuery, resilientRawSql } from "@/lib/db";

/**
 * Tables whose rows feed the cached transaction, cashflow and analytics reads.
 * A write to any of them moves the owner's data version, so every device drops
 * what it cached for that user. Keyed by the column that holds the Clerk id.
 */
const VERSIONED_TABLES: ReadonlyArray<readonly [table: string, userColumn: "user_id" | "clerk_user_id"]> = [
  ["transactions", "user_id"],
  ["accounts", "user_id"],
  ["statements", "user_id"],
  ["user_categories", "user_id"],
  ["transaction_ignores", "user_id"],
  ["merchant_label_rules", "user_id"],
  ["merchant_warning_rules", "user_id"],
  ["double_charge_watchlist_exclusions", "user_id"],
  ["recurring_patterns", "user_id"],
  ["budgets", "user_id"],
  ["users", "clerk_user_id"],
];

let ensurePromise: Promise<void> | null = null;

/**
 * One row per user, bumped by statement-level triggers. Triggers run inside the
 * writing statement, so no route, cron or import can change data without the
 * version moving with it.
 */
export function ensureDataVersioning(): Promise<void> {
  ensurePromise ??= (async () => {
    await resilientRawSql(() => rawSql`
      CREATE TABLE IF NOT EXISTS user_data_versions (
        user_id varchar(255) PRIMARY KEY,
        version bigint NOT NULL,
        updated_at timestamp with time zone DEFAULT now() NOT NULL
      )
    `);
    await resilientRawSql(() => rawSql`CREATE SEQUENCE IF NOT EXISTS user_data_version_seq`);
    for (const column of ["user_id", "clerk_user_id"] as const) {
      const fn = column === "user_id" ? "fintrk_bump_data_version" : "fintrk_bump_data_version_clerk";
      await resilientQuery(() =>
        rawSql.query(`
          CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $fn$
          BEGIN
            IF TG_OP = 'INSERT' THEN
              INSERT INTO user_data_versions (user_id, version, updated_at)
              SELECT u, nextval('user_data_version_seq'), now()
              FROM (SELECT DISTINCT ${column} AS u FROM fintrk_new WHERE ${column} IS NOT NULL) d
              ON CONFLICT (user_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at;
            ELSIF TG_OP = 'DELETE' THEN
              INSERT INTO user_data_versions (user_id, version, updated_at)
              SELECT u, nextval('user_data_version_seq'), now()
              FROM (SELECT DISTINCT ${column} AS u FROM fintrk_old WHERE ${column} IS NOT NULL) d
              ON CONFLICT (user_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at;
            ELSE
              INSERT INTO user_data_versions (user_id, version, updated_at)
              SELECT u, nextval('user_data_version_seq'), now()
              FROM (
                SELECT ${column} AS u FROM fintrk_new WHERE ${column} IS NOT NULL
                UNION
                SELECT ${column} AS u FROM fintrk_old WHERE ${column} IS NOT NULL
              ) d
              ON CONFLICT (user_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at;
            END IF;
            RETURN NULL;
          END
          $fn$
        `),
      );
    }
    const list = VERSIONED_TABLES.map(([t, c]) => `('${t}','${c}')`).join(",");
    await resilientQuery(() =>
      rawSql.query(`
        DO $do$
        DECLARE r record; fn text;
        BEGIN
          FOR r IN SELECT * FROM (VALUES ${list}) AS v(t, c) LOOP
            CONTINUE WHEN to_regclass('public.' || r.t) IS NULL;
            fn := CASE WHEN r.c = 'user_id' THEN 'fintrk_bump_data_version' ELSE 'fintrk_bump_data_version_clerk' END;
            EXECUTE format('CREATE OR REPLACE TRIGGER fintrk_dv_ins AFTER INSERT ON %I REFERENCING NEW TABLE AS fintrk_new FOR EACH STATEMENT EXECUTE FUNCTION %I()', r.t, fn);
            EXECUTE format('CREATE OR REPLACE TRIGGER fintrk_dv_upd AFTER UPDATE ON %I REFERENCING OLD TABLE AS fintrk_old NEW TABLE AS fintrk_new FOR EACH STATEMENT EXECUTE FUNCTION %I()', r.t, fn);
            EXECUTE format('CREATE OR REPLACE TRIGGER fintrk_dv_del AFTER DELETE ON %I REFERENCING OLD TABLE AS fintrk_old FOR EACH STATEMENT EXECUTE FUNCTION %I()', r.t, fn);
          END LOOP;
        END
        $do$
      `),
    );
  })().catch((err) => {
    ensurePromise = null;
    throw err;
  });
  return ensurePromise;
}

/** The user's current data version, as a string ("0" before their first write). */
export async function readDataVersion(userId: string): Promise<string> {
  await ensureDataVersioning();
  const rows = (await resilientRawSql(
    () => rawSql`SELECT version::text AS v FROM user_data_versions WHERE user_id = ${userId}`,
  )) as { v: string }[];
  return rows[0]?.v ?? "0";
}
