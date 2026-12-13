/**
 * Spend Intelligence engine. Pure functions, no React, no I/O.
 *
 * Turns the stacked-spend API payload into one continuous series, then derives
 * the figures the view talks about: window totals, what moved against the
 * prior window, spikes against each category's own history, seasonality, a
 * next-period projection, and the months that ran past income.
 */

export type Granularity = "day" | "month" | "quarter" | "year";

export interface RawSegment {
  name: string;
  color: string;
  amount: number;
  count: number;
}

export interface RawPeriod {
  /** YYYY-MM or YYYY-MM-DD. */
  month: string;
  total: number;
  segments: RawSegment[];
}

export interface SeriesLayer {
  name: string;
  color: string;
}

export interface SpendSeries {
  granularity: Granularity;
  /** Period keys: YYYY-MM-DD, YYYY-MM, YYYY-Qn, or YYYY. */
  keys: string[];
  /** Stack order, bottom first. */
  layers: SeriesLayer[];
  /** [layer][period], never negative. */
  values: number[][];
  counts: number[][];
  totals: number[];
  /** Income per period. Null when the period has no recorded income. */
  income: (number | null)[];
  /** The last period is still filling in. */
  partialLast: boolean;
}

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

export function monthShort(m0: number): string {
  return MONTHS_SHORT[((m0 % 12) + 12) % 12];
}
export function monthLong(m0: number): string {
  return MONTHS_LONG[((m0 % 12) + 12) % 12];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/* ── period keys ──────────────────────────────────────────────────────── */

function nextMonthKey(key: string): string {
  const y = parseInt(key.slice(0, 4), 10);
  const m = parseInt(key.slice(5, 7), 10);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function contiguousMonthKeys(first: string, last: string): string[] {
  const out: string[] = [];
  let k = first;
  for (let guard = 0; guard < 1200; guard++) {
    out.push(k);
    if (k >= last) break;
    k = nextMonthKey(k);
  }
  return out;
}

function groupKey(baseKey: string, granularity: Granularity): string {
  if (granularity === "year") return baseKey.slice(0, 4);
  if (granularity === "quarter") {
    const q = Math.floor((parseInt(baseKey.slice(5, 7), 10) - 1) / 3) + 1;
    return `${baseKey.slice(0, 4)}-Q${q}`;
  }
  return baseKey;
}

/** Month index (0-11) for a month key, else null. */
export function monthOfKey(key: string): number | null {
  if (!/^\d{4}-\d{2}$/.test(key)) return null;
  return parseInt(key.slice(5, 7), 10) - 1;
}

/** The period that follows `key` at the same granularity. */
export function nextPeriodKey(key: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    const d = new Date(`${key}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}$/.test(key)) return nextMonthKey(key);
  if (/^\d{4}-Q[1-4]$/.test(key)) {
    const y = parseInt(key.slice(0, 4), 10);
    const q = parseInt(key.slice(6), 10);
    return q === 4 ? `${y + 1}-Q1` : `${y}-Q${q + 1}`;
  }
  return String(parseInt(key.slice(0, 4), 10) + 1);
}

/** Inclusive calendar range for any period key. */
export function periodKeyRange(key: string): { dateFrom: string; dateTo: string } {
  const lastDay = (y: number, m1: number) => new Date(Date.UTC(y, m1, 0)).getUTCDate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return { dateFrom: key, dateTo: key };
  const y = parseInt(key.slice(0, 4), 10);
  if (/^\d{4}-\d{2}$/.test(key)) {
    const m = parseInt(key.slice(5, 7), 10);
    return { dateFrom: `${key}-01`, dateTo: `${key}-${String(lastDay(y, m)).padStart(2, "0")}` };
  }
  if (/^\d{4}-Q[1-4]$/.test(key)) {
    const q = parseInt(key.slice(6), 10);
    const m0 = (q - 1) * 3 + 1;
    const m1 = m0 + 2;
    return {
      dateFrom: `${y}-${String(m0).padStart(2, "0")}-01`,
      dateTo: `${y}-${String(m1).padStart(2, "0")}-${String(lastDay(y, m1)).padStart(2, "0")}`,
    };
  }
  return { dateFrom: `${y}-01-01`, dateTo: `${y}-12-31` };
}

export function periodLabel(key: string, style: "long" | "short" = "long"): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    const d = new Date(`${key}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return key;
    return d.toLocaleString("en-US", {
      weekday: style === "long" ? "short" : undefined,
      month: "short",
      day: "numeric",
      year: style === "long" ? "numeric" : undefined,
      timeZone: "UTC",
    });
  }
  if (/^\d{4}-\d{2}$/.test(key)) {
    const m0 = parseInt(key.slice(5, 7), 10) - 1;
    return `${style === "long" ? monthLong(m0) : monthShort(m0)} ${key.slice(0, 4)}`;
  }
  if (/^\d{4}-Q[1-4]$/.test(key)) return `${key.slice(5)} ${key.slice(0, 4)}`;
  return key;
}

/* ── series ───────────────────────────────────────────────────────────── */

export function buildSeries(input: {
  periods: RawPeriod[];
  granularity: Granularity;
  /** Fixed bottom-to-top order. Omit to rank by total, largest at the bottom. */
  layerOrder?: readonly string[];
  /** Colors by layer name, for layers the periods do not carry. */
  legend?: readonly SeriesLayer[];
  incomeByKey?: ReadonlyMap<string, number>;
  /**
   * Month keys the series must cover, so two series built from different
   * payloads (categories, a drill-down, spend types) share the same indexes.
   */
  spanFrom?: string;
  spanTo?: string;
  /** Latest posted date (YYYY-MM-DD) and today, to flag a partial last period. */
  latestPostedDate?: string | null;
  today?: Date;
}): SpendSeries {
  const { periods, granularity, layerOrder, legend, incomeByKey } = input;
  const empty: SpendSeries = {
    granularity,
    keys: [],
    layers: [],
    values: [],
    counts: [],
    totals: [],
    income: [],
    partialLast: false,
  };
  const isDay = granularity === "day";
  const byBase = new Map<string, RawPeriod>();
  for (const p of periods) byBase.set(p.month, p);
  const sortedBase = [...byBase.keys()].sort();
  if (!isDay) {
    if (input.spanFrom) sortedBase.unshift(input.spanFrom);
    if (input.spanTo) sortedBase.push(input.spanTo);
    sortedBase.sort();
  }
  if (sortedBase.length === 0) return empty;
  const baseKeys = isDay
    ? sortedBase
    : contiguousMonthKeys(sortedBase[0], sortedBase[sortedBase.length - 1]);

  const keys: string[] = [];
  const keyIndex = new Map<string, number>();
  for (const bk of baseKeys) {
    const gk = groupKey(bk, granularity);
    if (!keyIndex.has(gk)) {
      keyIndex.set(gk, keys.length);
      keys.push(gk);
    }
  }
  const n = keys.length;

  const colorOf = new Map<string, string>();
  for (const l of legend ?? []) colorOf.set(l.name, l.color);
  const layerTotals = new Map<string, number>();
  for (const p of periods) {
    for (const s of p.segments) {
      if (!colorOf.has(s.name)) colorOf.set(s.name, s.color);
      if (s.amount > 0) layerTotals.set(s.name, (layerTotals.get(s.name) ?? 0) + s.amount);
    }
  }
  let names = [...layerTotals.keys()];
  if (layerOrder) {
    const rank = new Map(layerOrder.map((name, i) => [name, i]));
    names.sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9) || a.localeCompare(b));
  } else {
    names.sort((a, b) => layerTotals.get(b)! - layerTotals.get(a)! || a.localeCompare(b));
  }
  names = names.filter((name) => (layerTotals.get(name) ?? 0) > 0);
  const layerIndex = new Map(names.map((name, i) => [name, i]));

  const values = names.map(() => new Array<number>(n).fill(0));
  const counts = names.map(() => new Array<number>(n).fill(0));
  for (const bk of baseKeys) {
    const p = byBase.get(bk);
    if (!p) continue;
    const i = keyIndex.get(groupKey(bk, granularity))!;
    for (const s of p.segments) {
      const k = layerIndex.get(s.name);
      if (k == null || !(s.amount > 0)) continue;
      values[k][i] += s.amount;
      counts[k][i] += s.count;
    }
  }
  const totals = new Array<number>(n).fill(0);
  for (let k = 0; k < values.length; k++) {
    for (let i = 0; i < n; i++) {
      values[k][i] = round2(values[k][i]);
      totals[i] += values[k][i];
    }
  }
  for (let i = 0; i < n; i++) totals[i] = round2(totals[i]);

  const income: (number | null)[] = new Array(n).fill(null);
  if (incomeByKey && !isDay) {
    for (const [bk, v] of incomeByKey) {
      const i = keyIndex.get(groupKey(bk, granularity));
      if (i == null || !(v > 0)) continue;
      income[i] = round2((income[i] ?? 0) + v);
    }
  }

  let partialLast = false;
  if (!isDay) {
    const lastBase = baseKeys[baseKeys.length - 1];
    const today = input.today ?? new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
    let lastMonthPartial = lastBase === todayKey;
    const latest = input.latestPostedDate;
    if (!lastMonthPartial && latest && latest.slice(0, 7) === lastBase) {
      const y = parseInt(lastBase.slice(0, 4), 10);
      const m = parseInt(lastBase.slice(5, 7), 10);
      const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      lastMonthPartial = parseInt(latest.slice(8, 10), 10) < daysInMonth - 5;
    }
    const lastM = parseInt(lastBase.slice(5, 7), 10);
    if (granularity === "month") partialLast = lastMonthPartial;
    else if (granularity === "quarter") partialLast = lastMonthPartial || lastM % 3 !== 0;
    else partialLast = lastMonthPartial || lastM !== 12;
  }

  return {
    granularity,
    keys,
    layers: names.map((name) => ({ name, color: colorOf.get(name) ?? "#64748B" })),
    values,
    counts,
    totals,
    income,
    partialLast,
  };
}

