"use client";

/**
 * The browser side of the import queue: one poller and up to three workers per
 * tab, shared by every component that shows import state.
 *
 * The queue itself lives in the database. This only watches it and keeps
 * workers running while statements wait, so an import continues on whatever
 * page the user is on and picks up again after a reload.
 */
import { useSyncExternalStore } from "react";
import { dispatchTransactionsChanged } from "@/lib/notify-transactions-changed";

export type StatementState = {
  id: number;
  fileName: string;
  status: "uploaded" | "processing" | "completed" | "failed";
  stage: string | null;
  attempts: number;
  transactionsImported: number | null;
  transactionsDuplicate: number | null;
  aiError: string | null;
  summary: unknown;
  createdAt: string;
};

export type IngestSnapshot = {
  /** Every statement seen this session, by id. Finished ones are kept. */
  rows: ReadonlyMap<number, StatementState>;
  /** Statements waiting or being imported right now. */
  active: StatementState[];
  waiting: number;
  /** The current run: statements this tab saw in the queue, finished or not, until dismissed. */
  batch: StatementState[];
  /** Goes up each time a statement finishes or fails. */
  finishedTick: number;
  ready: boolean;
};

const EMPTY: IngestSnapshot = { rows: new Map(), active: [], waiting: 0, batch: [], finishedTick: 0, ready: false };

const MAX_WORKERS = 3;
const POLL_BUSY_MS = 2500;
const POLL_IDLE_MS = 20_000;
const WORKER_COOLDOWN_MS = 4000;

let snapshot: IngestSnapshot = EMPTY;
const listeners = new Set<() => void>();
const tracked = new Set<number>();
/** Ids of the current run, in the order they were first seen in the queue. */
const batchIds = new Set<number>();

let users = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let polling = false;
let pollQueued = false;
let workers = 0;
let workersOff = false;
let cooldownUntil = 0;
/** Bumped when this tab changes the queue, so an answer already on its way is not mistaken for news. */
let epoch = 0;

const isDone = (row: StatementState | undefined) => row?.status === "completed" || row?.status === "failed";

