/**
 * Versioned read cache for the signed-in app.
 *
 * Every GET to a transaction-derived endpoint is answered from memory or
 * IndexedDB when it was taken at the user's current data version, so tables,
 * popups and charts reopen with no network at all. Postgres triggers move that
 * version on every write (lib/data-version.ts); one primary-key read tells a
 * device whether anything it holds is out of date.
 *
 * Writes are never cached. Any same-origin write marks everything stale before
 * it is even sent, and reads issued after it wait for the new version, so a
 * change is never hidden behind an old copy.
 */
import { FINTRK_TRANSACTIONS_CHANGED } from "@/lib/notify-transactions-changed";
import { idbClear, idbDelete, idbGet, idbIndex, idbPutMany, type StoredEntry } from "@/lib/data-cache/idb";

const CACHEABLE: RegExp[] = [
  /^\/api\/transactions$/,
  /^\/api\/transactions\/(filter-options|labels|ignore)$/,
  /^\/api\/user-categories$/,
  /^\/api\/categories\/amounts$/,
  /^\/api\/cashflow\/[a-z-]+$/,
  /^\/api\/analytics\/[a-z-]+$/,
  /^\/api\/accounts$/,
];

/** Writes to these never touch cached data, so they do not invalidate it. */
const NON_DATA_WRITES = /^\/api\/(ai|feedback|contact|track-time|quick-note|billing|sync|xref)(\/|$)/;

const VERSION_URL = "/api/sync/version";
const META_KEY = "fintrk-dc-meta";
const CHANNEL = "fintrk-data-cache";

/** A confirmed version is trusted this long before a hit also re-checks it in the background. */
const TRUST_MS = 30_000;
/** A cached read older than this is fetched again even at the same version. */
const MAX_AGE_MS = 6 * 60 * 60_000;
/** Cached reads kept on the device for instant first paint, fresh or not. */
const RETAIN_MS = 7 * 24 * 60 * 60_000;
const MEMORY_BUDGET = 24 * 1024 * 1024;
const DISK_BUDGET = 48 * 1024 * 1024;
const MAX_ENTRY = 4 * 1024 * 1024;

type Entry = StoredEntry & { parsed?: unknown; hasParsed?: boolean };

type NetResult = {
  status: number;
  statusText: string;
  ct: string;
  body: string;
  entry: Entry | null;
};

type FetchFn = typeof fetch;

let origFetch: FetchFn | null = null;
let scope: string | null = null;
let version: string | null = null;
let confirmedAt = 0;
/** Bumped when a write starts and when it ends; reads are only trusted when no write is unconfirmed. */
let mutationSeq = 0;
let confirmedSeq = 0;
let check: { p: Promise<void>; seq: number } | null = null;
let checkTimer: ReturnType<typeof setTimeout> | null = null;
let tabWriteSeq = 0;
let tabWriteTimer: ReturnType<typeof setTimeout> | null = null;
let lastActivity = 0;
let channel: BroadcastChannel | null = null;

const mem = new Map<string, Entry>();
let memSize = 0;
const disk = new Map<string, { size: number; at: number }>();
let diskSize = 0;
const pendingDisk = new Map<string, StoredEntry>();
let flushScheduled = false;
const inflight = new Map<string, Promise<NetResult>>();

let pageReadListener: ((url: string) => void) | null = null;

/* ─── Keys and freshness ─────────────────────────────────────────────────── */

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Canonical key for a same-origin cacheable URL, or null when the URL is not cached. */
export function cacheKeyFor(input: string | URL): string | null {
  if (typeof window === "undefined") return null;
  let url: URL;
  try {
    url = new URL(String(input), window.location.href);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  if (!CACHEABLE.some((re) => re.test(url.pathname))) return null;
  const params = [...url.searchParams.entries()].sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1));
  const search = new URLSearchParams(params).toString();
  return search ? `${url.pathname}?${search}` : url.pathname;
}

function isClean(): boolean {
  return version !== null && confirmedSeq === mutationSeq;
}

