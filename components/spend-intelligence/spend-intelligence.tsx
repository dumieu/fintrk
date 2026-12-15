"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence } from "framer-motion";
import {
  AreaChart,
  BarChart3,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import type { MonthlyStacksResponse } from "@/app/api/analytics/monthly-stacks/route";
import type { MonthPaceResponse } from "@/lib/analytics/month-pace-server";
import { CategoryTransactionsModal } from "@/components/category-transactions-modal";
import { MonthYearRangeSlider } from "@/components/month-year-range-slider";
import { TransactionSizeSlider, TXN_SIZE_OPEN } from "@/components/transaction-size-slider";
import { TaxonomyFilter } from "@/components/spend-intelligence/taxonomy-filter";
import {
  EMPTY_TAXONOMY,
  taxonomyActive,
  taxonomyParam,
  type TaxonomyPick,
} from "@/lib/analytics/taxonomy-filter";
import type { AnalyticsChartFilters } from "@/lib/analytics/workspace-filters";
import { readSpendFilters, writeSpendFilters } from "@/lib/device-memory";
import {
  buildMosaicModel,
  mosaicLookback,
  mosaicModelFromLayers,
  type LeafHistoryRow,
  type MosaicModel,
} from "@/lib/analytics/period-mosaic";
import {
  biggestSubcategoryShare,
  buildNarrative,
  buildSeries,
  buildSignals,
  categoryYearStats,
  compareWindows,
  currencySymbolOf,
  defaultFocus,
  detectSpikes,
  periodKeyRange,
  project,
  seasonality,
  trailingMonthlyAverage,
  windowLabel,
  type Granularity,
  type MonthSegments,
  type SignalAction,
  type SpendSeries,
  type WindowRange,
} from "@/lib/analytics/spend-signals";
import { useChartSurface } from "@/lib/chart-ui";
import { useEscapeLayer } from "@/lib/use-escape-layer";
import { FINTRK_TRANSACTIONS_CHANGED } from "@/lib/notify-transactions-changed";
import { cn } from "@/lib/utils";
import { ResetFiltersButton } from "@/components/reset-filters-button";
import { CategoryLens, type LensItem } from "./category-lens";
import { CategorySpotlight } from "./category-spotlight";
import { IconButton, OverlayToggle, Segmented } from "./controls";
import { Hero } from "./hero";
import { MonthPaceView } from "./month-pace";
import { MorphChart, type ChartGhost, type ChartLayout, type ChartShape } from "./morph-chart";
import { PeriodMosaic, type MosaicOrigin } from "./period-mosaic";
import { RangeBrush } from "./range-brush";
import { SignalsRail, type PlanInput } from "./signals-rail";

type StackBy = "category" | "discretionary";

const DAILY_DAYS = 60;
const DISCRETIONARY_ORDER = ["Non-discretionary", "Semi-discretionary", "Discretionary"] as const;
const PREFS_KEY = "fintrk-spend-intelligence";
const TARGET_KEY = "fintrk-spend-intelligence-target";
const INCOME_KEY = "fintrk-household-income";
const RAIL_MIN_WIDTH = 1120;

const UNIT: Record<Granularity, string> = { day: "day", month: "month", quarter: "quarter", year: "year" };
const PER_YEAR: Record<Granularity, number> = { day: 365, month: 12, quarter: 4, year: 1 };
const MIN_SPAN: Record<Granularity, number> = { day: 7, month: 3, quarter: 2, year: 1 };
const PRESETS: Record<Granularity, { label: string; len: number | null }[]> = {
  day: [
    { label: "2W", len: 14 },
    { label: "1M", len: 30 },
    { label: "All", len: null },
  ],
  month: [
    { label: "6M", len: 6 },
    { label: "1Y", len: 12 },
    { label: "2Y", len: 24 },
    { label: "3Y", len: 36 },
    { label: "All", len: null },
  ],
  quarter: [
    { label: "1Y", len: 4 },
    { label: "2Y", len: 8 },
    { label: "All", len: null },
  ],
  year: [{ label: "All", len: null }],
};

interface Prefs {
  layout: ChartLayout;
  shape: ChartShape;
  stackBy: StackBy;
  showIncome: boolean;
  showTrend: boolean;
}
const DEFAULT_PREFS: Prefs = {
  layout: "stack",
  shape: "bars",
  stackBy: "category",
  showIncome: true,
  showTrend: true,
};

function readPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const p = JSON.parse(raw) as Partial<Prefs>;
    return {
      layout: p.layout === "share" || p.layout === "ridge" ? p.layout : "stack",
      shape: p.shape === "flow" ? "flow" : "bars",
      stackBy: p.stackBy === "discretionary" ? "discretionary" : "category",
      showIncome: p.showIncome !== false,
      showTrend: p.showTrend !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function rangesEqual(a: WindowRange | null, b: WindowRange | null): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.from === b.from && a.to === b.to;
}

function indicesForMonthSpan(keys: string[], from: string, to: string): WindowRange | null {
  let first = -1;
  let last = -1;
  for (let i = 0; i < keys.length; i++) {
    const r = periodKeyRange(keys[i]);
    const start = r.dateFrom.slice(0, 7);
    const end = r.dateTo.slice(0, 7);
    if (end < from || start > to) continue;
    if (first < 0) first = i;
    last = i;
  }
  if (first < 0 || (first === 0 && last === keys.length - 1)) return null;
  return { from: first, to: last + 1 };
}

function spanFromKeys(keys: string[], range: WindowRange | null): { from: string; to: string } | null {
  if (!range || keys.length === 0) return null;
  if (range.from <= 0 && range.to >= keys.length) return null;
  const from = periodKeyRange(keys[Math.max(0, range.from)]).dateFrom.slice(0, 7);
  const to = periodKeyRange(keys[Math.min(keys.length - 1, range.to - 1)]).dateTo.slice(0, 7);
  if (from > to) return null;
  return { from, to };
}

function indexAtOrBefore(steps: readonly string[], key: string): number {
  let best = 0;
  for (let i = 0; i < steps.length; i++) if (steps[i] <= key) best = i;
  return best;
}

function indexAtOrAfter(steps: readonly string[], key: string): number {
  const i = steps.findIndex((s) => s >= key);
  return i < 0 ? Math.max(0, steps.length - 1) : i;
}

function monthsBetween(fromKey: string, toKey: string): number {
  const fy = parseInt(fromKey.slice(0, 4), 10);
  const fm = parseInt(fromKey.slice(5, 7), 10);
  const ty = parseInt(toKey.slice(0, 4), 10);
  const tm = parseInt(toKey.slice(5, 7), 10);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

export function SpendIntelligence({
  months: monthsCount = 72,
  onFiltersChange,
  onFiltersReset,
  extraFiltersDirty = false,
}: {
  months?: number;
  /** Emits the active filters so the Insights panel stays in step. */
  onFiltersChange?: (filters: AnalyticsChartFilters) => void;
  /** Clears filters that live outside this chart, such as the drawer search. */
  onFiltersReset?: () => void;
  extraFiltersDirty?: boolean;
}) {
  const surface = useChartSurface();
  const [data, setData] = useState<MonthlyStacksResponse | null>(null);
  const [drill, setDrill] = useState<MonthlyStacksResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [granularity, setGranularity] = useState<Granularity>("month");
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [prefsReady, setPrefsReady] = useState(false);
  const [solo, setSolo] = useState<string | null>(null);
  const [hiddenCats, setHiddenCats] = useState<Set<string>>(() => new Set());
  const [hiddenSubs, setHiddenSubs] = useState<Set<string>>(() => new Set());
  const [sizeDraft, setSizeDraft] = useState({ min: 0, max: TXN_SIZE_OPEN });
  const [sizeApplied, setSizeApplied] = useState({ min: 0, max: TXN_SIZE_OPEN });
  const [rangeSel, setRangeSel] = useState<WindowRange | null>(null);
  const [mosaicIndex, setMosaicIndex] = useState<number | null>(null);
  const [mosaicAnchor, setMosaicAnchor] = useState<{ index: number; origin: MosaicOrigin } | null>(null);
  const [mosaicRows, setMosaicRows] = useState<{ index: number; sig: string; rows: LeafHistoryRow[] } | null>(null);
  const [taxonomy, setTaxonomy] = useState<TaxonomyPick>(EMPTY_TAXONOMY);
  const [monthSpan, setMonthSpan] = useState<{ from: string; to: string } | null>(null);
  const [monthApplied, setMonthApplied] = useState<{ from: string; to: string } | null>(null);
  const [filtersReady, setFiltersReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [targetMonthly, setTargetMonthly] = useState<number | null>(null);
  const [householdMonthly, setHouseholdMonthly] = useState<number | null>(null);
  const [incomeMenu, setIncomeMenu] = useState<{ x: number; y: number } | null>(null);
  const [incomeDialog, setIncomeDialog] = useState(false);
  const [incomeDraft, setIncomeDraft] = useState("");
  const [emphasis, setEmphasis] = useState<string | null>(null);
  const [trace, setTrace] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [railPref, setRailPref] = useState<boolean | null>(null);
  const [wide, setWide] = useState(true);
  const [pace, setPace] = useState<MonthPaceResponse | null>(null);
  const [paceOpen, setPaceOpen] = useState(false);
  const [paceLoading, setPaceLoading] = useState(false);
  const [segmentModal, setSegmentModal] = useState<{
    name: string;
    level: "category" | "subcategory" | "discretionary";
    key: string;
  } | null>(null);
  const [incomeModal, setIncomeModal] = useState<{ dateFrom: string; dateTo: string } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const mainReq = useRef(0);
  const drillReq = useRef(0);
  const hasData = useRef(false);
  const restoredFilters = useRef(false);

  const { layout, shape, stackBy, showIncome, showTrend } = prefs;
  const updatePrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    setPrefs(readPrefs());
    try {
      const t = Number(window.localStorage.getItem(TARGET_KEY));
      if (Number.isFinite(t) && t > 0) setTargetMonthly(t);
      const inc = Number(window.localStorage.getItem(INCOME_KEY));
      if (Number.isFinite(inc) && inc > 0) setHouseholdMonthly(inc);
    } catch {
      /* storage unavailable */
    }
    setPrefsReady(true);
    const mem = readSpendFilters();
    restoredFilters.current = true;
    setGranularity(mem.granularity);
    setSizeDraft({ min: mem.minAmount, max: mem.maxAmount });
    setSizeApplied({ min: mem.minAmount, max: mem.maxAmount });
    if (mem.monthFrom && mem.monthTo) {
      const span = { from: mem.monthFrom, to: mem.monthTo };
      setMonthSpan(span);
      setMonthApplied(span);
    }
    setSolo(mem.solo);
    setHiddenCats(new Set(mem.hidden));
    setHiddenSubs(new Set(mem.hiddenSubs));
    setTaxonomy(mem.taxonomy);
    setFiltersReady(true);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setMonthApplied(monthSpan), 220);
    return () => window.clearTimeout(t);
  }, [monthSpan]);

  useEffect(() => {
    if (!filtersReady) return;
    writeSpendFilters({
      granularity,
      minAmount: sizeApplied.min,
      maxAmount: sizeApplied.max,
      monthFrom: monthApplied?.from ?? null,
      monthTo: monthApplied?.to ?? null,
      solo,
      hidden: [...hiddenCats],
      hiddenSubs: [...hiddenSubs],
      taxonomy,
    });
  }, [filtersReady, granularity, sizeApplied.min, sizeApplied.max, monthApplied, solo, hiddenCats, hiddenSubs, taxonomy]);

  const setTarget = useCallback((monthly: number | null) => {
    setTargetMonthly(monthly);
    try {
      if (monthly == null) window.localStorage.removeItem(TARGET_KEY);
      else window.localStorage.setItem(TARGET_KEY, String(Math.round(monthly)));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const setHouseholdIncome = useCallback((monthly: number | null) => {
    setHouseholdMonthly(monthly);
    try {
      if (monthly == null) window.localStorage.removeItem(INCOME_KEY);
      else window.localStorage.setItem(INCOME_KEY, String(Math.round(monthly)));
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEscapeLayer(incomeDialog || incomeMenu != null, () => {
    setIncomeDialog(false);
    setIncomeMenu(null);
  });

  useEffect(() => {
    const t = window.setTimeout(() => setSizeApplied(sizeDraft), 220);
    return () => window.clearTimeout(t);
  }, [sizeDraft]);

  const loaded = data != null;
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWide(el.getBoundingClientRect().width >= RAIL_MIN_WIDTH));
    ro.observe(el);
    return () => ro.disconnect();
  }, [expanded, loaded]);

  useEffect(() => {
    if (!expanded) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [expanded]);

  const closeMosaic = useCallback(() => setMosaicIndex(null), []);

  /** One Escape, one step back: the transaction list, then the period mosaic, then the category, then full screen. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target;
      if (el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]:not([data-si-stage])')) return;
      if (paceOpen) {
        e.preventDefault();
        setPaceOpen(false);
        return;
      }
      if (mosaicIndex != null) {
        e.preventDefault();
        closeMosaic();
        return;
      }
      if (solo) {
        e.preventDefault();
        setSolo(null);
        return;
      }
      if (expanded) {
        e.preventDefault();
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [solo, expanded, mosaicIndex, closeMosaic, paceOpen]);

  /* ── data ──────────────────────────────────────────────────────────── */

  const apiDay = granularity === "day";
  const amountActive = sizeApplied.min > 0 || sizeApplied.max < TXN_SIZE_OPEN;

  const tax = taxonomyParam(taxonomy);
  const stackParams = useCallback(
    (category?: string | null) => {
      const params = new URLSearchParams();
      if (apiDay) {
        params.set("granularity", "day");
        params.set("days", String(DAILY_DAYS));
      } else {
        params.set("months", String(monthsCount));
      }
      if (category) params.set("category", category);
      if (sizeApplied.min > 0) params.set("minAmount", String(sizeApplied.min));
      if (sizeApplied.max < TXN_SIZE_OPEN) params.set("maxAmount", String(sizeApplied.max));
      if (tax) params.set("tax", tax);
      return params;
    },
    [apiDay, monthsCount, sizeApplied.min, sizeApplied.max, tax],
  );

  const loadMain = useCallback(async () => {
    const req = ++mainReq.current;
    setLoading(true);
    try {
      const r = await fetch(`/api/analytics/monthly-stacks?${stackParams()}`, { cache: "no-store" });
      const j = (await r.json()) as MonthlyStacksResponse | { error: string };
      if (req !== mainReq.current) return;
      if ("error" in j) {
        if (!hasData.current) setError(j.error);
        return;
      }
      setData(j);
      setError(null);
    } catch {
      if (req === mainReq.current && !hasData.current) setError("Network error");
    } finally {
      if (req === mainReq.current) setLoading(false);
    }
  }, [stackParams]);

  const drillCategory = stackBy === "category" ? solo : null;
  const loadDrill = useCallback(async () => {
    const req = ++drillReq.current;
    if (!drillCategory) {
      setDrill(null);
      return;
    }
    try {
      const r = await fetch(`/api/analytics/monthly-stacks?${stackParams(drillCategory)}`, { cache: "no-store" });
      const j = (await r.json()) as MonthlyStacksResponse | { error: string };
      if (req !== drillReq.current) return;
      setDrill("error" in j ? null : j);
    } catch {
      if (req === drillReq.current) setDrill(null);
    }
  }, [drillCategory, stackParams]);

  useEffect(() => {
    void loadMain();
    return () => {
      mainReq.current += 1;
    };
  }, [loadMain]);

  useEffect(() => {
    void loadDrill();
    return () => {
      drillReq.current += 1;
    };
  }, [loadDrill]);

  useEffect(() => {
    hasData.current = data != null;
  }, [data]);

  useEffect(() => {
    const onChanged = () => {
      void loadMain();
      void loadDrill();
    };
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
    return () => window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
  }, [loadMain, loadDrill]);

  /* ── series ────────────────────────────────────────────────────────── */

  /** What the loaded payload actually is, which can lag the toggle while loading. */
  const dataIsDay = data?.granularity === "day";
  const effGran: Granularity = dataIsDay ? "day" : granularity === "day" ? "month" : granularity;
  const drillActive =
    drillCategory != null &&
    drill?.parentCategory === drillCategory &&
    (drill.granularity === "day") === dataIsDay &&
    drill.months.length > 0;

  const shared = useMemo(() => {
    if (!data) return null;
    const keys = data.months.map((m) => m.month).sort();
    const incomeByKey = new Map<string, number>();
    for (const r of data.incomeByPeriod ?? []) incomeByKey.set(r.month, r.total);
    return {
      spanFrom: dataIsDay ? undefined : keys[0],
      spanTo: dataIsDay ? undefined : keys[keys.length - 1],
      incomeByKey,
      latestPostedDate: data.latestPostedDate ?? null,
      lastMonthKey: dataIsDay ? null : (keys[keys.length - 1] ?? null),
    };
  }, [data, dataIsDay]);

  const typeSeries = useMemo<SpendSeries | null>(() => {
    if (!data || !shared) return null;
    return buildSeries({
      periods: data.discretionaryMonths ?? [],
      granularity: effGran,
      layerOrder: DISCRETIONARY_ORDER,
      legend: data.discretionaryCategories,
      ...shared,
    });
  }, [data, shared, effGran]);

  const series = useMemo<SpendSeries | null>(() => {
    if (!data || !shared) return null;
    if (stackBy === "discretionary") return typeSeries;
    if (drillActive && drill) {
      return buildSeries({
        periods: drill.months,
        granularity: effGran,
        legend: drill.categories,
        ...shared,
      });
    }
    return buildSeries({
      periods: data.months,
      granularity: effGran,
      legend: data.categories,
      ...shared,
    });
  }, [data, shared, stackBy, typeSeries, drillActive, drill, effGran]);

  const n = series?.keys.length ?? 0;
  const mult = effGran === "quarter" ? 3 : effGran === "year" ? 12 : 1;
  const incomePerPeriod =
    householdMonthly != null && householdMonthly > 0 && effGran !== "day" ? householdMonthly * mult : null;
  const viewSeries = useMemo(() => {
    if (!series || incomePerPeriod == null) return series;
    return { ...series, income: series.keys.map(() => incomePerPeriod) };
  }, [series, incomePerPeriod]);

  const monthSteps = useMemo(() => {
    if (!data || data.granularity === "day") return [] as string[];
    const set = new Set<string>();
    for (const row of data.months) {
      if (/^\d{4}-\d{2}$/.test(row.month)) set.add(row.month);
    }
    return [...set].sort();
  }, [data]);

  const prevGran = useRef(effGran);
  useEffect(() => {
    if (prevGran.current !== "day" && effGran === "day") setRangeSel(null);
    prevGran.current = effGran;
  }, [effGran]);

  useEffect(() => {
    if (dragging || !series || effGran === "day") return;
    const next = monthSpan ? indicesForMonthSpan(series.keys, monthSpan.from, monthSpan.to) : null;
    setRangeSel((prev) => (rangesEqual(prev, next) ? prev : next));
  }, [monthSpan, series, dragging, effGran]);

  useEffect(() => {
    if (!filtersReady) return;
    if (restoredFilters.current) {
      restoredFilters.current = false;
      return;
    }
    setHiddenSubs(new Set());
  }, [solo, filtersReady]);

  const range = useMemo<WindowRange>(() => {
    if (!rangeSel || rangeSel.from >= n || rangeSel.to > n || rangeSel.to <= rangeSel.from) return { from: 0, to: n };
    return rangeSel;
  }, [rangeSel, n]);
  const rangeIsAll = range.from === 0 && range.to === n;

  /**
   * Category under the pointer, or the one locked in by a click.
   * A selected category wins, so hovering its subcategories does not swap the figures.
   */
  const spotlightName =
    stackBy === "category" ? (solo ?? emphasis ?? (drillActive ? null : trace)) : null;
  const spotlightCategory = data?.categories.find((c) => c.name === spotlightName) ?? null;
  const subCache = useRef(new Map<string, MonthSegments[]>());
  const [subCacheTick, setSubCacheTick] = useState(0);
  const spotlightKey = spotlightCategory
    ? `${spotlightCategory.name}|${sizeApplied.min}|${sizeApplied.max}`
    : null;

  useEffect(() => {
    if (!spotlightKey || !spotlightCategory) return;
    if (drill?.parentCategory === spotlightCategory.name && drill.months.length > 0) return;
    if (subCache.current.has(spotlightKey)) return;
    const ac = new AbortController();
    const params = new URLSearchParams();
    params.set("months", "12");
    params.set("category", spotlightCategory.name);
    if (sizeApplied.min > 0) params.set("minAmount", String(sizeApplied.min));
    if (sizeApplied.max < TXN_SIZE_OPEN) params.set("maxAmount", String(sizeApplied.max));
    const key = spotlightKey;
    fetch(`/api/analytics/monthly-stacks?${params}`, { cache: "no-store", signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: MonthlyStacksResponse | null) => {
        if (!j?.months) return;
        subCache.current.set(key, j.months);
        setSubCacheTick((n) => n + 1);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [spotlightKey, spotlightCategory, drill, sizeApplied.min, sizeApplied.max]);

  const spotlight = useMemo(() => {
    if (!spotlightCategory || !data) return null;
    const fromChart = data.granularity === "day" ? null : categoryYearStats(data.months, spotlightCategory.name);
    const drilled = drill?.parentCategory === spotlightCategory.name ? drill.months : null;
    const cached = spotlightKey ? subCache.current.get(spotlightKey) : undefined;
    const subRows = drilled ?? cached ?? null;
    const fromSubs = subRows ? categoryYearStats(
      subRows.map((month) => ({
        month: month.month,
        segments: [{ name: spotlightCategory.name, amount: month.segments.reduce((sum, s) => sum + (s.amount > 0 ? s.amount : 0), 0) }],
      })),
      spotlightCategory.name,
    ) : null;
    const stats = fromChart ?? fromSubs;
    if (!stats || !(stats.total > 0)) return null;
    const biggest = subRows ? biggestSubcategoryShare(subRows, spotlightCategory.name) : null;
    return {
      ...stats,
      ofAll: fromChart?.ofAll ?? null,
      color: spotlightCategory.color,
      name: spotlightCategory.name,
      biggest,
    };
    // subCacheTick republishes a hover fetch into this memo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spotlightCategory, data, drill, spotlightKey, subCacheTick]);

  const hidden = useMemo<ReadonlySet<string>>(() => {
    if (!series) return EMPTY_SET;
    if (stackBy === "category" && solo && !drillActive) {
      const out = new Set(hiddenCats);
      for (const l of series.layers) if (l.name !== solo) out.add(l.name);
      return out;
    }
    if (drillActive) return hiddenSubs;
    return hiddenCats;
  }, [series, stackBy, solo, drillActive, hiddenCats, hiddenSubs]);

  const mosaicKeys = series?.keys;
  const mosaicSig = `${effGran}|${sizeApplied.min}|${sizeApplied.max}|${tax ?? ""}`;
  const mosaicLeafMode = stackBy === "category";

  useEffect(() => {
    if (mosaicIndex != null) return;
    setMosaicAnchor(null);
    setMosaicRows(null);
  }, [mosaicIndex]);

  useEffect(() => {
    if (mosaicIndex == null || !mosaicKeys || !mosaicLeafMode) return;
    const key = mosaicKeys[mosaicIndex];
    if (!key) return;
    const start = mosaicKeys[Math.max(0, mosaicIndex - mosaicLookback(effGran))];
    const { dateFrom, dateTo } = periodKeyRange(key);
    const params = new URLSearchParams();
    params.set("leaves", "1");
    params.set("dateFrom", dateFrom);
    params.set("dateTo", dateTo);
    params.set("historyFrom", periodKeyRange(start).dateFrom);
    params.set("bucket", effGran === "day" ? "day" : "month");
    if (sizeApplied.min > 0) params.set("minAmount", String(sizeApplied.min));
    if (sizeApplied.max < TXN_SIZE_OPEN) params.set("maxAmount", String(sizeApplied.max));
    if (tax) params.set("tax", tax);
    const sig = mosaicSig;
    const index = mosaicIndex;
    let cancel = false;
    fetch(`/api/analytics/monthly-stacks?${params}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { leaves?: LeafHistoryRow[] }) => {
        if (!cancel) setMosaicRows({ index, sig, rows: Array.isArray(j.leaves) ? j.leaves : [] });
      })
      .catch(() => {
        /* the chart-series fallback stays on screen */
      });
    return () => {
      cancel = true;
    };
  }, [mosaicIndex, mosaicKeys, mosaicLeafMode, effGran, mosaicSig, sizeApplied.min, sizeApplied.max, tax]);

  const mosaicView = useMemo(() => {
    if (mosaicIndex == null || !series || !series.keys[mosaicIndex]) return null;
    const g = series.granularity;
    const rows = mosaicLeafMode && mosaicRows && mosaicRows.sig === mosaicSig ? mosaicRows : null;
    const index = rows && rows.index < series.keys.length ? rows.index : mosaicIndex;
    const start = Math.max(0, index - mosaicLookback(g));
    const keys = series.keys.slice(start, index + 1);
    let progress = 1;
    if (series.partialLast && index === series.keys.length - 1 && g !== "day" && shared?.latestPostedDate) {
      const { dateFrom, dateTo } = periodKeyRange(series.keys[index]);
      const a = Date.parse(dateFrom);
      const b = Date.parse(dateTo);
      const at = Date.parse(shared.latestPostedDate.slice(0, 10));
      if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(at) && b > a) {
        progress = Math.min(1, Math.max(0.02, (at - a + 86_400_000) / (b - a + 86_400_000)));
      }
    }
    let model: MosaicModel;
    if (rows) {
      const kept = rows.rows.filter((r) =>
        solo ? r.category === solo && !hiddenSubs.has(r.subcategory) : !hiddenCats.has(r.category),
      );
      model = buildMosaicModel({ rows: kept, keys, granularity: g, progress });
    } else {
      const parent = mosaicLeafMode && drillActive ? solo : null;
      model = mosaicModelFromLayers({
        keys,
        granularity: g,
        parent,
        progress,
        layers: series.layers.flatMap((layer, k) =>
          hidden.has(layer.name)
            ? []
            : [
                {
                  name: layer.name,
                  color: layer.color,
                  values: (series.values[k] ?? []).slice(start, index + 1),
                  counts: (series.counts[k] ?? []).slice(start, index + 1),
                },
              ],
        ),
      });
    }
    return {
      model,
      index,
      loading: mosaicLeafMode && (!rows || rows.index !== mosaicIndex),
    };
  }, [mosaicIndex, series, mosaicLeafMode, mosaicRows, mosaicSig, shared, solo, hiddenSubs, hiddenCats, drillActive, hidden]);

  const mosaicOrigin = useMemo<MosaicOrigin | null>(() => {
    if (!mosaicAnchor || !mosaicView) return null;
    const { origin, index } = mosaicAnchor;
    const shift = (mosaicView.index - index) * (origin.r - origin.l);
    if (origin.l + shift < 0 || origin.r + shift > 1) return null;
    return { ...origin, l: origin.l + shift, r: origin.r + shift };
  }, [mosaicAnchor, mosaicView]);

  /** Income, target and projection describe total spend, so they need all of it on screen. */
  const comparable = stackBy === "category" && !solo && hiddenCats.size === 0 && !amountActive && !taxonomyActive(taxonomy);

  const symbol = useMemo(() => currencySymbolOf(data?.primaryCurrency ?? "USD"), [data?.primaryCurrency]);
  const currency = data?.primaryCurrency ?? "USD";

  const model = useMemo(() => {
    if (!series || !viewSeries || n === 0) return null;
    const focus = rangeIsAll ? defaultFocus(series) : range;
    const cmp = compareWindows(viewSeries, focus, hidden);
    const label = windowLabel(series, focus, rangeIsAll);
    const spikes = detectSpikes(series, hidden);
    const season = comparable ? seasonality(series) : null;
    const projection = comparable ? project(series) : null;
    const unit = UNIT[series.granularity];
    const len = focus.to - focus.from;
    const priorLabel = cmp.prior
      ? `the ${len === 1 ? unit : `${len} ${unit}s`} before`
      : null;
    return {
      focus,
      cmp,
      label,
      spikes,
      projection,
      priorLabel,
      narrative: buildNarrative({
        cmp,
        label,
        symbol,
        unit: len === 1 ? unit : `${len} ${unit}s`,
        per: unit,
      }),
      signals: buildSignals({ series: viewSeries, cmp, spikes, season, symbol, incomeComparable: comparable }),
    };
  }, [series, viewSeries, n, rangeIsAll, range, hidden, comparable, symbol]);

  /* ── filters for the Insights panel ────────────────────────────────── */

  const committedRange = useRef(range);
  if (!dragging) committedRange.current = range;
  const filterMonths = useMemo(() => {
    const r = committedRange.current;
    if (!series || !shared?.lastMonthKey || series.granularity === "day") return monthsCount;
    if (r.from === 0 || r.to !== n) return monthsCount;
    const fromKey = periodKeyRange(series.keys[r.from]).dateFrom.slice(0, 7);
    return Math.max(1, Math.min(monthsCount, monthsBetween(fromKey, shared.lastMonthKey)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, shared, monthsCount, n, range, dragging]);

  useEffect(() => {
    if (!onFiltersChange) return;
    onFiltersChange({
      timeGranularity: granularity === "day" ? "day" : granularity === "year" ? "year" : "month",
      months: monthApplied && granularity !== "day"
        ? Math.max(1, Math.min(monthsCount, monthsBetween(monthApplied.from, monthApplied.to)))
        : filterMonths,
      days: DAILY_DAYS,
      minAmount: sizeApplied.min,
      maxAmount: sizeApplied.max,
      soloCategory: stackBy === "category" ? solo : null,
      hiddenCategories: [...hiddenCats],
      stackBy,
      monthFrom: granularity === "day" ? null : monthApplied?.from ?? null,
      monthTo: granularity === "day" ? null : monthApplied?.to ?? null,
      taxonomy: tax,
    });
  }, [onFiltersChange, granularity, filterMonths, monthApplied, monthsCount, sizeApplied.min, sizeApplied.max, solo, hiddenCats, stackBy, tax]);

  /* ── actions ───────────────────────────────────────────────────────── */

  const segmentLevel: "category" | "subcategory" | "discretionary" =
    stackBy === "discretionary" ? "discretionary" : drillActive ? "subcategory" : "category";

  const openSegment = useCallback(
    (name: string, key: string) => setSegmentModal({ name, level: segmentLevel, key }),
    [segmentLevel],
  );

  const canSolo = stackBy === "category" && !drillActive && !solo;

  const openIncome = useCallback(() => {
    if (!series || !model) return;
    const { focus } = model;
    setIncomeModal({
      dateFrom: periodKeyRange(series.keys[focus.from]).dateFrom,
      dateTo: periodKeyRange(series.keys[focus.to - 1]).dateTo,
    });
  }, [series, model]);

  const openIncomeDialog = useCallback(() => {
    setIncomeMenu(null);
    if (householdMonthly != null) {
      setIncomeDraft(String(Math.round(householdMonthly)));
    } else if (series && effGran !== "day") {
      const focus = rangeIsAll ? defaultFocus(series) : range;
      const avg = compareWindows(series, focus, hidden).incomeAvg;
      setIncomeDraft(avg != null ? String(Math.round(avg / mult)) : "");
    } else {
      setIncomeDraft("");
    }
    setIncomeDialog(true);
  }, [householdMonthly, series, effGran, rangeIsAll, range, hidden, mult]);

  const saveHouseholdIncome = useCallback(() => {
    const amount = parseHouseholdIncome(incomeDraft);
    if (amount == null) return;
    setHouseholdIncome(amount);
    setIncomeDialog(false);
  }, [incomeDraft, setHouseholdIncome]);

  const onSignalAction = useCallback(
    (a: SignalAction) => {
      if (a.type === "solo") {
        if (canSolo) setSolo(a.category);
      } else if (a.type === "open") {
        openSegment(a.category, a.periodKey);
      } else if (a.type === "income") {
        openIncome();
      } else if (a.type === "focus") {
        const span = Math.max(MIN_SPAN[effGran], 6);
        const next = { from: Math.max(0, a.index + 1 - span), to: a.index + 1 };
        setRangeSel(next);
        if (series && effGran !== "day") setMonthSpan(spanFromKeys(series.keys, next));
      }
    },
    [canSolo, openSegment, openIncome, effGran, series],
  );

  const toggleHidden = useCallback(
    (name: string) => {
      const apply = (prev: Set<string>) => {
        const next = new Set(prev);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return next;
      };
      if (drillActive) setHiddenSubs(apply);
      else setHiddenCats(apply);
      setEmphasis(null);
    },
    [drillActive],
  );

  const resetAll = useCallback(() => {
    setGranularity("month");
    updatePrefs(DEFAULT_PREFS);
    setSolo(null);
    setHiddenCats(new Set());
    setHiddenSubs(new Set());
    setSizeDraft({ min: 0, max: TXN_SIZE_OPEN });
    setSizeApplied({ min: 0, max: TXN_SIZE_OPEN });
    setRangeSel(null);
    setMonthSpan(null);
    setMonthApplied(null);
    setTaxonomy(EMPTY_TAXONOMY);
    onFiltersReset?.();
  }, [updatePrefs, onFiltersReset]);

  const dirty =
    extraFiltersDirty ||
    granularity !== "month" ||
    layout !== "stack" ||
    shape !== "bars" ||
    stackBy !== "category" ||
    solo != null ||
    hiddenCats.size > 0 ||
    hiddenSubs.size > 0 ||
    sizeDraft.min > 0 ||
    sizeDraft.max < TXN_SIZE_OPEN ||
    monthSpan != null ||
    taxonomyActive(taxonomy) ||
    !rangeIsAll;

  /* ── derived view data ─────────────────────────────────────────────── */

  const targetPerPeriod = comparable && effGran !== "day" && targetMonthly != null ? targetMonthly * mult : null;

  /* ── the month in progress ─────────────────────────────────────────── */

  /** The month the projected bar stands for. Its own engine reads it day by day. */
  const paceMonth = effGran === "month" && model?.projection && /^\d{4}-\d{2}$/.test(model.projection.key) ? model.projection.key : null;
  const paceReq = useRef(0);
  const loadPace = useCallback(async () => {
    const req = ++paceReq.current;
    if (!paceMonth) {
      setPace(null);
      return;
    }
    setPaceLoading(true);
    try {
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const r = await fetch(`/api/analytics/month-pace?month=${paceMonth}&today=${today}`, { cache: "no-store" });
      const j = (await r.json()) as { data?: MonthPaceResponse | null };
      if (req === paceReq.current) setPace(j.data ?? null);
    } catch {
      /* The chart keeps its own projection. */
    } finally {
      if (req === paceReq.current) setPaceLoading(false);
    }
  }, [paceMonth]);

  useEffect(() => {
    void loadPace();
    return () => {
      paceReq.current += 1;
    };
  }, [loadPace]);

  useEffect(() => {
    const onChanged = () => void loadPace();
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
    return () => window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
  }, [loadPace]);

  const paceReady = pace != null && pace.month === paceMonth;
  useEffect(() => {
    if (!paceMonth) setPaceOpen(false);
  }, [paceMonth]);

  /** One projection everywhere: the bar, the headline and the month view agree. */
  const projection = useMemo(() => {
    const p = model?.projection ?? null;
    if (!p || !pace || pace.month !== p.key) return p;
    const shift = pace.projection.value - p.value;
    return {
      ...p,
      value: pace.projection.value,
      low: pace.projection.low,
      high: pace.projection.high,
      yearProjected: p.yearProjected != null ? p.yearProjected + shift : null,
    };
  }, [model?.projection, pace]);

  const projectedDay = useMemo(() => {
    const key = projection?.key;
    if (!key || effGran !== "month") return null;
    const now = new Date();
    const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    if (key === current) return now.getDate();
    const posted = shared?.latestPostedDate?.slice(0, 10);
    const postedDay = posted?.startsWith(`${key}-`) ? Number(posted.slice(8, 10)) : NaN;
    if (postedDay >= 1 && postedDay <= 31) return postedDay;
    return pace?.month === key && pace.asOfDay > 0 ? pace.asOfDay : null;
  }, [projection?.key, effGran, shared?.latestPostedDate, pace]);

  const ghost = useMemo<ChartGhost | null>(() => {
    const p = projection;
    if (!p || !series) return null;
    return { index: p.completesPartial ? n - 1 : n, value: p.value, low: p.low, high: p.high };
  }, [projection, series, n]);

  const lensItems = useMemo<LensItem[]>(() => {
    if (!series || !model) return [];
    const { focus, cmp } = model;
    const prior = cmp.prior;
    const sum = (vals: number[], a: number, b: number) => {
      let t = 0;
      for (let i = a; i < b; i++) t += vals[i];
      return t;
    };
    const baseHidden = drillActive ? hiddenSubs : hiddenCats;
    let visibleTotal = 0;
    const rows = series.layers.map((l, k) => {
      const total = sum(series.values[k], focus.from, focus.to);
      const before = prior ? sum(series.values[k], prior.from, prior.to) : 0;
      const isHidden = baseHidden.has(l.name);
      if (!isHidden) visibleTotal += total;
      return {
        name: l.name,
        color: l.color,
        total,
        pct: prior && before > 0 ? (total - before) / before : null,
        spark: series.values[k].slice(range.from, range.to),
        avg12: trailingMonthlyAverage(
          series.values[k],
          series.partialLast ? series.values[k].length - 2 : series.values[k].length - 1,
          series.granularity,
        ),
        hidden: isHidden,
      };
    });
    return rows
      .map((r) => ({ ...r, share: visibleTotal > 0 && !r.hidden ? r.total / visibleTotal : 0 }))
      .sort((a, b) => b.total - a.total);
  }, [series, model, drillActive, hiddenSubs, hiddenCats, range.from, range.to]);

  const plan = useMemo<PlanInput | null>(() => {
    if (!model || !series || !comparable || effGran === "day") return null;
    const { focus, cmp } = model;
    let leverAvg = cmp.avg;
    let leverLabel = "total spend";
    const k = typeSeries?.layers.findIndex((l) => l.name === "Discretionary") ?? -1;
    if (typeSeries && k >= 0 && typeSeries.keys.length === n) {
      let t = 0;
      for (let i = focus.from; i < focus.to; i++) t += typeSeries.values[k][i];
      const avg = t / Math.max(1, focus.to - focus.from);
      if (avg > 0) {
        leverAvg = avg;
        leverLabel = "discretionary spend";
      }
    }
    return {
      leverLabel,
      leverAvg,
      avg: cmp.avg,
      incomeAvg: cmp.incomeAvg,
      unit: UNIT[effGran],
      perYear: PER_YEAR[effGran],
      target: targetPerPeriod,
      onSetTarget: (perPeriod) => setTarget(perPeriod == null ? null : perPeriod / mult),
    };
  }, [model, series, comparable, effGran, typeSeries, n, targetPerPeriod, setTarget, mult]);

  const railOpen = railPref ?? wide;
  const chartKey = series
    ? `${effGran}|${stackBy}|${drillActive ? drillCategory : ""}|${series.layers.map((l) => l.name).join("\u0001")}`
    : "none";

  /* ── render ────────────────────────────────────────────────────────── */

  const toolbar = (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <ResetFiltersButton onClick={resetAll} disabled={!dirty} />
        <Segmented
          ariaLabel="Chart layout"
          value={layout}
          onChange={(v) => updatePrefs({ layout: v })}
          options={[
            { id: "stack", label: "Stack", title: "Totals, stacked by layer" },
            { id: "share", label: "Share", title: "Each period as 100%, to see the mix shift" },
            { id: "ridge", label: "Ridges", title: "One row per layer, each on its own scale" },
          ]}
        />
        <Segmented
          ariaLabel="Chart shape"
          value={shape}
          onChange={(v) => updatePrefs({ shape: v })}
          options={[
            { id: "bars", label: <BarChart3 className="h-3.5 w-3.5" />, title: "Bars" },
            { id: "flow", label: <AreaChart className="h-3.5 w-3.5" />, title: "Flow" },
          ]}
        />
        <span className="mx-0.5 hidden h-4 w-px bg-chart-border sm:block" />
        <Segmented
          ariaLabel="Time period"
          value={granularity}
          onChange={setGranularity}
          options={[
            { id: "day", label: "D", title: "Daily, last 60 days" },
            { id: "month", label: "M", title: "Monthly" },
            { id: "quarter", label: "Q", title: "Quarterly" },
            { id: "year", label: "Y", title: "Yearly" },
          ]}
        />
        <Segmented
          ariaLabel="Stack by"
          value={stackBy}
          onChange={(v) => {
            updatePrefs({ stackBy: v });
            if (v === "discretionary") setSolo(null);
          }}
          options={[
            { id: "category", label: "Category", title: "Stack by category" },
            { id: "discretionary", label: "Type", title: "Stack by need: non-discretionary, semi, discretionary" },
          ]}
        />
        <TaxonomyFilter value={taxonomy} onChange={setTaxonomy} />
        <TransactionSizeSlider
          min={sizeDraft.min}
          max={sizeDraft.max}
          currencyCode={data?.primaryCurrency}
          onChange={setSizeDraft}
        />
        {monthSteps.length >= 2 && granularity !== "day" ? (
          <MonthYearRangeSlider
            months={monthSteps}
            fromIndex={monthSpan ? indexAtOrAfter(monthSteps, monthSpan.from) : 0}
            toIndex={monthSpan ? indexAtOrBefore(monthSteps, monthSpan.to) : monthSteps.length - 1}
            onChange={({ fromIndex, toIndex }) => {
              if (fromIndex <= 0 && toIndex >= monthSteps.length - 1) setMonthSpan(null);
              else setMonthSpan({ from: monthSteps[fromIndex], to: monthSteps[toIndex] });
            }}
          />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <OverlayToggle
          on={showTrend && effGran !== "year"}
          disabled={effGran === "year" || layout !== "stack"}
          onChange={(v) => updatePrefs({ showTrend: v })}
          label={effGran === "day" ? "7-day spend" : "12-month spend"}
          title={effGran === "day" ? "7-day rolling average of spend" : "12-month rolling average of spend"}
          swatch={<span className="h-[2px] w-3.5 rounded-full bg-[var(--si-spend-line)]" />}
        />
        <OverlayToggle
          on={showIncome && comparable && effGran !== "day"}
          disabled={!comparable || effGran === "day" || layout !== "stack"}
          onChange={(v) => updatePrefs({ showIncome: v })}
          label="Income"
          title={comparable ? "Rolling average of income" : "Shown with every category in view"}
          swatch={<span className="h-[2px] w-3.5 rounded-full bg-[#34E6B0]" />}
        />
        <OverlayToggle
          on={targetPerPeriod != null}
          disabled={!comparable || effGran === "day" || layout !== "stack"}
          onChange={(v) => {
            if (!v) setTarget(null);
            else if (model) setTarget(Math.max(100, Math.round((model.cmp.avg / mult) * 0.95 / 100) * 100));
          }}
          label="Target"
          title="A spend line to stay under. Drag it on the chart."
          swatch={<span className="h-[2px] w-3.5 rounded-full border-t-2 border-dashed border-[#F2C94C]" />}
        />
        <span className="mx-0.5 h-4 w-px bg-chart-border" />
        <IconButton
          onClick={() => setRailPref(!railOpen)}
          label={railOpen ? "Hide signals" : "Show signals"}
          active={railOpen}
        >
          {railOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
        </IconButton>
        <IconButton onClick={() => setExpanded((v) => !v)} label={expanded ? "Exit full screen" : "Full screen"}>
          {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </IconButton>
      </div>
    </div>
  );

  let body: React.ReactNode;
  if (!series || !model) {
    body = (
      <>
        {loading && !error ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4" aria-busy="true" aria-label="Loading spend">
            <div className="si-skeleton h-[104px] w-full max-w-xl rounded-xl" />
            <div className="si-skeleton min-h-0 flex-1 rounded-xl" />
            <div className="si-skeleton h-[62px] rounded-xl" />
          </div>
        ) : (
          <>
            {toolbar}
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
              <p className={error ? "text-[#FF6B6B]" : undefined}>
                {error ?? "No spending in this view."}
              </p>
              {error ? (
                <button
                  type="button"
                  onClick={() => void loadMain()}
                  className="rounded-lg border border-chart-border bg-chart-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-chart-hover"
                >
                  Try again
                </button>
              ) : dirty ? (
                <button
                  type="button"
                  onClick={resetAll}
                  className="rounded-lg border border-chart-border bg-chart-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-chart-hover"
                >
                  Reset view
                </button>
              ) : null}
            </div>
          </>
        )}
      </>
    );
  } else {
    const { cmp, focus } = model;
    body = (
      <>
        <Hero
          label={model.label}
          subject={stackBy === "category" ? solo : null}
          total={cmp.total}
          pct={cmp.pct}
          delta={cmp.delta}
          avg={cmp.avg}
          unit={UNIT[effGran]}
          spark={visibleSpark(series, hidden, focus)}
          incomeAvg={comparable && effGran !== "day" ? cmp.incomeAvg : null}
          householdIncome={incomePerPeriod}
          onEditIncome={openIncomeDialog}
          projection={projection}
          onProjectionClick={paceReady ? () => setPaceOpen(true) : undefined}
          narrative={model.narrative}
          currency={currency}
          symbol={symbol}
          loading={loading}
        />
        {toolbar}
        <div className="flex min-h-0 flex-1 gap-4">
          <div className="chart-stage flex min-w-0 flex-1 flex-col gap-1">
            <div className="chart-stage-frame relative min-h-0 flex-1">
              {loading ? <div className="si-loading-bar absolute inset-x-0 top-0 z-10 h-px" /> : null}
              <div
                className={cn(
                  "absolute inset-0 transition-[opacity,transform,filter] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  mosaicIndex != null ? "pointer-events-none scale-[0.97] opacity-0 blur-[3px]" : "scale-100 opacity-100 blur-0",
                )}
              >
                <MorphChart
                  key={chartKey}
                  className="h-full"
                  series={viewSeries ?? series}
                  range={range}
                  focus={focus}
                  focusLabel={model.label}
                  layout={layout}
                  shape={shape}
                  hidden={hidden}
                  emphasis={emphasis}
                  currency={currency}
                  symbol={symbol}
                  surface={surface}
                  showIncome={showIncome && comparable}
                  incomeComparable={comparable}
                  incomeFlat={incomePerPeriod != null}
                  onIncomeContextMenu={
                    showIncome && comparable && effGran !== "day"
                      ? (point) => setIncomeMenu(point)
                      : undefined
                  }
                  showTrend={showTrend}
                  target={targetPerPeriod}
                  onTargetChange={(v) => setTarget(v / mult)}
                  spikes={model.spikes}
                  ghost={ghost}
                  projectedDay={projectedDay}
                  immediate={dragging}
                  enter={!drillActive && prefsReady}
                  onSegmentClick={openSegment}
                  onPeriodClick={(index, origin) => {
                    setMosaicAnchor({ index, origin });
                    setMosaicIndex(index);
                  }}
                  onGhostClick={paceReady ? () => setPaceOpen(true) : undefined}
                  onLayerHover={setTrace}
                />
                {spotlight ? (
                  <CategorySpotlight
                    name={spotlight.name}
                    color={spotlight.color}
                    surface={surface}
                    symbol={symbol}
                    total={spotlight.total}
                    ofAll={spotlight.ofAll}
                    avg={spotlight.avg}
                    max={spotlight.max}
                    months={spotlight.months}
                    subcategory={spotlight.biggest?.name ?? null}
                    share={spotlight.biggest?.share ?? null}
                  />
                ) : null}
              </div>
              <AnimatePresence>
                {mosaicView ? (
                  <PeriodMosaic
                    key="mosaic"
                    model={mosaicView.model}
                    symbol={symbol}
                    origin={mosaicOrigin}
                    loading={mosaicView.loading}
                    canPrev={(mosaicIndex ?? 0) > 0}
                    canNext={(mosaicIndex ?? 0) < series.keys.length - 1}
                    onPrev={() => setMosaicIndex((i) => (i == null ? i : Math.max(0, i - 1)))}
                    onNext={() => setMosaicIndex((i) => (i == null ? i : Math.min(series.keys.length - 1, i + 1)))}
                    onClose={closeMosaic}
                    onOpen={({ category, subcategory }) => {
                      const key = series.keys[mosaicView.index] ?? "";
                      if (stackBy === "discretionary") {
                        setSegmentModal({ name: subcategory ?? category, level: "discretionary", key });
                        return;
                      }
                      setSegmentModal(
                        subcategory
                          ? { name: subcategory, level: "subcategory", key }
                          : { name: category, level: "category", key },
                      );
                    }}
                  />
                ) : null}
              </AnimatePresence>
            </div>
            {n > MIN_SPAN[effGran] ? (
              <div className="flex shrink-0 items-center gap-2">
                <RangeBrush
                  className="min-w-0 flex-1"
                  totals={series.totals}
                  range={range}
                  minSpan={MIN_SPAN[effGran]}
                  padLeft={48}
                  onChange={(next, isDragging) => {
                    setDragging(isDragging);
                    setRangeSel(next);
                    if (!isDragging && series && effGran !== "day") setMonthSpan(spanFromKeys(series.keys, next));
                  }}
                />
                <div className="flex shrink-0 items-center gap-px rounded-lg border border-chart-border bg-chart-surface p-[3px]">
                  {PRESETS[effGran].map((p) => {
                    const active = p.len == null ? rangeIsAll : !rangeIsAll && range.to === n && range.to - range.from === p.len;
                    const unavailable = p.len != null && p.len >= n;
                    if (unavailable) return null;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          const next = p.len == null ? null : { from: n - p.len, to: n };
                          setRangeSel(next);
                          if (series && effGran !== "day") setMonthSpan(spanFromKeys(series.keys, next));
                        }}
                        className={cn(
                          "si-mono h-[20px] rounded-[5px] px-1.5 text-[10px] font-semibold tracking-[0.06em] transition-colors",
                          active
                            ? "bg-chart-hover text-foreground shadow-[inset_0_0_0_1px_var(--chart-border)]"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
          {railOpen ? (
            <SignalsRail
              className={cn("shrink-0", wide ? "w-[300px]" : "w-[264px]")}
              cmp={cmp}
              priorLabel={model.priorLabel}
              signals={model.signals}
              symbol={symbol}
              surface={surface}
              canSolo={canSolo}
              plan={plan}
              onAction={onSignalAction}
              onSolo={setSolo}
              onEmphasis={setEmphasis}
            />
          ) : null}
        </div>
        <CategoryLens
          items={lensItems}
          symbol={symbol}
          surface={surface}
          emphasis={emphasis}
          trace={trace}
          drillParent={stackBy === "category" ? solo : null}
          canSolo={canSolo}
          onSolo={setSolo}
          onClearSolo={() => setSolo(null)}
          onToggleHidden={toggleHidden}
          onShowAll={() => {
            setHiddenCats(new Set());
            setHiddenSubs(new Set());
          }}
          onEmphasis={setEmphasis}
        />
      </>
    );
  }

  const stage = (
    <div
      ref={rootRef}
      className={cn(
        "si-root relative flex min-h-0 w-full flex-col gap-3.5",
        expanded ? "fixed inset-0 z-[200] bg-app-canvas px-6 py-5 sm:px-10" : "h-full",
      )}
      {...(expanded ? { role: "dialog", "aria-modal": true, "aria-label": "Spend Intelligence", "data-si-stage": "" } : {})}
    >
      {body}
      <AnimatePresence>
        {paceOpen && paceReady && pace ? (
          <MonthPaceView
            key="pace"
            pace={pace}
            symbol={symbol}
            target={targetMonthly}
            padded={expanded}
            loading={paceLoading}
            onTargetChange={setTarget}
            onClose={() => setPaceOpen(false)}
            onOpen={({ name, level }) => setSegmentModal({ name, level, key: pace.month })}
          />
        ) : null}
      </AnimatePresence>
    </div>
  );

  return (
    <>
      {expanded && typeof document !== "undefined" ? createPortal(stage, document.body) : stage}
      {segmentModal && series && typeof document !== "undefined"
        ? createPortal(
            <CategoryTransactionsModal
              filter={{
                mode: "category",
                name: segmentModal.name,
                level: segmentModal.level,
                ...periodKeyRange(segmentModal.key),
              }}
              currency={currency}
              minAmount={sizeApplied.min > 0 ? sizeApplied.min : undefined}
              maxAmount={sizeApplied.max < TXN_SIZE_OPEN ? sizeApplied.max : undefined}
              onClose={() => setSegmentModal(null)}
            />,
            document.body,
          )
        : null}
      {incomeModal && typeof document !== "undefined"
        ? createPortal(
            <CategoryTransactionsModal
              filter={{
                mode: "flow",
                flow: "inflow",
                label: "Income",
                dateFrom: incomeModal.dateFrom,
                dateTo: incomeModal.dateTo,
              }}
              currency={currency}
            onClose={() => setIncomeModal(null)}
          />,
          document.body,
        )
      : null}
      {incomeMenu && typeof document !== "undefined"
        ? createPortal(
            <IncomeContextMenu
              x={incomeMenu.x}
              y={incomeMenu.y}
              onSet={openIncomeDialog}
              onClose={() => setIncomeMenu(null)}
            />,
            document.body,
          )
        : null}
      {incomeDialog && typeof document !== "undefined"
        ? createPortal(
            <HouseholdIncomeDialog
              symbol={symbol}
              draft={incomeDraft}
              canClear={householdMonthly != null}
              onDraft={setIncomeDraft}
              onSave={saveHouseholdIncome}
              onClear={() => {
                setHouseholdIncome(null);
                setIncomeDialog(false);
              }}
              onClose={() => setIncomeDialog(false)}
            />,
            document.body,
          )
        : null}
    </>
  );
}

function parseHouseholdIncome(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "").replace(/[^0-9.]/g, "");
  if (!cleaned || cleaned === ".") return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0 || n > 100_000_000) return null;
  return Math.round(n);
}

function IncomeContextMenu({
  x,
  y,
  onSet,
  onClose,
}: {
  x: number;
  y: number;
  onSet: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onPointer = (e: MouseEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(x, window.innerWidth - 208));
  const top = Math.max(8, Math.min(y, window.innerHeight - 44));

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Income line"
      className="fixed z-[280] min-w-[188px] rounded-lg border border-chart-border bg-popover p-1 text-popover-foreground shadow-xl"
      style={{ left, top }}
    >
      <button
        type="button"
        role="menuitem"
        autoFocus
        onClick={onSet}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] font-medium text-foreground hover:bg-chart-hover"
      >
        <span className="h-[2px] w-3.5 shrink-0 rounded-full bg-[#34E6B0]" />
        Set Household Income
      </button>
    </div>
  );
}

function HouseholdIncomeDialog({
  symbol,
  draft,
  canClear,
  onDraft,
  onSave,
  onClear,
  onClose,
}: {
  symbol: string;
  draft: string;
  canClear: boolean;
  onDraft: (value: string) => void;
  onSave: () => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const parsed = parseHouseholdIncome(draft);
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/55 p-4" onMouseDown={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="household-income-title"
        className="w-full max-w-sm rounded-2xl border border-chart-border bg-popover p-4 text-popover-foreground shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed != null) onSave();
        }}
      >
        <h2 id="household-income-title" className="text-[15px] font-semibold tracking-tight text-foreground">
          Set Household Income
        </h2>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
          Replaces detected income. The green line stays flat, and the per-month card and net use this amount.
        </p>
        <label htmlFor="household-income" className="mt-4 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Per month
        </label>
        <div className="relative mt-1.5">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">{symbol}</span>
          <input
            id="household-income"
            autoFocus
            inputMode="decimal"
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
            placeholder="8000"
            className="h-9 w-full rounded-lg border border-chart-border bg-chart-muted pr-3 pl-8 text-sm tabular-nums text-foreground outline-none focus:border-[#0BC18D]/50"
          />
        </div>
        <div className="mt-4 flex items-center justify-between gap-2">
          {canClear ? (
            <button type="button" onClick={onClear} className="text-xs font-semibold text-muted-foreground hover:text-foreground hover:underline">
              Use detected income
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-chart-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-chart-hover"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={parsed == null}
              className="rounded-lg bg-[#0BC18D] px-3 py-1.5 text-xs font-semibold text-[#04281c] disabled:opacity-40"
            >
              Save
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function visibleSpark(series: SpendSeries, hidden: ReadonlySet<string>, focus: WindowRange): number[] {
  const out: number[] = [];
  for (let i = focus.from; i < focus.to; i++) {
    let t = 0;
    series.layers.forEach((l, k) => {
      if (!hidden.has(l.name)) t += series.values[k][i];
    });
    out.push(t);
  }
  return out;
}