/** Number of periods that are complete (drops a partial last one). */
export function completeCount(s: SpendSeries): number {
  return s.partialLast ? Math.max(0, s.keys.length - 1) : s.keys.length;
}

export interface MonthSegments {
  month: string;
  segments: { name: string; amount: number }[];
}

export interface CategoryYearStats {
  total: number;
  /** Mean of the months in the window, including months with nothing spent. */
  avg: number;
  /** Largest single month in the window. */
  max: number;
  months: number;
  /** Share of all positive spend in the same window. Null when nothing was spent. */
  ofAll: number | null;
}

function lastCalendarMonths(rows: readonly MonthSegments[], count: number): MonthSegments[] {
  return rows
    .filter((row) => /^\d{4}-\d{2}$/.test(row.month))
    .sort((a, b) => (a.month < b.month ? -1 : 1))
    .slice(-count);
}

/**
 * Spend for one category across the last 12 calendar months in the payload.
 * Months with no spend still count, so the average is a true monthly average.
 */
export function categoryYearStats(rows: readonly MonthSegments[], category: string): CategoryYearStats | null {
  const months = lastCalendarMonths(rows, 12);
  if (months.length === 0) return null;
  let all = 0;
  const amounts = months.map((month) => {
    let total = 0;
    for (const segment of month.segments) {
      if (!(segment.amount > 0)) continue;
      all += segment.amount;
      if (segment.name === category) total += segment.amount;
    }
    return total;
  });
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  return {
    total: round2(total),
    avg: round2(total / amounts.length),
    max: round2(Math.max(...amounts)),
    months: amounts.length,
    ofAll: all > 0 ? total / all : null,
  };
}

