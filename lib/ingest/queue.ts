import "server-only";
import { randomUUID } from "crypto";

import { rawSql, resilientRawSql } from "@/lib/db";
import { ef } from "@/lib/crypto/encryption";
import { logServerError } from "@/lib/safe-error";
import { ensureIngestSchema } from "./ensure-schema";

/**
 * The import queue is the `statements` table itself.
 *
 *   uploaded   -> waiting, payload stored
 *   processing -> a worker holds it; `ai_processed_at` is its heartbeat
 *   completed / failed -> done
 *
 * Nothing lives in memory or in the browser, so closing the tab, a crashed
 * function, or a deploy mid-batch loses nothing: a row whose heartbeat stops
 * goes back to `uploaded` and the next worker picks it up.
 */

/** A worker that has not reported for this long is presumed dead. */
const LEASE_MS = 6 * 60 * 1000;
/** Pick-ups allowed before a statement is marked failed. */
export const MAX_ATTEMPTS = 3;
/** Statements one user may have in flight at once. */
const PER_USER_PARALLEL = 3;

/** `queued` while waiting; the rest while a worker holds the statement. */
export type Stage = "reading" | "matching" | "sorting" | "saving";

export type Claimed = { id: number; userId: string; attempts: number };

/** Return abandoned statements to the queue, or fail them when out of attempts. */
export async function recoverAbandoned(userId: string | null): Promise<void> {
  const cutoff = new Date(Date.now() - LEASE_MS).toISOString();
  const failure = ef("This file could not be finished after several tries. Use Re-scan to try again.");
  await resilientRawSql(() => rawSql`
    UPDATE statements
    SET status = CASE WHEN attempts >= ${MAX_ATTEMPTS} OR file_data IS NULL THEN 'failed' ELSE 'uploaded' END::statement_status,
        ai_error = CASE WHEN attempts >= ${MAX_ATTEMPTS} OR file_data IS NULL THEN ${failure} ELSE NULL END,
        stage = CASE WHEN attempts >= ${MAX_ATTEMPTS} OR file_data IS NULL THEN NULL ELSE 'queued' END,
        ai_processed_at = now()
    WHERE status = 'processing'
      AND (ai_processed_at IS NULL OR ai_processed_at < ${cutoff})
      AND (${userId}::text IS NULL OR user_id = ${userId})
  `);
}

/**
 * Take the next waiting statement. Atomic: two workers never get the same row.
 * Pass `statementId` to take one specific statement.
 *
 * Only rows marked `queued` are taken on their own. Uploads abandoned before
 * this queue existed have no stage and stay put unless asked for by id.
 */
export async function claimNext(
  userId: string | null,
  statementId: number | null = null,
): Promise<Claimed | null> {
  const rows = (await resilientRawSql(() => rawSql`
    UPDATE statements
    SET status = 'processing', ai_error = NULL, ai_processed_at = now(),
        attempts = attempts + 1, stage = 'reading'
    WHERE id = (
      SELECT s.id FROM statements s
      WHERE s.status = 'uploaded'
        AND s.file_data IS NOT NULL
        AND (${userId}::text IS NULL OR s.user_id = ${userId})
        AND (s.stage = 'queued' OR s.id = ${statementId}::int)
        AND (${statementId}::int IS NULL OR s.id = ${statementId})
        AND (
          SELECT count(*) FROM statements p
          WHERE p.user_id = s.user_id AND p.status = 'processing'
        ) < ${PER_USER_PARALLEL}
      ORDER BY s.id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    AND status = 'uploaded'
    RETURNING id, user_id AS "userId", attempts
  `)) as Claimed[];
  return rows[0] ?? null;
}

/** Report progress. Also the heartbeat that keeps the lease alive. */
export async function setStage(statementId: number, stage: Stage): Promise<void> {
  await resilientRawSql(() => rawSql`
    UPDATE statements SET stage = ${stage}, ai_processed_at = now()
    WHERE id = ${statementId} AND status = 'processing'
  `).catch(() => {});
}

