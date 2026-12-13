import assert from "node:assert/strict";
import test from "node:test";

/* A browser just big enough for the cache: no IndexedDB, so memory only. */
const ORIGIN = "https://app.test";
let serverVersion = 5;
let rows = ["a"];
const calls: string[] = [];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let gate: Promise<void> | null = null;

async function server(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input), ORIGIN);
  const method = (init?.method ?? "GET").toUpperCase();
  calls.push(`${method} ${url.pathname}${url.search}`);
  await new Promise((r) => setTimeout(r, 5));
  if (url.pathname === "/api/sync/version") return json({ v: String(serverVersion) });
  if (method !== "GET") {
    if (gate) await gate;
    serverVersion++;
    rows = [...rows, `w${serverVersion}`];
    return json({ ok: true });
  }
  if (url.pathname === "/api/transactions") return json({ data: rows });
  return json({ other: url.pathname });
}

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const win = new EventTarget() as EventTarget & Record<string, unknown>;
Object.assign(win, {
  location: { href: `${ORIGIN}/dashboard/transactions`, origin: ORIGIN, pathname: "/dashboard/transactions" },
  localStorage: new MemoryStorage(),
  fetch: server,
});
const g = globalThis as Record<string, unknown>;
g.window = win;
g.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
g.BroadcastChannel = undefined;
const realSetInterval = setInterval;
g.setInterval = ((fn: () => void, ms: number) => realSetInterval(fn, ms).unref()) as unknown;

const flush = () => new Promise((r) => setTimeout(r, 30));
const countOf = (prefix: string) => calls.filter((c) => c.startsWith(prefix)).length;
const get = async (path: string, init?: RequestInit) => {
  const res = await (win.fetch as typeof fetch)(path, init);
  return { body: (await res.json()) as { data?: string[] }, source: res.headers.get("x-fintrk-cache") };
};

test("reads are served from cache until the data version moves", async () => {
  const core = await import("./core");
  core.installDataCache("user_1");
  await flush();
  assert.equal(countOf("GET /api/sync/version"), 1, "boot checks the version once");

  const first = await get("/api/transactions?page=1&sortBy=posted_date");
  assert.equal(first.source, "miss");
  const before = countOf("GET /api/transactions");

  const again = await get("/api/transactions?sortBy=posted_date&page=1");
  assert.equal(again.source, "hit", "same query in any parameter order is a hit");
  assert.deepEqual(again.body.data, ["a"]);
  assert.equal(countOf("GET /api/transactions"), before, "a hit makes no request");

  assert.deepEqual(core.peekCached<{ data: string[] }>("/api/transactions?page=1&sortBy=posted_date")?.data.data, ["a"]);
});

test("a local write makes every cached read stale before it returns", async () => {
  await (win.fetch as typeof fetch)("/api/transactions", { method: "PATCH", body: "{}" });
  const after = await get("/api/transactions?page=1&sortBy=posted_date");
  assert.equal(after.source, "miss");
  assert.deepEqual(after.body.data, ["a", "w6"], "the edit is visible on the very next read");

  const settled = await get("/api/transactions?page=1&sortBy=posted_date");
  assert.equal(settled.source, "hit", "the refetched copy is trusted at the new version");
});

test("a read that overlaps a write is never trusted", async () => {
  let release!: () => void;
  gate = new Promise<void>((r) => (release = r));
  const writing = (win.fetch as typeof fetch)("/api/transactions", { method: "PUT", body: "{}" });
  const during = await get("/api/analytics/merchants?x=1");
  assert.equal(during.source, "miss");
  release();
  await writing;
  gate = null;
  const later = await get("/api/analytics/merchants?x=1");
  assert.equal(later.source, "miss", "the copy taken mid-write is fetched again");
  const settled = await get("/api/analytics/merchants?x=1");
  assert.equal(settled.source, "hit");
});

test("a change made elsewhere is picked up and announced", async () => {
  const core = await import("./core");
  let announced = 0;
  win.addEventListener(core.FINTRK_DATA_REFRESHED, () => announced++);
  serverVersion += 1;
  core.revalidateIfOlderThan(0);
  await flush();
  assert.equal(announced, 1);
  const fresh = await get("/api/transactions?page=1&sortBy=posted_date");
  assert.equal(fresh.source, "miss");
});

test("writes that cannot touch cached data leave the cache alone", async () => {
  await get("/api/transactions?page=1&sortBy=posted_date");
  await (win.fetch as typeof fetch)("/api/ai/chat", { method: "POST", body: "{}" });
  const hit = await get("/api/transactions?page=1&sortBy=posted_date");
  assert.equal(hit.source, "hit");
});

test("uncached endpoints and other origins pass straight through", async () => {
  const before = calls.length;
  const res = await (win.fetch as typeof fetch)("/api/net-worth");
  assert.equal(res.headers.get("x-fintrk-cache"), null);
  await (win.fetch as typeof fetch)("/api/net-worth");
  assert.equal(calls.length, before + 2);
});

test("an aborted read rejects without poisoning the shared copy", async () => {
  serverVersion += 1;
  const core = await import("./core");
  core.revalidateIfOlderThan(0);
  await flush();
  const ctrl = new AbortController();
  const pending = get("/api/transactions?page=2", { signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await flush();
  const hit = await get("/api/transactions?page=2");
  assert.equal(hit.source, "hit", "the request finished in the background and was kept");
});

test("signing out wipes the device copy", async () => {
  const core = await import("./core");
  await core.clearDataCache();
  assert.equal(core.peekCached("/api/transactions?page=1&sortBy=posted_date"), null);
});