function isFresh(e: StoredEntry): boolean {
  return isClean() && e.v === version && e.day === today() && Date.now() - e.at < MAX_AGE_MS;
}

/* ─── Memory and disk ────────────────────────────────────────────────────── */

function remember(e: Entry) {
  const old = mem.get(e.k);
  if (old) {
    memSize -= old.size;
    mem.delete(e.k);
  }
  mem.set(e.k, e);
  memSize += e.size;
  for (const [k, v] of mem) {
    if (memSize <= MEMORY_BUDGET) break;
    mem.delete(k);
    memSize -= v.size;
  }
}

function touch(e: Entry) {
  mem.delete(e.k);
  mem.set(e.k, e);
}

function persist(e: Entry) {
  pendingDisk.set(e.k, { k: e.k, body: e.body, ct: e.ct, v: e.v, day: e.day, at: e.at, size: e.size });
  if (flushScheduled) return;
  flushScheduled = true;
  idle(() => void flushDisk(), 800);
}

async function flushDisk() {
  flushScheduled = false;
  const batch = [...pendingDisk.values()];
  pendingDisk.clear();
  if (batch.length === 0 || !scope) return;
  await idbPutMany(batch);
  for (const e of batch) {
    const old = disk.get(e.k);
    if (old) diskSize -= old.size;
    disk.set(e.k, { size: e.size, at: e.at });
    diskSize += e.size;
  }
  if (diskSize > DISK_BUDGET) await evictDisk(DISK_BUDGET * 0.8);
}

async function evictDisk(target: number) {
  const now = Date.now();
  const order = [...disk.entries()].sort((a, b) => a[1].at - b[1].at);
  const drop: string[] = [];
  for (const [k, meta] of order) {
    if (diskSize <= target && now - meta.at < RETAIN_MS) continue;
    drop.push(k);
    disk.delete(k);
    diskSize -= meta.size;
  }
  await idbDelete(drop);
}

async function loadDiskIndex() {
  const rows = await idbIndex();
  disk.clear();
  diskSize = 0;
  for (const r of rows) {
    disk.set(r.k, { size: r.size, at: r.at });
    diskSize += r.size;
  }
  await evictDisk(DISK_BUDGET * 0.8);
}

async function lookup(key: string): Promise<Entry | null> {
  const hot = mem.get(key);
  if (hot) return hot;
  const pending = pendingDisk.get(key);
  if (pending) return pending;
  if (!disk.has(key) && disk.size > 0) return null;
  const stored = await idbGet(key);
  if (!stored) return null;
  remember(stored);
  return stored;
}

function parsedOf(e: Entry): unknown {
  if (!e.hasParsed) {
    try {
      e.parsed = JSON.parse(e.body);
    } catch {
      e.parsed = null;
    }
    e.hasParsed = true;
  }
  return e.parsed;
}

/* ─── Version ────────────────────────────────────────────────────────────── */

function saveMeta() {
  try {
    window.localStorage.setItem(META_KEY, JSON.stringify({ s: scope, v: version }));
  } catch {
    /* storage unavailable */
  }
}

function applyVersion(v: string, seq: number, fromOtherTab: boolean) {
  const prev = version;
  const explainedByOwnWrite = !fromOtherTab && seq > confirmedSeq;
  version = v;
  confirmedAt = Date.now();
  if (!fromOtherTab && seq > confirmedSeq) confirmedSeq = seq;
  saveMeta();
  if (!fromOtherTab) channel?.postMessage({ t: "v", s: scope, v });
  if (prev !== null && prev !== v && !explainedByOwnWrite) announceChange();
}

/** Ask the server for the current version. Concurrent callers share one request per write sequence. */
export function checkVersion(): Promise<void> {
  if (!origFetch || !scope) return Promise.resolve();
  if (check && check.seq === mutationSeq) return check.p;
  const seq = mutationSeq;
  const fetcher = origFetch;
  const p = (async () => {
    try {
      const res = await fetcher(VERSION_URL, { cache: "no-store", credentials: "same-origin" });
      if (res.status === 401) {
        await clearDataCache();
        return;
      }
      if (!res.ok) return;
      const json = (await res.json()) as { v?: unknown };
      if (typeof json.v === "string") applyVersion(json.v, seq, false);
    } catch {
      /* offline: keep serving what is cached, re-check on the next signal */
    }
  })();
  check = { p, seq };
  void p.finally(() => {
    if (check?.p === p) check = null;
  });
  return p;
}