/**
 * The subcategory that took the largest share of these rows.
 * Rows are already one category's subcategories. A single bucket named like
 * the category itself means there is nothing to split.
 */
export function biggestSubcategoryShare(
  rows: readonly MonthSegments[],
  category: string,
): { name: string; share: number } | null {
  const totals = new Map<string, number>();
  for (const month of lastCalendarMonths(rows, 12)) {
    for (const segment of month.segments) {
      if (!(segment.amount > 0) || !segment.name.trim()) continue;
      totals.set(segment.name, (totals.get(segment.name) ?? 0) + segment.amount);
    }
  }
  let bestName = "";
  let best = 0;
  let sum = 0;
  for (const [name, total] of totals) {
    sum += total;
    if (total > best) {
      best = total;
      bestName = name;
    }
  }
  if (!(sum > 0) || !bestName) return null;
  if (totals.size === 1 && bestName.trim().toLowerCase() === category.trim().toLowerCase()) return null;
  return { name: bestName, share: best / sum };
}

/** Totals with hidden layers removed. */
export function visibleTotals(s: SpendSeries, hidden: ReadonlySet<string>): number[] {
  if (hidden.size === 0) return s.totals;
  const out = new Array<number>(s.keys.length).fill(0);
  s.layers.forEach((l, k) => {
    if (hidden.has(l.name)) return;
    for (let i = 0; i < out.length; i++) out[i] += s.values[k][i];
  });
  return out;
}

/* ── small statistics ─────────────────────────────────────────────────── */

export function mean(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  let t = 0;
  for (const x of xs) t += x;
  return t / xs.length;
}

export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function median(xs: readonly number[]): number {
  return quantile(xs, 0.5);
}