/** Put a statement back in line after a failure that may pass (model or network down). */
export async function requeue(statementId: number, attempts: number, message: string): Promise<void> {
  if (attempts >= MAX_ATTEMPTS) {
    await fail(statementId, message);
    return;
  }
  await resilientRawSql(() => rawSql`
    UPDATE statements SET status = 'uploaded', stage = 'queued', ai_error = ${ef(message)}, ai_processed_at = now()
    WHERE id = ${statementId} AND status = 'processing'
  `);
}

export async function fail(statementId: number, message: string): Promise<void> {
  const trimmed = message.length > 600 ? `${message.slice(0, 600)}…` : message;
  await resilientRawSql(() => rawSql`
    UPDATE statements
    SET status = 'failed', stage = NULL, ai_error = ${ef(trimmed)}, ai_processed_at = now()
    WHERE id = ${statementId}
  `);
}

// ─── One writer per user ─────────────────────────────────────────────────────

const LOCK_TTL_SECONDS = 120;

/**
 * Run `fn` while holding this user's ledger lock. Two statements for one
 * account can be processed side by side; only the final compare-and-insert
 * step is serialised, so neither can miss rows the other is about to write.
 * The lock expires on its own if a worker dies while holding it.
 */
export async function withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const key = `ingest:${userId}`.slice(0, 300);
  const holder = randomUUID();
  const deadline = Date.now() + 90_000;

  for (;;) {
    const got = (await resilientRawSql(() => rawSql`
      INSERT INTO ingest_locks (lock_key, holder, expires_at)
      VALUES (${key}, ${holder}, now() + make_interval(secs => ${LOCK_TTL_SECONDS}))
      ON CONFLICT (lock_key) DO UPDATE
        SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
        WHERE ingest_locks.expires_at < now()
      RETURNING holder
    `)) as { holder: string }[];
    if (got[0]?.holder === holder) break;
    if (Date.now() > deadline) throw new LockTimeoutError();
    await new Promise((r) => setTimeout(r, 350 + Math.random() * 400));
  }

  try {
    return await fn();
  } finally {
    await resilientRawSql(() => rawSql`
      DELETE FROM ingest_locks WHERE lock_key = ${key} AND holder = ${holder}
    `).catch((err) => logServerError("ingest/lock-release", err));
  }
}

export class LockTimeoutError extends Error {
  constructor() {
    super("Another import is still writing. This file will be retried.");
    this.name = "LockTimeoutError";
  }
}

// ─── Draining ────────────────────────────────────────────────────────────────

/**
 * Work through the queue until it is empty or the time budget runs out.
 * `userId` null drains every user's queue (cron).
 */
export async function drainQueue(
  userId: string | null,
  options: { budgetMs: number; statementId?: number | null },
  processOne: (claimed: Claimed) => Promise<void>,
): Promise<{ processed: number; remaining: number }> {
  await ensureIngestSchema();
  const started = Date.now();
  await recoverAbandoned(userId);

  let processed = 0;
  let only = options.statementId ?? null;
  while (Date.now() - started < options.budgetMs) {
    const claimed = await claimNext(userId, only);
    if (!claimed) break;
    only = null;
    try {
      await processOne(claimed);
    } catch (err) {
      // processOne settles its own statement; this is the last line of defence.
      logServerError(`ingest/drain/${claimed.id}`, err);
      await requeue(claimed.id, claimed.attempts, "Processing was interrupted.").catch(() => {});
    }
    processed++;
  }

  const [left] = (await resilientRawSql(() => rawSql`
    SELECT count(*)::int AS n FROM statements
    WHERE status = 'uploaded' AND stage = 'queued' AND file_data IS NOT NULL
      AND (${userId}::text IS NULL OR user_id = ${userId})
  `)) as { n: number }[];
  return { processed, remaining: left?.n ?? 0 };
}
