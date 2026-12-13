/** Device-local memory: last dashboard page and Spend Intelligence filters. */

import { coerceTaxonomy, type TaxonomyPick } from "@/lib/analytics/taxonomy-filter";

const PAGE_KEY = "fintrk-last-page";
const FILTER_KEY = "fintrk-spend-filters";

const MONTH = /^\d{4}-\d{2}$/;

export type SpendFilterMemory = {
  granularity: "day" | "month" | "quarter" | "year";
  minAmount: number;
  maxAmount: number;
  monthFrom: string | null;
  monthTo: string | null;
  solo: string | null;
  hidden: string[];
  hiddenSubs: string[];
  merchantQuery: string;
  taxonomy: TaxonomyPick;
};

const EMPTY: SpendFilterMemory = {
  granularity: "month",
  minAmount: 0,
  maxAmount: 10_000,
  monthFrom: null,
  monthTo: null,
  solo: null,
  hidden: [],
  hiddenSubs: [],
  merchantQuery: "",
  taxonomy: { c: [], s: [], l: [] },
};

function monthOrNull(v: unknown): string | null {
  return typeof v === "string" && MONTH.test(v) ? v : null;
}

function names(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((s): s is string => typeof s === "string" && s.length > 0 && s.length <= 128);
}

export function readSpendFilters(): SpendFilterMemory {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = JSON.parse(window.localStorage.getItem(FILTER_KEY) ?? "null") as Partial<SpendFilterMemory> | null;
    if (!raw || typeof raw !== "object") return EMPTY;
    const granularity =
      raw.granularity === "day" ||
      raw.granularity === "quarter" ||
      raw.granularity === "year" ||
      raw.granularity === "month"
        ? raw.granularity
        : "month";
    const minAmount = Number(raw.minAmount);
    const maxAmount = Number(raw.maxAmount);
    const from = monthOrNull(raw.monthFrom);
    const to = monthOrNull(raw.monthTo);
    const span = from && to && from <= to ? { monthFrom: from, monthTo: to } : { monthFrom: null, monthTo: null };
    return {
      granularity,
      minAmount: Number.isFinite(minAmount) && minAmount >= 0 ? minAmount : 0,
      maxAmount: Number.isFinite(maxAmount) && maxAmount > 0 ? maxAmount : 10_000,
      ...span,
      solo: typeof raw.solo === "string" && raw.solo.length <= 128 ? raw.solo : null,
      hidden: names(raw.hidden),
      hiddenSubs: names(raw.hiddenSubs),
      merchantQuery: typeof raw.merchantQuery === "string" ? raw.merchantQuery.slice(0, 80) : "",
      taxonomy: coerceTaxonomy(raw.taxonomy),
    };
  } catch {
    return EMPTY;
  }
}

export function writeSpendFilters(patch: Partial<SpendFilterMemory>): void {
  if (typeof window === "undefined") return;
  try {
    const next = { ...readSpendFilters(), ...patch };
    window.localStorage.setItem(FILTER_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
}

export function rememberPage(pathname: string): void {
  if (typeof window === "undefined") return;
  if (!pathname.startsWith("/dashboard/")) return;
  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/upgrade")) return;
  if (pathname.includes("..")) return;
  try {
    window.localStorage.setItem(PAGE_KEY, pathname);
  } catch {
    /* storage unavailable */
  }
}

export function readLastPage(): string {
  if (typeof window === "undefined") return "/dashboard/cashflow";
  try {
    const p = window.localStorage.getItem(PAGE_KEY) ?? "";
    if (p.startsWith("/dashboard/") && !p.startsWith("/dashboard/upgrade") && !p.includes("..")) return p;
  } catch {
    /* storage unavailable */
  }
  return "/dashboard/cashflow";
}