/** Median absolute deviation. */
export function mad(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

function sumRange(xs: readonly number[], from: number, to: number): number {
  let t = 0;
  for (let i = Math.max(0, from); i < Math.min(xs.length, to); i++) t += xs[i];
  return t;
}

/**
 * Trailing mean over up to `window` periods, ignoring nulls. Null until
 * `minPeriods` values are in the window.
 */
export function rollingMean(
  xs: readonly (number | null)[],
  window: number,
  minPeriods = Math.min(3, window),
): (number | null)[] {
  const out: (number | null)[] = new Array(xs.length).fill(null);
  for (let i = 0; i < xs.length; i++) {
    let t = 0;
    let c = 0;
    for (let j = Math.max(0, i - window + 1); j <= i; j++) {
      const v = xs[j];
      if (v == null) continue;
      t += v;
      c++;
    }
    if (c >= minPeriods) out[i] = t / c;
  }
  return out;
}

/* ── windows ──────────────────────────────────────────────────────────── */

export interface WindowRange {
  /** Inclusive start index. */
  from: number;
  /** Exclusive end index. */
  to: number;
}

export const DEFAULT_FOCUS_LENGTH: Record<Granularity, number> = {
  day: 30,
  month: 12,
  quarter: 4,
  year: 1,
};

/** Trailing complete window used when the whole history is in view. */
export function defaultFocus(s: SpendSeries): WindowRange {
  const end = Math.max(1, completeCount(s));
  const len = Math.min(DEFAULT_FOCUS_LENGTH[s.granularity], end);
  return { from: end - len, to: end };
}

/** Equal-length window right before `focus`, or null when history is short. */
export function priorWindow(focus: WindowRange): WindowRange | null {
  const len = focus.to - focus.from;
  if (len <= 0 || focus.from - len < 0) return null;
  return { from: focus.from - len, to: focus.from };
}

export interface LayerDelta {
  name: string;
  color: string;
  current: number;
  prior: number;
  delta: number;
  /** Fraction change, null when the prior is zero. */
  pct: number | null;
}

export interface WindowComparison {
  focus: WindowRange;
  prior: WindowRange | null;
  periods: number;
  total: number;
  avg: number;
  medianPeriod: number;
  priorTotal: number | null;
  delta: number | null;
  pct: number | null;
  /** Layers by absolute change, largest first. Empty without a prior window. */
  movers: LayerDelta[];
  /** Layers by current total, largest first. */
  ranked: LayerDelta[];
  /** Income over the focus window, counting only periods that have income. */
  incomeTotal: number | null;
  incomeAvg: number | null;
  /** Periods where spend ran past income. */
  overIncome: number;
  incomePeriods: number;
}

export function compareWindows(
  s: SpendSeries,
  focus: WindowRange,
  hidden: ReadonlySet<string> = new Set(),
): WindowComparison {
  const totals = visibleTotals(s, hidden);
  const prior = priorWindow(focus);
  const periods = Math.max(0, focus.to - focus.from);
  const total = sumRange(totals, focus.from, focus.to);
  const priorTotal = prior ? sumRange(totals, prior.from, prior.to) : null;
  const delta = priorTotal != null ? total - priorTotal : null;
  const pct = priorTotal != null && priorTotal > 0 ? (total - priorTotal) / priorTotal : null;

  const ranked: LayerDelta[] = [];
  s.layers.forEach((l, k) => {
    if (hidden.has(l.name)) return;
    const current = sumRange(s.values[k], focus.from, focus.to);
    const before = prior ? sumRange(s.values[k], prior.from, prior.to) : 0;
    ranked.push({
      name: l.name,
      color: l.color,
      current,
      prior: before,
      delta: current - before,
      pct: prior && before > 0 ? (current - before) / before : null,
    });
  });
  const movers = prior
    ? [...ranked]
        .filter((m) => Math.abs(m.delta) > 0.5)
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    : [];
  ranked.sort((a, b) => b.current - a.current);

  let incomeTotal = 0;
  let incomePeriods = 0;
  let overIncome = 0;
  for (let i = focus.from; i < focus.to; i++) {
    const inc = s.income[i];
    if (inc == null) continue;
    incomeTotal += inc;
    incomePeriods++;
    if (s.totals[i] > inc) overIncome++;
  }

  return {
    focus,
    prior,
    periods,
    total,
    avg: periods > 0 ? total / periods : 0,
    medianPeriod: median(totals.slice(focus.from, focus.to)),
    priorTotal,
    delta,
    pct,
    movers,
    ranked,
    incomeTotal: incomePeriods > 0 ? incomeTotal : null,
    incomeAvg: incomePeriods > 0 ? incomeTotal / incomePeriods : null,
    overIncome,
    incomePeriods,
  };
}

/* ── spikes ───────────────────────────────────────────────────────────── */

export interface Spike {
  layer: number;
  name: string;
  color: string;
  index: number;
  key: string;
  value: number;
  /** The layer's typical value over the periods before it. */
  baseline: number;
  excess: number;
  /** value / baseline. Null when the baseline is zero. */
  ratio: number | null;
  score: number;
}

const SPIKE_HISTORY: Record<Granularity, { window: number; min: number } | null> = {
  day: null,
  month: { window: 12, min: 6 },
  quarter: { window: 8, min: 4 },
  year: null,
};

/**
 * Periods where one layer ran far above its own recent history. Robust to the
 * layer's normal swing (median and MAD), and ignores amounts too small to
 * matter against the overall spend.
 */
export function detectSpikes(s: SpendSeries, hidden: ReadonlySet<string> = new Set()): Spike[] {
  const cfg = SPIKE_HISTORY[s.granularity];
  if (!cfg) return [];
  const end = completeCount(s);
  const typicalTotal = median(s.totals.slice(0, end));
  if (!(typicalTotal > 0)) return [];
  const out: Spike[] = [];
  s.layers.forEach((l, k) => {
    if (hidden.has(l.name)) return;
    const vals = s.values[k];
    for (let i = cfg.min; i < end; i++) {
      const hist = vals.slice(Math.max(0, i - cfg.window), i);
      const base = median(hist);
      const spread = Math.max(1.4826 * mad(hist), 0.2 * base, 0.015 * typicalTotal);
      const excess = vals[i] - base;
      const score = excess / spread;
      if (score >= 3 && excess >= 0.06 * typicalTotal) {
        out.push({
          layer: k,
          name: l.name,
          color: l.color,
          index: i,
          key: s.keys[i],
          value: vals[i],
          baseline: base,
          excess,
          ratio: base > 0 ? vals[i] / base : null,
          score,
        });
      }
    }
  });
  return out.sort((a, b) => b.excess - a.excess);
}

/* ── seasonality and projection ───────────────────────────────────────── */

export interface Seasonality {
  /** Index per month of year (1 = an average month). */
  index: number[];
  /** Month (0-11) that runs heaviest, and its index. */
  peakMonth: number;
  peakIndex: number;
  years: number;
}

/** Month-of-year pattern. Needs two full years of monthly history. */
export function seasonality(s: SpendSeries): Seasonality | null {
  if (s.granularity !== "month") return null;
  const end = completeCount(s);
  if (end < 24) return null;
  const sums = new Array<number>(12).fill(0);
  const hits = new Array<number>(12).fill(0);
  let all = 0;
  for (let i = 0; i < end; i++) {
    const m = monthOfKey(s.keys[i]);
    if (m == null) continue;
    sums[m] += s.totals[i];
    hits[m]++;
    all += s.totals[i];
  }
  const overall = all / end;
  if (!(overall > 0) || hits.some((h) => h < 2)) return null;
  /** Shrink toward 1 so a single odd year cannot own the pattern. */
  const index = sums.map((t, m) => {
    const raw = t / hits[m] / overall;
    const w = hits[m] / (hits[m] + 1.5);
    return 1 + (raw - 1) * w;
  });
  let peakMonth = 0;
  for (let m = 1; m < 12; m++) if (index[m] > index[peakMonth]) peakMonth = m;
  return { index, peakMonth, peakIndex: index[peakMonth], years: Math.floor(end / 12) };
}

export interface Projection {
  /** Period being projected. Equals the last key when that period is partial. */
  key: string;
  /** True when the projection completes the partial last period. */
  completesPartial: boolean;
  value: number;
  low: number;
  high: number;
  /** Calendar year in progress, with its projected full-year total. */
  year: string | null;
  yearToDate: number | null;
  yearProjected: number | null;
  priorYearTotal: number | null;
}

/**
 * Typical recent month, adjusted for the season. The level is the median of
 * the last twelve complete months with the seasonal pattern taken out, so one
 * heavy month does not drag the projection.
 */
export function project(s: SpendSeries): Projection | null {
  if (s.granularity !== "month") return null;
  const end = completeCount(s);
  if (end < 6) return null;
  const season = seasonality(s);
  const idx = (key: string) => {
    const m = monthOfKey(key);
    return season && m != null ? season.index[m] : 1;
  };
  const recent: number[] = [];
  for (let i = Math.max(0, end - 12); i < end; i++) recent.push(s.totals[i] / idx(s.keys[i]));
  const level = median(recent);
  if (!(level > 0)) return null;
  const q1 = quantile(recent, 0.25);
  const q3 = quantile(recent, 0.75);

  const lastComplete = s.keys[end - 1];
  const targetKey = s.partialLast ? s.keys[s.keys.length - 1] : nextPeriodKey(lastComplete);
  const f = idx(targetKey);
  let value = level * f;
  let low = q1 * f;
  let high = q3 * f;
  if (s.partialLast) {
    /** A partial month can only grow from what is already booked. */
    const booked = s.totals[s.totals.length - 1];
    value = Math.max(value, booked);
    low = Math.max(low, booked);
    high = Math.max(high, value);
  }

  const year = targetKey.slice(0, 4);
  let ytd = 0;
  let ytdMonths = 0;
  for (let i = 0; i < end; i++) {
    if (s.keys[i].slice(0, 4) === year) {
      ytd += s.totals[i];
      ytdMonths++;
    }
  }
  let yearProjected: number | null = null;
  if (ytdMonths > 0 || s.partialLast) {
    let rest = 0;
    let k = targetKey;
    while (k.slice(0, 4) === year) {
      rest += k === targetKey ? value : level * idx(k);
      k = nextMonthKey(k);
    }
    yearProjected = ytd + rest;
  }
  const priorYear = String(parseInt(year, 10) - 1);
  let priorYearTotal = 0;
  let priorYearMonths = 0;
  for (let i = 0; i < end; i++) {
    if (s.keys[i].slice(0, 4) === priorYear) {
      priorYearTotal += s.totals[i];
      priorYearMonths++;
    }
  }

  return {
    key: targetKey,
    completesPartial: s.partialLast,
    value,
    low,
    high,
    year: yearProjected != null ? year : null,
    yearToDate: yearProjected != null ? ytd : null,
    yearProjected,
    priorYearTotal: priorYearMonths === 12 ? priorYearTotal : null,
  };
}

/* ── formatting ───────────────────────────────────────────────────────── */

export function currencySymbolOf(currency: string): string {
  try {
    const parts = new Intl.NumberFormat("en", {
      style: "currency",
      currency: currency && currency.length === 3 ? currency : "USD",
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: 0,
    }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value ?? "$";
  } catch {
    return "$";
  }
}

/** Whole units with grouping: $9,516. No fraction digits. */
export function formatMoneyWhole(n: number, symbol = "$"): string {
  const rounded = Math.round(n);
  const sign = rounded < 0 ? "-" : "";
  return `${sign}${symbol}${Math.abs(rounded).toLocaleString("en-US")}`;
}

/**
 * Average spend per month over the trailing year ending at `index`, inclusive.
 * Months with nothing spent still count. Quarters, years and days are converted
 * to a monthly figure over that same trailing year.
 */
export function trailingMonthlyAverage(
  values: readonly number[],
  index: number,
  granularity: Granularity,
): number {
  if (values.length === 0 || index < 0) return 0;
  const end = Math.min(index, values.length - 1);
  const span = granularity === "day" ? 365 : granularity === "quarter" ? 4 : granularity === "year" ? values.length : 12;
  const from = Math.max(0, end - span + 1);
  let sum = 0;
  const count = end - from + 1;
  for (let i = from; i <= end; i++) sum += values[i];
  if (count <= 0) return 0;
  if (granularity === "quarter") return sum / (count * 3);
  if (granularity === "year") return sum / (count * 12);
  if (granularity === "day") return (sum / count) * (365 / 12);
  return sum / count;
}

/**
 * Average of all spend per month over the last 12 complete periods.
 * Every layer is included. The open partial period is left out.
 */
export function trailingAllSpendMonthlyAverage(
  values: readonly (readonly number[])[],
  granularity: Granularity,
  partialLast: boolean,
): number {
  const width = values[0]?.length ?? 0;
  if (values.length === 0 || width === 0) return 0;
  const end = partialLast ? width - 2 : width - 1;
  if (end < 0) return 0;
  const combined = new Array<number>(width).fill(0);
  for (const layer of values) {
    for (let i = 0; i <= end && i < layer.length; i++) combined[i] += layer[i];
  }
  return trailingMonthlyAverage(combined, end, granularity);
}

/** Compact money: $940, $12.4K, $1.25M. */
export function compactMoney(n: number, symbol = "$"): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 1_000_000) return `${sign}${symbol}${(a / 1_000_000).toFixed(a >= 10_000_000 ? 1 : 2)}M`;
  if (a >= 100_000) return `${sign}${symbol}${Math.round(a / 1_000)}K`;
  if (a >= 1_000) return `${sign}${symbol}${(a / 1_000).toFixed(1)}K`;
  return `${sign}${symbol}${Math.round(a).toLocaleString("en-US")}`;
}