function scheduleCheck(delay = 0) {
  if (checkTimer) return;
  checkTimer = setTimeout(() => {
    checkTimer = null;
    void checkVersion();
  }, delay);
}

/** Check when the confirmed version is older than `maxAgeMs`. */
export function revalidateIfOlderThan(maxAgeMs: number) {
  if (Date.now() - confirmedAt > maxAgeMs) void checkVersion();
}

/** Wait (bounded) until no local write is unconfirmed. */
async function settle(timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let i = 0; i < 4 && (!isClean() || confirmedAt === 0); i++) {
    const left = deadline - Date.now();
    if (left <= 0) return;
    await Promise.race([checkVersion(), sleep(left)]);
  }
}

function announceChange() {
  window.dispatchEvent(new CustomEvent(FINTRK_TRANSACTIONS_CHANGED, { detail: { source: "sync" } }));
  window.dispatchEvent(new CustomEvent(FINTRK_DATA_REFRESHED));
}

/** Fired after this device learns that data changed elsewhere (another device, tab or a server job). */
export const FINTRK_DATA_REFRESHED = "fintrk:data-refreshed";

function beginWrite() {
  mutationSeq++;
}

function endWrite() {
  mutationSeq++;
  channel?.postMessage({ t: "w", s: scope });
  scheduleCheck();
}

/* ─── Network ────────────────────────────────────────────────────────────── */

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

function idle(fn: () => void, timeout: number) {
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
    .requestIdleCallback;
  if (ric) ric(fn, { timeout });
  else setTimeout(fn, Math.min(timeout, 200));
}

function abortError() {
  return new DOMException("The operation was aborted.", "AbortError");
}

function withSignal<T>(p: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function toResponse(body: string, status: number, statusText: string, ct: string, source: "hit" | "miss") {
  return new Response(body, {
    status,
    statusText,
    headers: { "content-type": ct || "application/json", "x-fintrk-cache": source },
  });
}

function network(key: string, url: string, init?: RequestInit): Promise<NetResult> {
  const running = inflight.get(key);
  if (running) return running;
  const fetcher = origFetch!;
  const p = (async (): Promise<NetResult> => {
    // Any version known before the request starts is no newer than the data it
    // returns, so it is a safe stamp. After a local write, wait for the new one
    // so the read is not fetched a second time.
    if (confirmedSeq !== mutationSeq) await settle();
    const stamp = confirmedSeq === mutationSeq ? version : null;
    const seqAtStart = mutationSeq;
    const shared: RequestInit = { ...init, signal: undefined, credentials: init?.credentials ?? "same-origin" };
    const res = await fetcher(url, shared);
    const body = await res.text();
    const ct = res.headers.get("content-type") ?? "";
    if (res.status === 401) void clearDataCache();
    let entry: Entry | null = null;
    if (res.status === 200 && ct.includes("json") && body.length <= MAX_ENTRY && scope) {
      entry = {
        k: key,
        body,
        ct,
        v: mutationSeq === seqAtStart ? stamp : null,
        day: today(),
        at: Date.now(),
        size: body.length,
      };
      remember(entry);
      persist(entry);
    }
    return { status: res.status, statusText: res.statusText, ct, body, entry };
  })();
  inflight.set(key, p);
  void p.finally(() => inflight.delete(key)).catch(() => {});
  return p;
}

async function cachedGet(key: string, url: string, init?: RequestInit): Promise<Response> {
  pageReadListener?.(key);
  const bypass = init?.cache === "reload";
  if (!bypass) {
    const e = await lookup(key);
    if (e) {
      if (confirmedAt === 0 || !isClean()) await settle();
      if (isFresh(e)) {
        touch(e);
        if (Date.now() - confirmedAt > TRUST_MS) void checkVersion();
        if (init?.signal?.aborted) throw abortError();
        return toResponse(e.body, 200, "OK", e.ct, "hit");
      }
    }
  }
  const r = await withSignal(network(key, url, init), init?.signal);
  return toResponse(r.body, r.status, r.statusText, r.ct, "miss");
}

function describe(input: RequestInfo | URL, init?: RequestInit): { url: URL; method: string } | null {
  try {
    if (typeof input === "string" || input instanceof URL) {
      return { url: new URL(String(input), window.location.href), method: (init?.method ?? "GET").toUpperCase() };
    }
    if (input instanceof Request) {
      return { url: new URL(input.url), method: (init?.method ?? input.method).toUpperCase() };
    }
  } catch {
    /* unparseable: pass through */
  }
  return null;
}

async function interceptedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const fetcher = origFetch!;
  if (window.location.pathname.startsWith("/demo")) return fetcher(input, init);
  const d = scope ? describe(input, init) : null;
  if (!d || d.url.origin !== window.location.origin) return fetcher(input, init);
  if (d.method === "GET" && !(input instanceof Request)) {
    const key = cacheKeyFor(d.url);
    if (key) return cachedGet(key, d.url.pathname + d.url.search, init);
    return fetcher(input, init);
  }
  if (d.method === "GET" || d.method === "HEAD" || NON_DATA_WRITES.test(d.url.pathname)) return fetcher(input, init);
  beginWrite();
  try {
    return await fetcher(input, init);
  } finally {
    endWrite();
  }
}