function emit(next: IngestSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function addedBy(row: StatementState): number {
  const summary = row.summary as { added?: unknown } | null;
  return typeof summary?.added === "number" ? summary.added : (row.transactionsImported ?? 0);
}

function apply(data: {
  processing?: StatementState[];
  recentlyFinished?: StatementState[];
  tracked?: StatementState[];
  waiting?: number;
}) {
  const active = data.processing ?? [];
  const incoming = [...active, ...(data.recentlyFinished ?? []), ...(data.tracked ?? [])];
  const previous = snapshot.rows;

  // Finished statements stay known; anything unfinished must be confirmed by
  // the server, so a deleted statement does not linger as "importing".
  const rows = new Map<number, StatementState>();
  for (const [id, row] of previous) if (isDone(row)) rows.set(id, row);
  for (const row of incoming) rows.set(row.id, row);

  for (const row of active) batchIds.add(row.id);
  const batch: StatementState[] = [];
  for (const id of batchIds) {
    const row = rows.get(id);
    if (row) batch.push(row);
    else batchIds.delete(id);
  }

  let finished = 0;
  let ledgerChanged = false;
  const counted = new Set<number>();
  for (const row of incoming) {
    // One statement can be in the answer twice (recently finished, and asked for by id).
    if (!isDone(row) || counted.has(row.id)) continue;
    counted.add(row.id);
    const before = previous.get(row.id);
    const justFinished = before ? !isDone(before) : snapshot.ready && tracked.has(row.id);
    if (!justFinished) continue;
    finished++;
    if (row.status === "completed" && addedBy(row) > 0) ledgerChanged = true;
  }

  emit({
    rows,
    active,
    waiting: typeof data.waiting === "number" ? data.waiting : 0,
    batch,
    finishedTick: snapshot.finishedTick + finished,
    ready: true,
  });
  if (ledgerChanged) dispatchTransactionsChanged();
  ensureWorkers();
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (users === 0) return;
  const busy = snapshot.active.length > 0 || workers > 0;
  timer = setTimeout(() => void poll(), busy ? POLL_BUSY_MS : POLL_IDLE_MS);
}

async function poll() {
  if (polling) {
    pollQueued = true;
    return;
  }
  polling = true;
  const asked = epoch;
  try {
    const ids = [...tracked].slice(-200);
    const res = await fetch(`/api/ingest/status${ids.length > 0 ? `?ids=${ids.join(",")}` : ""}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (asked === epoch) apply(data);
      else pollQueued = true;
    }
  } catch {
    // Offline or a blip: the next poll tries again.
  } finally {
    polling = false;
    if (pollQueued) {
      pollQueued = false;
      void poll();
    } else {
      schedule();
    }
  }
}

function ensureWorkers() {
  if (workersOff || Date.now() < cooldownUntil) return;
  const wanted = Math.min(MAX_WORKERS, snapshot.waiting);
  while (workers < wanted) {
    workers++;
    void work();
  }
}

/** One worker: ask the server to import waiting statements until none are left. */
async function work() {
  try {
    for (;;) {
      let result: { processed?: number; remaining?: number; demo?: boolean } | null = null;
      try {
        const res = await fetch("/api/ingest/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (res.ok) result = await res.json();
      } catch {
        result = null;
      }
      // The demo answers writes itself; nothing is ever queued there.
      if (result?.demo) {
        workersOff = true;
        return;
      }
      const processed = result?.processed ?? 0;
      if (processed === 0) {
        // Nothing to take (another tab has it) or the call failed: wait before trying again.
        cooldownUntil = Date.now() + WORKER_COOLDOWN_MS;
        return;
      }
      void poll();
      if ((result?.remaining ?? 0) === 0) return;
    }
  } finally {
    workers--;
    void poll();
  }
}

/** The user has seen the result of the run: start counting afresh. */
export function dismissBatch(): void {
  for (const row of snapshot.batch) if (isDone(row)) batchIds.delete(row.id);
  emit({ ...snapshot, batch: snapshot.batch.filter((row) => !isDone(row)) });
}

/** Check the queue now instead of at the next tick. */
export function pokeIngest(): void {
  if (typeof window === "undefined") return;
  void poll();
}

/** Keep reporting on these statements even after they leave the recent window. */
export function trackStatements(ids: Iterable<number>): void {
  let added = false;
  for (const id of ids) {
    if (Number.isInteger(id) && id > 0 && !tracked.has(id)) {
      tracked.add(id);
      added = true;
    }
  }
  if (added) pokeIngest();
}

/**
 * Read a stored statement again (also how a failed one is retried). Rows
 * already imported are left alone; anything missing is added.
 */
export async function rescanStatement(statementId: number): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/statements/${statementId}`, { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as { error?: string; demo?: boolean };
    if (body.demo) return { ok: false, error: "Imports are turned off in the demo." };
    if (!res.ok) return { ok: false, error: body.error ?? "Could not re-scan this statement." };
    // Show it as waiting straight away; the next poll brings the real state.
    epoch++;
    const rows = new Map(snapshot.rows);
    const known = rows.get(statementId);
    if (known) rows.set(statementId, { ...known, status: "uploaded", stage: "queued", attempts: 0, aiError: null });
    emit({ ...snapshot, rows, batch: snapshot.batch.map((row) => rows.get(row.id) ?? row) });
    tracked.add(statementId);
    pokeIngest();
    return { ok: true };
  } catch {
    return { ok: false, error: "Network error. Try again." };
  }
}

function onVisible() {
  if (document.visibilityState === "visible") pokeIngest();
}

/** Start watching the queue. Call the returned function to stop. Safe to call from several components. */
export function startIngestEngine(): () => void {
  users++;
  if (users === 1) {
    document.addEventListener("visibilitychange", onVisible);
    void poll();
  }
  return () => {
    users = Math.max(0, users - 1);
    if (users === 0) {
      document.removeEventListener("visibilitychange", onVisible);
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

export function subscribeIngest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getIngestSnapshot = (): IngestSnapshot => snapshot;

export function useIngest(): IngestSnapshot {
  return useSyncExternalStore(subscribeIngest, getIngestSnapshot, () => EMPTY);
}