export function formatPct(fraction: number, digits = 0): string {
  const v = Math.abs(fraction) * 100;
  if (v > 0 && v < 1 && digits === 0) return "<1%";
  return `${v.toFixed(v < 10 ? Math.max(digits, 1) : digits)}%`;
}

/** Label for a window: "Last 12 months" or "Jul 2025 - Jun 2026". */
export function windowLabel(s: SpendSeries, w: WindowRange, trailing: boolean): string {
  const len = w.to - w.from;
  const unit =
    s.granularity === "day" ? "day" : s.granularity === "month" ? "month" : s.granularity === "quarter" ? "quarter" : "year";
  if (trailing) return len === 1 ? `Last ${unit}` : `Last ${len} ${unit}s`;
  if (len <= 0) return "";
  const a = periodLabel(s.keys[w.from], "short");
  const b = periodLabel(s.keys[w.to - 1], "short");
  return len === 1 ? a : `${a} - ${b}`;
}

/* ── signals ──────────────────────────────────────────────────────────── */

export type SignalAction =
  | { type: "solo"; category: string }
  | { type: "open"; category: string; periodKey: string }
  | { type: "income" }
  | { type: "focus"; index: number };

export interface Signal {
  id: string;
  kind: "spike" | "deficit" | "surplus" | "season" | "share" | "streak";
  tone: "warn" | "good" | "info";
  title: string;
  body: string;
  metric?: string;
  color?: string;
  action?: SignalAction;
}