/* ─── Public API ─────────────────────────────────────────────────────────── */

/**
 * Last cached JSON for a URL from memory, fresh or not, without waiting. For
 * painting a table or popup instantly before its request settles. Treat the
 * result as read-only: it is shared.
 */
export function peekCached<T = unknown>(url: string): { data: T; fresh: boolean } | null {
  const key = cacheKeyFor(url);
  if (!key || !scope) return null;
  const e = mem.get(key) ?? pendingDisk.get(key);
  if (!e) return null;
  const data = parsedOf(e as Entry);
  return data == null ? null : { data: data as T, fresh: isFresh(e) };
}

/** Like `peekCached`, but also looks on disk. */
export async function readCached<T = unknown>(url: string): Promise<{ data: T; fresh: boolean } | null> {
  const key = cacheKeyFor(url);
  if (!key || !scope) return null;
  const e = await lookup(key);
  if (!e) return null;
  const data = parsedOf(e);
  return data == null ? null : { data: data as T, fresh: isFresh(e) };
}

const PREFETCH_WINDOW_MS = 10 * 60_000;
const PREFETCH_PER_WINDOW = 40;
let prefetchStamps: number[] = [];
let prefetchRunning = 0;
const prefetchQueue: string[] = [];

function prefetchAllowed(): boolean {
  if (document.visibilityState !== "visible") return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? "")) return false;
  const now = Date.now();
  prefetchStamps = prefetchStamps.filter((t) => now - t < PREFETCH_WINDOW_MS);
  return prefetchStamps.length < PREFETCH_PER_WINDOW;
}

function pumpPrefetch() {
  while (prefetchRunning < 2 && prefetchQueue.length > 0) {
    const url = prefetchQueue.shift()!;
    const key = cacheKeyFor(url);
    if (!key) continue;
    prefetchRunning++;
    void (async () => {
      try {
        const e = await lookup(key);
        if (e && isFresh(e)) return;
        if (!prefetchAllowed()) return;
        prefetchStamps.push(Date.now());
        await network(key, url);
      } catch {
        /* a failed prefetch costs nothing but the attempt */
      } finally {
        prefetchRunning--;
        pumpPrefetch();
      }
    })();
  }
}

/**
 * Warm the cache for a URL the user is likely to open next. Skipped when it is
 * already fresh, the tab is hidden, the connection is metered, or the
 * per-device prefetch budget is spent.
 */
