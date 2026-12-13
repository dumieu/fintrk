/**
 * Learns, per device, which screen tends to follow which, and which reads each
 * screen makes when it opens. That is enough to warm the next screen's data
 * while the user is still reading this one.
 */
import { cacheKeyFor, onPageRead, prefetchUrl } from "@/lib/data-cache/core";

const NAV_KEY = "fintrk-dc-nav";
const PAGES_KEY = "fintrk-dc-pages";
/** Reads made this long after arriving on a screen count as that screen's opening reads. */
const RECORD_MS = 6_000;
const MAX_URLS_PER_PAGE = 16;
const MAX_PAGES = 40;

type NavModel = Record<string, Record<string, number>>;
type PageModel = Record<string, { urls: string[]; at: number }>;

let nav: NavModel | null = null;
let pages: PageModel | null = null;
let currentPath: string | null = null;
let arrivedAt = 0;
let recording: Set<string> | null = null;
let recordTimer: ReturnType<typeof setTimeout> | null = null;

function load<T>(key: string): T | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(key) ?? "null");
    return raw && typeof raw === "object" ? (raw as T) : null;
  } catch {
    return null;
  }
}

function save(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

function navModel(): NavModel {
  nav ??= load<NavModel>(NAV_KEY) ?? {};
  return nav;
}

function pageModel(): PageModel {
  pages ??= load<PageModel>(PAGES_KEY) ?? {};
  return pages;
}

function flushRecording() {
  if (recordTimer) clearTimeout(recordTimer);
  recordTimer = null;
  if (!currentPath || !recording || recording.size === 0) {
    recording = null;
    return;
  }
  const model = pageModel();
  model[currentPath] = { urls: [...recording], at: Date.now() };
  const paths = Object.keys(model);
  if (paths.length > MAX_PAGES) {
    paths
      .sort((a, b) => model[a].at - model[b].at)
      .slice(0, paths.length - MAX_PAGES)
      .forEach((p) => delete model[p]);
  }
  save(PAGES_KEY, model);
  recording = null;
}

function noteTransition(from: string, to: string) {
  const model = navModel();
  const row = (model[from] ??= {});
  row[to] = (row[to] ?? 0) + 1;
  const total = Object.values(row).reduce((a, b) => a + b, 0);
  // Recent habits outweigh old ones.
  if (total > 60) for (const k of Object.keys(row)) row[k] = Math.round(row[k] * 0.7 * 100) / 100;
  save(NAV_KEY, model);
}

/** Call on every route change. */
export function notePageView(path: string) {
  if (path === currentPath) return;
  flushRecording();
  if (currentPath) noteTransition(currentPath, path);
  currentPath = path;
  arrivedAt = Date.now();
  recording = new Set();
  recordTimer = setTimeout(flushRecording, RECORD_MS);
}

/** Screens likely to be opened next from `path`, most likely first. */
export function predictNext(path: string, limit = 2): string[] {
  const row = navModel()[path];
  if (!row) return [];
  const total = Object.values(row).reduce((a, b) => a + b, 0);
  return Object.entries(row)
    .filter(([to, n]) => to !== path && n >= 2 && n / total >= 0.2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([to]) => to);
}

/** Warm the reads a screen made the last time it opened on this device. */
export function prefetchPage(path: string) {
  const entry = pageModel()[path];
  if (!entry) return;
  for (const url of entry.urls) prefetchUrl(url);
}

let installed = false;

export function installPredictor() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  onPageRead((key) => {
    if (!recording || Date.now() - arrivedAt > RECORD_MS) return;
    if (recording.size < MAX_URLS_PER_PAGE && cacheKeyFor(key)) recording.add(key);
  });
}