export interface NarrativePart {
  text: string;
  tone?: "strong" | "up" | "down";
  color?: string;
}

export function buildNarrative(input: {
  cmp: WindowComparison;
  label: string;
  symbol: string;
  unit: string;
  /** One period in words ("month"), for per-period averages. */
  per?: string;
}): NarrativePart[] {
  const { cmp, label, symbol, unit } = input;
  const parts: NarrativePart[] = [];
  const lower = label.charAt(0).toLowerCase() + label.slice(1);
  const trailing = label.startsWith("Last");
  parts.push({ text: "You spent " });
  parts.push({ text: compactMoney(cmp.total, symbol), tone: "strong" });
  parts.push({ text: trailing ? ` over the ${lower}` : ` in ${label}` });

  if (cmp.pct != null && cmp.delta != null && Math.abs(cmp.pct) >= 0.005) {
    const up = cmp.delta > 0;
    parts.push({ text: ", " });
    parts.push({
      text: `${formatPct(cmp.pct)} ${up ? "more" : "less"}`,
      tone: up ? "up" : "down",
    });
    parts.push({ text: ` than the ${unit} before. ` });
    const same = cmp.movers.filter((m) => (up ? m.delta > 0 : m.delta < 0)).slice(0, 2);
    const against = cmp.movers.find((m) => (up ? m.delta < 0 : m.delta > 0));
    if (same.length > 0) {
      same.forEach((m, i) => {
        if (i > 0) parts.push({ text: " and " });
        parts.push({ text: m.name, tone: "strong", color: m.color });
        parts.push({ text: ` (${m.delta > 0 ? "+" : "-"}${compactMoney(Math.abs(m.delta), symbol)})` });
      });
      parts.push({ text: up ? " drove the rise" : " drove the drop" });
      if (against && Math.abs(against.delta) >= 0.15 * Math.abs(same[0].delta)) {
        parts.push({ text: ", while " });
        parts.push({ text: against.name, tone: "strong", color: against.color });
        parts.push({
          text: ` ${against.delta > 0 ? "rose" : "fell"} ${compactMoney(Math.abs(against.delta), symbol)}`,
        });
      }
      parts.push({ text: "." });
    }
  } else if (cmp.pct != null) {
    parts.push({ text: `, level with the ${unit} before.` });
    const rose = cmp.movers.find((m) => m.delta > 0);
    const fell = cmp.movers.find((m) => m.delta < 0);
    if (rose && fell) {
      parts.push({ text: " " });
      parts.push({ text: rose.name, tone: "strong", color: rose.color });
      parts.push({ text: ` (+${compactMoney(rose.delta, symbol)}) rose as ` });
      parts.push({ text: fell.name, tone: "strong", color: fell.color });
      parts.push({ text: ` (-${compactMoney(Math.abs(fell.delta), symbol)}) fell.` });
    }
  } else {
    parts.push({ text: `, averaging ` });
    parts.push({ text: compactMoney(cmp.avg, symbol), tone: "strong" });
    parts.push({ text: ` a ${input.per ?? "period"}.` });
    const top = cmp.ranked[0];
    if (top && cmp.total > 0) {
      parts.push({ text: " " });
      parts.push({ text: top.name, tone: "strong", color: top.color });
      parts.push({ text: ` leads at ${formatPct(top.current / cmp.total)}.` });
    }
  }
  return parts;
}