export function prefetchUrl(url: string) {
  if (!scope || !origFetch || !cacheKeyFor(url)) return;
  if (prefetchQueue.includes(url)) return;
  if (prefetchQueue.length > 24) prefetchQueue.shift();
  prefetchQueue.push(url);
  pumpPrefetch();
}

/** Called with the cache key of every page-initiated cached read (not prefetches). */
export function onPageRead(listener: ((key: string) => void) | null) {
  pageReadListener = listener;
}

/** Drop every cached read on this device (sign-out, user switch, expired session). */
export async function clearDataCache(): Promise<void> {
  mem.clear();
  memSize = 0;
  pendingDisk.clear();
  disk.clear();
  diskSize = 0;
  version = null;
  confirmedAt = 0;
  try {
    window.localStorage.removeItem(META_KEY);
  } catch {
    /* storage unavailable */
  }
  channel?.postMessage({ t: "x" });
  await idbClear();
}

function onChannel(msg: MessageEvent) {
  const m = msg.data as { t?: string; s?: string; v?: string } | null;
  if (!m || typeof m.t !== "string") return;
  if (m.t === "x") {
    mem.clear();
    memSize = 0;
    pendingDisk.clear();
    disk.clear();
    diskSize = 0;
    version = null;
    confirmedAt = 0;
    return;
  }
  if (m.s !== scope) return;
  if (m.t === "w") {
    mutationSeq++;
    tabWriteSeq = mutationSeq;
    if (tabWriteTimer) clearTimeout(tabWriteTimer);
    tabWriteTimer = setTimeout(() => {
      tabWriteTimer = null;
      if (!isClean()) void checkVersion();
    }, 3000);
    return;
  }
  if (m.t === "v" && typeof m.v === "string") {
    if (tabWriteSeq && tabWriteSeq === mutationSeq) {
      confirmedSeq = mutationSeq;
      tabWriteSeq = 0;
      if (tabWriteTimer) clearTimeout(tabWriteTimer);
      tabWriteTimer = null;
    }
    applyVersion(m.v, confirmedSeq, true);
  }
}

/**
 * Install once per page load, before any child fetches. `userScope` is the
 * signed-in user's id; a different user on the same device starts empty.
 */
export function installDataCache(userScope: string) {
  if (typeof window === "undefined" || !userScope) return;
  if (origFetch) {
    if (scope !== userScope) {
      scope = userScope;
      void clearDataCache().then(() => {
        saveMeta();
        void checkVersion();
      });
    }
    return;
  }
  origFetch = window.fetch.bind(window);
  window.fetch = interceptedFetch as FetchFn;

  let meta: { s?: string; v?: string | null } | null = null;
  try {
    meta = JSON.parse(window.localStorage.getItem(META_KEY) ?? "null");
  } catch {
    meta = null;
  }
  scope = userScope;
  if (meta?.s === userScope && typeof meta.v === "string") {
    version = meta.v;
  } else {
    void idbClear();
    saveMeta();
  }

  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = onChannel;
  } catch {
    channel = null;
  }

  void checkVersion();
  idle(() => void loadDiskIndex(), 3000);

  const onVisible = () => {
    if (document.visibilityState === "visible") revalidateIfOlderThan(10_000);
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  window.addEventListener("online", () => void checkVersion());
  window.addEventListener("pageshow", (e) => {
    if ((e as PageTransitionEvent).persisted) void checkVersion();
  });

  const markActive = () => {
    lastActivity = Date.now();
  };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"] as const) {
    window.addEventListener(type, markActive, { passive: true, capture: true });
  }
  // While someone is actually using the app, notice changes made on other devices.
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (Date.now() - lastActivity > 120_000) return;
    revalidateIfOlderThan(45_000);
  }, 15_000);

  // Edits announced by screens that saved through a path this file does not see.
  window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, (e) => {
    const source = (e as CustomEvent<{ source?: string } | undefined>).detail?.source;
    if (source === "sync") return;
    if (check && check.seq === mutationSeq) return;
    beginWrite();
    endWrite();
  });
}