export function buildSignals(input: {
  series: SpendSeries;
  cmp: WindowComparison;
  spikes: Spike[];
  season: Seasonality | null;
  symbol: string;
  /** Income comparisons only make sense with every category in view. */
  incomeComparable: boolean;
}): Signal[] {
  const { series: s, cmp, spikes, season, symbol, incomeComparable } = input;
  const out: Signal[] = [];
  const { focus } = cmp;

  for (const sp of spikes.filter((x) => x.index >= focus.from && x.index < focus.to).slice(0, 3)) {
    out.push({
      id: `spike-${sp.name}-${sp.key}`,
      kind: "spike",
      tone: "warn",
      title: `${sp.name} spiked in ${periodLabel(sp.key, "short")}`,
      body:
        sp.ratio != null && sp.ratio < 50
          ? `${compactMoney(sp.value, symbol)}, ${sp.ratio.toFixed(1)}x its usual ${compactMoney(sp.baseline, symbol)}.`
          : `${compactMoney(sp.value, symbol)} against a usual ${compactMoney(sp.baseline, symbol)}.`,
      metric: `+${compactMoney(sp.excess, symbol)}`,
      color: sp.color,
      action: { type: "open", category: sp.name, periodKey: sp.key },
    });
  }

  if (incomeComparable && cmp.incomeAvg != null && cmp.incomePeriods >= 3) {
    const net = cmp.incomeAvg - cmp.avg;
    const unit = s.granularity === "month" ? "month" : s.granularity;
    if (cmp.overIncome > 0) {
      out.push({
        id: "deficit",
        kind: "deficit",
        tone: "warn",
        title: `Spend ran past income in ${cmp.overIncome} of ${cmp.incomePeriods} ${unit}s`,
        body:
          net < 0
            ? `On average ${compactMoney(Math.abs(net), symbol)} more went out than came in each ${unit}.`
            : `The window still nets ${compactMoney(net, symbol)} a ${unit} to the good.`,
        metric: `${net < 0 ? "-" : "+"}${compactMoney(Math.abs(net), symbol)}`,
        action: { type: "income" },
      });
    } else {
      out.push({
        id: "surplus",
        kind: "surplus",
        tone: "good",
        title: `Income covered every ${unit}`,
        body: `You kept ${compactMoney(net, symbol)} a ${unit} on average, ${formatPct(net / cmp.incomeAvg)} of income.`,
        metric: `+${compactMoney(net, symbol)}`,
        action: { type: "income" },
      });
    }
  }

  /** Direction held three periods in a row, ending at the window's last period. */
  if (focus.to - 4 >= 0 && s.granularity !== "day") {
    const t = s.totals;
    const i = focus.to - 1;
    const rising = t[i] > t[i - 1] && t[i - 1] > t[i - 2] && t[i - 2] > t[i - 3];
    const falling = t[i] < t[i - 1] && t[i - 1] < t[i - 2] && t[i - 2] < t[i - 3];
    if ((rising || falling) && t[i - 3] > 0) {
      const change = (t[i] - t[i - 3]) / t[i - 3];
      out.push({
        id: "streak",
        kind: "streak",
        tone: rising ? "warn" : "good",
        title: rising ? "Three straight rises" : "Three straight drops",
        body: `Spend has ${rising ? "climbed" : "fallen"} ${formatPct(change)} since ${periodLabel(s.keys[i - 3], "short")}.`,
        metric: `${rising ? "+" : "-"}${formatPct(change)}`,
        action: { type: "focus", index: i },
      });
    }
  }

  const top = cmp.ranked[0];
  if (top && cmp.total > 0 && cmp.ranked.length > 1) {
    const share = top.current / cmp.total;
    const priorShare = cmp.priorTotal && cmp.priorTotal > 0 ? top.prior / cmp.priorTotal : null;
    if (share >= 0.25) {
      const moved = priorShare != null ? share - priorShare : 0;
      out.push({
        id: `share-${top.name}`,
        kind: "share",
        tone: "info",
        title: `${top.name} is ${formatPct(share)} of spend`,
        body:
          priorShare != null && Math.abs(moved) >= 0.02
            ? `${moved > 0 ? "Up" : "Down"} from ${formatPct(priorShare)} in the window before.`
            : `${compactMoney(top.current / Math.max(1, cmp.periods), symbol)} a ${s.granularity} on average.`,
        metric: formatPct(share),
        color: top.color,
        action: { type: "solo", category: top.name },
      });
    }
  }

  if (season && season.peakIndex >= 1.12) {
    out.push({
      id: "season",
      kind: "season",
      tone: "info",
      title: `${monthLong(season.peakMonth)} is your heaviest month`,
      body: `It runs ${formatPct(season.peakIndex - 1)} above an average month across ${season.years} years.`,
      metric: `+${formatPct(season.peakIndex - 1)}`,
    });
  }

  return out;
}
