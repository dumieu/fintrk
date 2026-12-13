/**
 * Month in progress. Pure functions, no React, no I/O.
 *
 * Reads a month that is still filling in and says where it stands and where it
 * is heading. Three ideas keep the answer honest:
 *
 *  1. Like for like. Every account is loaded through its own day. The same
 *     cut is applied to every earlier month, so "by this point" always means
 *     the same thing on both sides of a comparison.
 *  2. Three kinds of spend. Everyday spend accrues and can be paced. Bills
 *     land once, on their day, and are either paid or still due. One-offs
 *     (school fees, a trip, a new laptop) are large and rare; they are counted
 *     when they land and never scaled up into a run-rate.
 *  3. Checked against the user's own past. How much a hot or light start
 *     carries into the rest of the month, and how wide the range is, both come
 *     from replaying earlier months at the same cut.
 */

import { compactMoney, formatPct, mad, median, monthLong, monthShort, quantile, type NarrativePart } from "./spend-signals";

export type PaceKind = "non-discretionary" | "semi-discretionary" | "discretionary" | null;

export interface PaceTxn {
  /** YYYY-MM-DD. */
  date: string;
  /** Spend is positive. A refund is negative. */
  amount: number;
  /** Parent category shown on the chart. */
  category: string;
  subcategory: string;
  merchant: string;
  accountId: string;
  recurring: boolean;
  kind: PaceKind;
  /** When the row was imported (ISO), for "new since the last load". */
  importedAt?: string | null;
}

export interface PaceAccountInput {
  id: string;
  name: string;
  /** Last day (YYYY-MM-DD) this account's statements are known to cover. */
  coveredThrough: string | null;
  /** Charges its latest statement listed as not posted yet. They are not in the ledger. */
  pending?: number;
}

export interface PaceInput {
  /** YYYY-MM being read. */
  month: string;
  txns: readonly PaceTxn[];
  accounts: readonly PaceAccountInput[];
  /** Colors by category name. */
  colors?: Readonly<Record<string, string>>;
}

export interface PaceSplit {
  total: number;
  everyday: number;
  bills: number;
  oneoffs: number;
}

export type PaceStatus = "hot" | "warm" | "normal" | "cool";

export interface PaceAccount {
  id: string;
  name: string;
  /** Day of the month this account is loaded through. 0 when nothing is in yet. */
  throughDay: number;
  status: "current" | "behind" | "missing";
  /** Share of a usual month's spend this account carries. */
  share: number;
  /** Charges not posted yet on its latest load. Not counted anywhere. */
  pending: number;
}

export interface PaceBill {
  id: string;
  name: string;
  category: string;
  subcategory: string;
  /** Usual amount for the month. */
  amount: number;
  /** Seen so far this month. */
  paid: number;
  /** Usual day of the month. */
  day: number;
  /** The payment seen so far looks like last month's, paid late. */
  catchUp: boolean;
  status: "paid" | "due" | "late" | "missed";
  /** What is still counted in the projection. */
  expected: number;
}

export interface PaceCadence {
  type: "everyday" | "bills" | "cycle" | "seasonal" | "occasional";
  /** "Every 3-4 months", "Most months", "Now and then". */
  label: string;
}

export interface PaceOneOff {
  date: string;
  name: string;
  category: string;
  subcategory: string;
  amount: number;
  /** A charge of this kind was due around now. */
  expected: boolean;
  /** Usual size of a one-off in this subcategory. Null when it has none. */
  usual: number | null;
  cadence: PaceCadence | null;
  /** The same spend spread over twelve months. */
  monthly: number | null;
}

export interface PaceWatch {
  category: string;
  subcategory: string;
  amount: number;
  /** Chance it still lands this month. */
  probability: number;
  cadence: PaceCadence;
  /** Month it last landed (YYYY-MM). */
  last: string | null;
}

export interface PaceCategory {
  name: string;
  color: string;
  kind: PaceKind;
  cadence: PaceCadence;
  count: number;
  spent: number;
  everyday: number;
  bills: number;
  oneoffs: number;
  /** Everyday spend usually booked by this point, and last month's. */
  usualByNow: number;
  lastByNow: number;
  /** Everyday spend and bills usually booked by this point. */
  usualCoreByNow: number;
  /** Everyday spend against the usual by now. */
  delta: number;
  status: PaceStatus;
  projected: number;
  /** A usual full month without one-offs, and last month in full. */
  usualMonth: number;
  lastMonth: number;
  /** One-offs of the last twelve months, spread per month. */
  oneoffMonthly: number;
  /** Everyday spend still to come at the current pace, and what those days usually cost. */
  ahead: number;
  usualAhead: number;
  /** What moved it: subcategories by gap to their usual. */
  drivers: { name: string; spent: number; usualByNow: number }[];
  /** Largest payees so far this month. */
  top: { name: string; amount: number }[];
}

export interface PaceSeries {
  /** Cumulative everyday spend plus bills, by day (index 0 is day 1). */
  actual: (number | null)[];
  projected: (number | null)[];
  projectedLow: (number | null)[];
  projectedHigh: (number | null)[];
  last: number[];
  usual: number[];
  usualLow: number[];
  usualHigh: number[];
}

export interface MonthPace {
  month: string;
  daysInMonth: number;
  /** Latest day any active account is loaded through. */
  asOfDay: number;
  /** Day every active account is loaded through. */
  completeThroughDay: number;
  daysLeft: number;
  historyMonths: number;
  confidence: "high" | "medium" | "low";
  accounts: PaceAccount[];
  spent: PaceSplit;
  projection: {
    value: number;
    low: number;
    high: number;
    /** Everyday spend still to come. */
    everyday: number;
    billsDue: number;
    oneoffsExpected: number;
    /** Smaller one-offs that most months still bring over the days left. */
    oneoffsUsual: number;
    /** 0 to 1: how much of the start's pace is carried into the rest of the month. */
    carry: number;
    /** Typical miss of this projection on earlier months, as a share of the month. */
    typicalError: number | null;
  };
  last: { month: string | null; byNow: PaceSplit; full: PaceSplit };
  usual: { months: number; byNow: PaceSplit; full: PaceSplit; average: number };
  pace: {
    /** Everyday spend against the usual and against last month, by now. */
    vsUsual: number | null;
    vsLast: number | null;
    status: PaceStatus;
    /** Earlier months that were lower by this point, out of how many. */
    rank: { below: number; of: number };
    /** Usual everyday spend over the days that are left. */
    usualRemaining: number;
  };
  bills: PaceBill[];
  oneoffs: { seen: PaceOneOff[]; expected: PaceWatch[]; possible: PaceWatch[] };
  categories: PaceCategory[];
  series: PaceSeries;
  fresh: { at: string; count: number; amount: number; top: { name: string; amount: number }[] } | null;
}

/* ── small helpers ────────────────────────────────────────────────────── */

const MAX_HISTORY = 24;
const RECENT = 12;
const RECENCY = 0.9;
const EVERYDAY = 0;
const BILL = 1;
const ONEOFF = 2;

const round2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function daysInMonthKey(key: string): number {
  return new Date(Date.UTC(parseInt(key.slice(0, 4), 10), parseInt(key.slice(5, 7), 10), 0)).getUTCDate();
}

export function shiftMonthKey(key: string, by: number): string {
  const d = new Date(Date.UTC(parseInt(key.slice(0, 4), 10), parseInt(key.slice(5, 7), 10) - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Months from `a` to `b`. Positive when `b` is later. */
function monthDiff(a: string, b: string): number {
  return (
    (parseInt(b.slice(0, 4), 10) - parseInt(a.slice(0, 4), 10)) * 12 +
    (parseInt(b.slice(5, 7), 10) - parseInt(a.slice(5, 7), 10))
  );
}

/** Quantile with weights, interpolated between neighbours. */
export function weightedQuantile(values: readonly number[], weights: readonly number[], q: number): number {
  const n = values.length;
  if (n === 0) return 0;
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  let total = 0;
  for (let i = 0; i < n; i++) total += weights[i] ?? 0;
  if (!(total > 0)) return 0;
  const target = q * total;
  let acc = 0;
  let prevValue = values[order[0]];
  let prevCenter = 0;
  for (let k = 0; k < n; k++) {
    const i = order[k];
    const center = acc + weights[i] / 2;
    if (center >= target) {
      if (k === 0) return values[i];
      const t = clamp((target - prevCenter) / (center - prevCenter), 0, 1);
      return prevValue + (values[i] - prevValue) * t;
    }
    prevValue = values[i];
    prevCenter = center;
    acc += weights[i];
  }
  return values[order[n - 1]];
}

function weightedMean(values: readonly number[], weights: readonly number[]): number {
  let t = 0;
  let w = 0;
  for (let i = 0; i < values.length; i++) {
    t += values[i] * weights[i];
    w += weights[i];
  }
  return w > 0 ? t / w : 0;
}

/** Bank descriptors arrive in one case. Mixed case is left as the user wrote it. */
function tidyName(name: string): string {
  const s = name.trim();
  if (!s || (s !== s.toLowerCase() && s !== s.toUpperCase())) return s;
  return s.toLowerCase().replace(/(^|[\s\-/&.*(])([a-z])/g, (_, lead: string, ch: string) => lead + ch.toUpperCase());
}

function emptySplit(): PaceSplit {
  return { total: 0, everyday: 0, bills: 0, oneoffs: 0 };
}

function roundSplit(s: PaceSplit): PaceSplit {
  return { total: round2(s.total), everyday: round2(s.everyday), bills: round2(s.bills), oneoffs: round2(s.oneoffs) };
}

interface Row {
  /** Month index: 0..H-1 is history, H is the month being read. */
  i: number;
  day: number;
  amount: number;
  leaf: string;
  category: string;
  subcategory: string;
  merchant: string;
  merchantKey: string;
  accountId: string;
  recurring: boolean;
  kind: PaceKind;
  comp: 0 | 1 | 2;
  date: string;
  importedAt: string | null;
}

interface BillModel {
  id: string;
  /** Month indexes it was paid in, over the months the model was built on. */
  paidIn: Set<number>;
  leaf: string;
  category: string;
  subcategory: string;
  name: string;
  amount: number;
  day: number;
  dayHigh: number;
  presence: number;
  accountId: string;
}

interface OneOffModel {
  leaf: string;
  category: string;
  subcategory: string;
  /** Usual size when it lands. */
  amount: number;
  /** Chance it lands in the month being read, before looking at the month. */
  prior: number;
  cadence: PaceCadence;
  last: string | null;
  /** Spread over the last twelve months. */
  monthly: number;
  /** Share of earlier one-offs that had landed by each day (index is the day). */
  landedBy: (day: number) => number;
}

/**
 * How much of an early pace carries into the rest of the month, chosen by
 * replaying earlier months at the same cut, and the misses that choice left.
 */
function tuneCarry(
  total: readonly number[],
  observed: readonly number[],
  billMiss: readonly number[],
  extrasLeft: readonly number[],
  H: number,
): { carry: number; errors: number[] } {
  const tests: { prior: number; rho: number; actual: number; bills: number }[] = [];
  for (let t = Math.max(3, H - RECENT); t < H; t++) {
    const lo = Math.max(0, t - RECENT);
    const rem: number[] = [];
    const obs: number[] = [];
    const w: number[] = [];
    const extras: number[] = [];
    for (let j = lo; j < t; j++) {
      rem.push(total[j] - observed[j]);
      obs.push(observed[j]);
      extras.push(extrasLeft[j]);
      w.push(RECENCY ** (t - 1 - j));
    }
    const prior = weightedQuantile(rem, w, 0.5);
    const base = weightedQuantile(obs, w, 0.5);
    tests.push({
      prior,
      rho: base > 0 ? clamp(observed[t] / base, 0.3, 3) : 1,
      actual: total[t] - observed[t],
      /** A bill that came twice, or not at all, is part of the miss. */
      bills: (billMiss[t] ?? 0) + extrasLeft[t] - Math.max(0, weightedQuantile(extras, w, 0.5)),
    });
  }
  const predict = (c: number, x: { prior: number; rho: number }) => Math.max(0, x.prior * (1 + c * (x.rho - 1)));
  let carry = 0.35;
  if (tests.length >= 4) {
    const grid = [0, 0.2, 0.4, 0.6, 0.8, 1];
    const loss = grid.map((c) => tests.reduce((s, x) => s + Math.abs(x.actual - predict(c, x)), 0));
    const best = Math.min(...loss);
    /** The most cautious setting that is as good as the best one. */
    carry = grid[loss.findIndex((l) => l <= best * 1.02 + 1e-9)];
  }
  return { carry, errors: tests.map((x) => x.actual - predict(carry, x) + x.bills) };
}

function gapLabel(gaps: readonly number[]): string {
  const lo = Math.min(...gaps);
  const hi = Math.max(...gaps);
  if (hi === 12 && lo === 12) return "Once a year";
  return lo === hi ? `Every ${lo} months` : `Every ${lo}-${hi} months`;
}

/* ── the engine ───────────────────────────────────────────────────────── */

export function buildMonthPace(input: PaceInput): MonthPace {
  const { month } = input;
  const D = daysInMonthKey(month);

  let first = month;
  for (const t of input.txns) {
    const k = t.date.slice(0, 7);
    if (k < first) first = k;
  }
  const H = Math.min(MAX_HISTORY, Math.max(0, monthDiff(first, month)));
  const start = shiftMonthKey(month, -H);
  const keyAt = (i: number) => shiftMonthKey(start, i);

  /* Rows of the window. A category that nets to a refund in a month is not a
     spend bar on the chart, so it is left out of that month here too. */
  let rows: Row[] = [];
  const net = new Map<string, number>();
  for (const t of input.txns) {
    const k = t.date.slice(0, 7);
    if (k < start || k > month) continue;
    if (!Number.isFinite(t.amount) || t.amount === 0) continue;
    const i = monthDiff(start, k);
    const category = t.category || "Uncategorized";
    const subcategory = t.subcategory || category;
    const merchant = (t.merchant || "").replace(/\s+/g, " ").trim();
    rows.push({
      i,
      day: clamp(parseInt(t.date.slice(8, 10), 10) || 1, 1, 31),
      amount: t.amount,
      leaf: `${category}\u0001${subcategory}`,
      category,
      subcategory,
      merchant,
      merchantKey: merchant.toLowerCase(),
      accountId: t.accountId,
      recurring: t.recurring,
      kind: t.kind,
      comp: EVERYDAY,
      date: t.date,
      importedAt: t.importedAt ?? null,
    });
    const nk = `${i}|${category}`;
    net.set(nk, (net.get(nk) ?? 0) + t.amount);
  }
  rows = rows.filter((r) => (net.get(`${r.i}|${r.category}`) ?? 0) > 0);

  const K = Math.min(RECENT, H);
  const recent = Array.from({ length: K }, (_, x) => H - K + x);
  const weights = recent.map((j) => RECENCY ** (H - 1 - j));

  /* ── accounts and the cut ──────────────────────────────────────────── */

  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(D).padStart(2, "0")}`;
  const accountName = new Map(input.accounts.map((a) => [a.id, a.name]));
  const through = new Map<string, number>();
  for (const a of input.accounts) {
    const c = a.coveredThrough;
    through.set(a.id, !c || c < monthStart ? 0 : c > monthEnd ? D : parseInt(c.slice(8, 10), 10));
  }
  const recentSpend = new Map<string, number>();
  const usualSpend = new Map<string, number>();
  for (const r of rows) {
    if (r.i === H) {
      through.set(r.accountId, Math.max(through.get(r.accountId) ?? 0, r.day));
      recentSpend.set(r.accountId, (recentSpend.get(r.accountId) ?? 0) + Math.abs(r.amount));
    } else {
      if (r.i >= H - 2) recentSpend.set(r.accountId, (recentSpend.get(r.accountId) ?? 0) + Math.abs(r.amount));
      if (r.i >= H - K) usualSpend.set(r.accountId, (usualSpend.get(r.accountId) ?? 0) + r.amount);
    }
  }
  const active = [...recentSpend.keys()].filter((id) => (recentSpend.get(id) ?? 0) > 0);
  const activeSet = new Set(active);
  const asOfDay = active.reduce((d, id) => Math.max(d, through.get(id) ?? 0), 0);
  const completeThroughDay = active.length > 0 ? active.reduce((d, id) => Math.min(d, through.get(id) ?? 0), D) : 0;
  const cutoff = (accountId: string) => (activeSet.has(accountId) ? (through.get(accountId) ?? 0) : asOfDay);
  /** Was this history row already on the books at the cut the month is read at? */
  const seenByNow = (r: Row) => {
    const c = cutoff(r.accountId);
    return c >= D || r.day <= c;
  };

  /* ── what a usual month looks like ─────────────────────────────────── */

  const monthTotals = new Array<number>(H + 1).fill(0);
  const leafTotals = new Map<string, number[]>();
  for (const r of rows) {
    monthTotals[r.i] += r.amount;
    let arr = leafTotals.get(r.leaf);
    if (!arr) leafTotals.set(r.leaf, (arr = new Array<number>(H + 1).fill(0)));
    arr[r.i] += r.amount;
  }
  const typicalTotal = K > 0 ? Math.max(0, median(recent.map((j) => monthTotals[j]))) : 0;

  /* A charge is a one-off when it is large for the month and large for its
     own subcategory. Rent is large for the month but usual for Rent. */
  const leafInfo = new Map<string, { firstIdx: number; baseline: number; tau: number; steady: boolean }>();
  for (const [leaf, totals] of leafTotals) {
    let firstIdx = H;
    for (let i = 0; i < H; i++) {
      if (totals[i] !== 0) {
        firstIdx = i;
        break;
      }
    }
    const window = totals.slice(Math.max(firstIdx, H - RECENT), H);
    let baseline = 0;
    let steady = false;
    if (window.length > 0) {
      const m = median(window);
      const spread = 1.4826 * mad(window);
      const lumpAt = Math.max(m + 3 * spread, 2.5 * m, m + 0.03 * typicalTotal);
      const calm = window.filter((v) => v <= lumpAt);
      baseline = Math.max(0, calm.length > 0 ? median(calm) : m);
      steady = window.filter((v) => v > 0).length / window.length >= 0.6;
    }
    leafInfo.set(leaf, {
      firstIdx,
      baseline,
      tau: typicalTotal > 0 ? Math.max(0.02 * typicalTotal, 1.5 * baseline) : Infinity,
      steady,
    });
  }
  for (const r of rows) {
    if (Math.abs(r.amount) >= (leafInfo.get(r.leaf)?.tau ?? Infinity)) r.comp = ONEOFF;
  }

  /* ── bills: the same payee, about the same amount, about the same day ── */

  const billModels = new Map<string, BillModel>();
  if (H >= 2) {
    const L = Math.min(6, H);
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      if (r.i >= H || r.i < H - L || r.comp === ONEOFF || r.amount <= 0 || !r.merchantKey) continue;
      const key = `${r.leaf}\u0002${r.merchantKey}`;
      const g = groups.get(key);
      if (g) g.push(r);
      else groups.set(key, [r]);
    }
    for (const [key, g] of groups) {
      const sums = new Map<number, number>();
      const counts = new Map<number, number>();
      const firstDay = new Map<number, number>();
      const lastDay = new Map<number, number>();
      let flagged = 0;
      let fixed = 0;
      const byAccount = new Map<string, number>();
      for (const r of g) {
        if (r.kind === "non-discretionary") fixed++;
        sums.set(r.i, (sums.get(r.i) ?? 0) + r.amount);
        counts.set(r.i, (counts.get(r.i) ?? 0) + 1);
        firstDay.set(r.i, Math.min(firstDay.get(r.i) ?? 99, r.day));
        lastDay.set(r.i, Math.max(lastDay.get(r.i) ?? 0, r.day));
        if (r.recurring) flagged++;
        byAccount.set(r.accountId, (byAccount.get(r.accountId) ?? 0) + 1);
      }
      const present = [...sums.keys()].sort((a, b) => a - b);
      const marked = flagged * 2 >= g.length;
      const inLast = (n: number) => present.filter((i) => i >= H - n).length;
      const regular = H >= 4 ? inLast(4) >= 3 : present.length === H;
      const flaggedRegular = marked && H >= 3 && inLast(3) >= 2;
      if (!regular && !flaggedRegular) continue;
      if (median(present.map((i) => counts.get(i)!)) > 2) continue;
      const amounts = present.map((i) => sums.get(i)!);
      const typical = median(amounts);
      if (!(typical >= Math.max(5, 0.002 * typicalTotal))) continue;
      /* A must-pay or a charge the user marked as recurring may move in amount
         and in day (utilities, rent paid a few days late). Anything else has
         to be the same amount on about the same day, like a subscription: a
         monthly dinner at the same place is not a bill. */
      const committed = marked || fixed * 2 >= g.length;
      const spread = (1.4826 * mad(amounts)) / typical;
      const range = (Math.max(...amounts) - Math.min(...amounts)) / typical;
      if (committed ? spread > (marked ? 0.6 : 0.35) : range > 0.06) continue;
      const firstDays = present.map((i) => firstDay.get(i)!);
      const daySpread = quantile(firstDays, 0.75) - quantile(firstDays, 0.25);
      if (!committed && daySpread > 6) continue;
      const head = g[g.length - 1];
      billModels.set(key, {
        id: key,
        paidIn: new Set(present),
        leaf: head.leaf,
        category: head.category,
        subcategory: head.subcategory,
        name: tidyName(head.merchant),
        amount: median(amounts.slice(-3)),
        day: Math.round(median(firstDays)),
        /** With no settled day, it is simply due until the month ends. */
        dayHigh: daySpread > 10 ? 31 : Math.round(quantile(present.map((i) => lastDay.get(i)!), 0.75)),
        presence: present.length / L,
        accountId: [...byAccount.entries()].sort((a, b) => b[1] - a[1])[0][0],
      });
    }
    for (const r of rows) {
      if (r.comp === EVERYDAY && r.amount > 0 && billModels.has(`${r.leaf}\u0002${r.merchantKey}`)) r.comp = BILL;
    }
  }

  /* ── every month, split three ways, in full and at the cut ─────────── */

  const zeros = () => new Array<number>(H + 1).fill(0);
  const full = [zeros(), zeros(), zeros()];
  const byNow = [zeros(), zeros(), zeros()];
  interface Track {
    full: number[][];
    byNow: number[][];
  }
  const track = (): Track => ({ full: [zeros(), zeros(), zeros()], byNow: [zeros(), zeros(), zeros()] });
  const cats = new Map<string, Track>();
  const leaves = new Map<string, Track>();
  /** Cumulative-by-day increments: [month][day], everyday and bills apart. */
  const dailyEveryday = Array.from({ length: H + 1 }, () => new Array<number>(32).fill(0));
  const dailyBills = Array.from({ length: H + 1 }, () => new Array<number>(32).fill(0));
  const currentRows: Row[] = [];
  for (const r of rows) {
    const seen = r.i === H || seenByNow(r);
    full[r.comp][r.i] += r.amount;
    if (seen) byNow[r.comp][r.i] += r.amount;
    let c = cats.get(r.category);
    if (!c) cats.set(r.category, (c = track()));
    c.full[r.comp][r.i] += r.amount;
    if (seen) c.byNow[r.comp][r.i] += r.amount;
    let l = leaves.get(r.leaf);
    if (!l) leaves.set(r.leaf, (l = track()));
    l.full[r.comp][r.i] += r.amount;
    if (seen) l.byNow[r.comp][r.i] += r.amount;
    if (r.comp === EVERYDAY) dailyEveryday[r.i][r.day] += r.amount;
    else if (r.comp === BILL) dailyBills[r.i][r.day] += r.amount;
    if (r.i === H) currentRows.push(r);
  }
  const splitAt = (src: number[][], i: number): PaceSplit => {
    const everyday = src[EVERYDAY][i] ?? 0;
    const bills = src[BILL][i] ?? 0;
    const oneoffs = src[ONEOFF][i] ?? 0;
    return { total: everyday + bills + oneoffs, everyday, bills, oneoffs };
  };
  const usualOf = (src: number[][]): PaceSplit => {
    if (K === 0) return emptySplit();
    const pick = (comp: number) => weightedQuantile(recent.map((j) => src[comp][j]), weights, 0.5);
    const everyday = pick(EVERYDAY);
    const bills = pick(BILL);
    const oneoffs = pick(ONEOFF);
    return { total: everyday + bills + oneoffs, everyday, bills, oneoffs };
  };
  const spent = splitAt(full, H);

  /* ── everyday spend still to come ──────────────────────────────────── */

  const everydayNow = spent.everyday;
  const remaining = recent.map((j) => full[EVERYDAY][j] - byNow[EVERYDAY][j]);
  const usualRemaining = K > 0 ? Math.max(0, weightedQuantile(remaining, weights, 0.5)) : 0;
  const usualEverydayByNow = K > 0 ? weightedQuantile(recent.map((j) => byNow[EVERYDAY][j]), weights, 0.5) : 0;
  /* How far the bills alone were off in each earlier month, read at the same
     cut with the same rule: paid by then, or still owed in full. */
  const billMiss = zeros();
  {
    const paidFull = new Map<string, number[]>();
    const paidNow = new Map<string, number[]>();
    for (const r of rows) {
      if (r.comp !== BILL || r.i >= H) continue;
      const key = `${r.leaf}\u0002${r.merchantKey}`;
      let f = paidFull.get(key);
      if (!f) paidFull.set(key, (f = zeros()));
      f[r.i] += r.amount;
      if (seenByNow(r)) {
        let n = paidNow.get(key);
        if (!n) paidNow.set(key, (n = zeros()));
        n[r.i] += r.amount;
      }
    }
    for (const b of billModels.values()) {
      const f = paidFull.get(b.id);
      if (!f) continue;
      const n = paidNow.get(b.id);
      const owed = b.amount * (b.presence >= 0.75 ? 1 : b.presence);
      for (let i = 0; i < H; i++) {
        const seen = n?.[i] ?? 0;
        billMiss[i] += f[i] - seen - (seen >= 0.6 * b.amount ? 0 : owed);
      }
    }
  }
  /* Smaller one-offs (a repair, a medical bill) turn up most months without
     any rhythm. What is usually still to come of those is set aside as one
     sum. The big ones (a school term, a holiday) are judged one by one. */
  const bigOneOff = 0.08 * typicalTotal;
  const isBig = (leaf: string, i: number) => (leaves.get(leaf)?.full[ONEOFF][i] ?? 0) >= bigOneOff;
  const extrasLeft = zeros();
  for (const r of rows) {
    if (r.comp !== ONEOFF || r.i >= H || seenByNow(r) || isBig(r.leaf, r.i)) continue;
    extrasLeft[r.i] += r.amount;
  }
  const oneoffsUsual =
    K > 0 && asOfDay < D ? Math.max(0, weightedQuantile(recent.map((j) => extrasLeft[j]), weights, 0.5)) : 0;
  const tuned = tuneCarry(full[EVERYDAY], byNow[EVERYDAY], billMiss, extrasLeft, H);
  const daysLeft = Math.max(0, D - asOfDay);
  let everydayAhead: number;
  let carry = tuned.carry;
  if (K === 0) {
    /** No history at all: the month's own run-rate is the only evidence. */
    carry = 1;
    everydayAhead = asOfDay > 0 ? (everydayNow / asOfDay) * daysLeft : 0;
  } else {
    const rho = asOfDay > 0 && usualEverydayByNow > 0 ? clamp(everydayNow / usualEverydayByNow, 0.3, 3) : 1;
    everydayAhead = Math.max(0, usualRemaining * (1 + carry * (rho - 1)));
  }
  if (asOfDay >= D) everydayAhead = 0;

  let lowAdj = -0.3 * everydayAhead;
  let highAdj = 0.3 * everydayAhead;
  if (tuned.errors.length >= 6) {
    /* Four months in five should land inside. With only a few replays that
       means reaching a little past the plain 10% and 90% marks. */
    const n = tuned.errors.length;
    const upper = Math.min(1, 0.9 + 0.6 / n);
    lowAdj = Math.min(0, quantile(tuned.errors, 1 - upper));
    highAdj = Math.max(0, quantile(tuned.errors, upper));
  }
  if (asOfDay >= D) lowAdj = highAdj = 0;
  const usualCore = usualOf(full).everyday + usualOf(full).bills;
  const typicalError =
    tuned.errors.length >= 6 && usualCore > 0 ? median(tuned.errors.map((e) => Math.abs(e))) / usualCore : null;

  /** Each subcategory's share of what is still to come, shrunk toward its own usual. */
  const leafAhead = new Map<string, number>();
  {
    let rawTotal = 0;
    const counts = new Map<string, number>();
    for (const r of currentRows) if (r.comp === EVERYDAY) counts.set(r.leaf, (counts.get(r.leaf) ?? 0) + 1);
    for (const [leaf, t] of leaves) {
      const info = leafInfo.get(leaf);
      const now = t.full[EVERYDAY][H];
      const own = recent.filter((j) => j >= (info?.firstIdx ?? H));
      let raw = 0;
      if (own.length === 0) {
        raw = asOfDay > 0 ? Math.max(0, (now / asOfDay) * daysLeft * 0.5) : 0;
      } else {
        const w = own.map((j) => RECENCY ** (H - 1 - j));
        const rem = own.map((j) => t.full[EVERYDAY][j] - t.byNow[EVERYDAY][j]);
        const obs = own.map((j) => t.byNow[EVERYDAY][j]);
        const prior = info?.steady ? weightedQuantile(rem, w, 0.5) : weightedMean(rem, w);
        const base = info?.steady ? weightedQuantile(obs, w, 0.5) : weightedMean(obs, w);
        const n = counts.get(leaf) ?? 0;
        const rho = asOfDay > 0 && base > 0 ? clamp(now / base, 0.25, 4) : 1;
        raw = Math.max(0, prior * (1 + carry * (n / (n + 4)) * (rho - 1)));
      }
      if (raw > 0) {
        leafAhead.set(leaf, raw);
        rawTotal += raw;
      }
    }
    const scale = rawTotal > 0 ? everydayAhead / rawTotal : 0;
    for (const [leaf, raw] of leafAhead) leafAhead.set(leaf, raw * scale);
  }

  /* ── bills this month ──────────────────────────────────────────────── */

  const paidByBill = new Map<string, number>();
  const paidDayByBill = new Map<string, number>();
  for (const r of currentRows) {
    if (r.comp !== BILL) continue;
    const key = `${r.leaf}\u0002${r.merchantKey}`;
    paidByBill.set(key, (paidByBill.get(key) ?? 0) + r.amount);
    paidDayByBill.set(key, Math.max(paidDayByBill.get(key) ?? 0, r.day));
  }
  const bills: PaceBill[] = [];
  for (const b of billModels.values()) {
    const paid = paidByBill.get(b.id) ?? 0;
    const cut = cutoff(b.accountId);
    let status: PaceBill["status"];
    let expected = 0;
    /* A month-end bill that skipped last month and shows up in the first days
       of this one is last month's, paid late. This month's is still to come. */
    const catchUp =
      paid >= 0.6 * b.amount &&
      paid < 1.6 * b.amount &&
      b.day >= 24 &&
      (paidDayByBill.get(b.id) ?? 99) <= 7 &&
      H >= 1 &&
      !b.paidIn.has(H - 1) &&
      cut < D;
    if (catchUp) {
      status = "due";
      expected = b.amount * 0.6;
    } else if (paid >= 0.6 * b.amount) status = "paid";
    else {
      const rest = Math.max(0, b.amount - paid);
      if (cut >= D) status = "missed";
      else if (b.dayHigh + 3 >= cut) {
        status = "due";
        expected = rest * (b.presence >= 0.75 ? 1 : b.presence);
      } else {
        status = "late";
        const late = cut - (b.dayHigh + 3);
        expected = rest * b.presence * (late <= 5 ? 0.7 : late <= 12 ? 0.4 : 0.15);
      }
    }
    bills.push({
      id: b.id,
      name: b.name,
      category: b.category,
      subcategory: b.subcategory,
      amount: round2(b.amount),
      paid: round2(paid),
      day: b.day,
      catchUp,
      status,
      expected: round2(expected),
    });
  }
  const order = { late: 0, due: 1, paid: 2, missed: 3 } as const;
  bills.sort((a, b) => order[a.status] - order[b.status] || (a.status === "due" ? a.day - b.day : b.amount - a.amount));
  const billsDue = bills.reduce((s, b) => s + b.expected, 0);

  /* ── one-offs: when they land, and whether one is due ──────────────── */

  const oneOffModels = new Map<string, OneOffModel>();
  const monthOfYear = parseInt(month.slice(5, 7), 10);
  for (const [leaf, t] of leaves) {
    const info = leafInfo.get(leaf);
    if (!info || info.firstIdx >= H) continue;
    if (leaf.endsWith("\u0001Uncategorized")) continue;
    const series = t.full[ONEOFF].map((v) => (v >= bigOneOff ? v : 0));
    let biggest = 0;
    for (let i = info.firstIdx; i < H; i++) biggest = Math.max(biggest, series[i]);
    if (!(biggest > 0)) continue;
    /* The rhythm is set by the big ones. A small extra charge between two
       school terms is not a term. */
    const hits: number[] = [];
    for (let i = info.firstIdx; i < H; i++) if (series[i] >= 0.3 * biggest) hits.push(i);
    const span = H - info.firstIdx;
    const rate = hits.length / (span + 1);
    const gaps = hits.slice(1).map((v, k) => v - hits[k]);
    const since = H - hits[hits.length - 1];
    const sizes = hits.map((i) => series[i]);

    let years = 0;
    const sameMonth: number[] = [];
    for (let i = H - 12; i >= info.firstIdx; i -= 12) {
      years++;
      if (series[i] >= 0.3 * biggest) sameMonth.push(series[i]);
    }
    const seasonal = years > 0 ? (sameMonth.length + rate) / (years + 1) : rate;

    const regular = gaps.length >= 2 && median(gaps) >= 2 && Math.max(...gaps) - Math.min(...gaps) <= 2;
    let prior = seasonal;
    let cadence: PaceCadence;
    if (regular) {
      const dist = since - median(gaps);
      const cycle = dist < -1 ? 0.04 : Math.abs(dist) <= 0.5 ? 0.8 : Math.abs(dist) <= 1.5 ? 0.4 : rate;
      prior = years > 0 ? 0.5 * seasonal + 0.5 * cycle : cycle;
      cadence = { type: "cycle", label: gapLabel(gaps) };
    } else if (years >= 2 && sameMonth.length >= 2) {
      cadence = { type: "seasonal", label: `Most years in ${monthLong(monthOfYear - 1)}` };
    } else if (gaps.length >= 3 && gaps.every((g) => g === 1)) {
      cadence = { type: "occasional", label: "Most months" };
    } else {
      const inYear = hits.filter((i) => i >= H - 12).length;
      cadence = {
        type: "occasional",
        label: inYear > 0 ? `${inYear} time${inYear === 1 ? "" : "s"} in the last year` : "Now and then",
      };
    }

    const landedDays: number[] = [];
    for (const r of rows) if (r.i < H && r.leaf === leaf && r.comp === ONEOFF && r.amount > 0) landedDays.push(r.day);
    const [category, subcategory] = leaf.split("\u0001");
    let lastYear = 0;
    for (let i = Math.max(info.firstIdx, H - 12); i < H; i++) lastYear += Math.max(0, series[i]);
    oneOffModels.set(leaf, {
      leaf,
      category,
      subcategory,
      amount: median(sameMonth.length > 0 ? sameMonth : sizes),
      prior: clamp(prior, 0, 0.95),
      cadence,
      last: keyAt(hits[hits.length - 1]),
      monthly: lastYear / Math.min(12, Math.max(1, span)),
      landedBy: (day) => (landedDays.filter((d) => d <= day).length + day / D) / (landedDays.length + 1),
    });
  }

  const seenOneOffLeaves = new Set<string>();
  const seenOneOffs: PaceOneOff[] = [];
  for (const r of currentRows) {
    if (r.comp !== ONEOFF) continue;
    if (r.amount > 0) seenOneOffLeaves.add(r.leaf);
    const model = oneOffModels.get(r.leaf);
    seenOneOffs.push({
      date: r.date,
      name: tidyName(r.merchant) || r.subcategory,
      category: r.category,
      subcategory: r.subcategory,
      amount: round2(r.amount),
      expected: !!model && model.prior >= 0.35,
      usual: model ? round2(model.amount) : null,
      cadence: model?.cadence ?? null,
      monthly: model ? round2((model.monthly * 11 + r.amount) / 12) : round2(r.amount / 12),
    });
  }
  seenOneOffs.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));

  const expectedOneOffs: PaceWatch[] = [];
  const possibleOneOffs: PaceWatch[] = [];
  if (asOfDay < D) {
    /* A term fee paid in instalments never shows as one big line. Once a leaf
       has already taken a real share of its big payment this month, it is not
       announced again as still to come. */
    const leafSoFar = new Map<string, number>();
    for (const r of currentRows) leafSoFar.set(r.leaf, (leafSoFar.get(r.leaf) ?? 0) + r.amount);
    for (const m of oneOffModels.values()) {
      if (seenOneOffLeaves.has(m.leaf)) continue;
      if ((leafSoFar.get(m.leaf) ?? 0) >= 0.3 * m.amount) continue;
      const landed = clamp(m.landedBy(asOfDay), 0, 1);
      const probability = (m.prior * (1 - landed)) / Math.max(1e-9, 1 - m.prior * landed);
      const item: PaceWatch = {
        category: m.category,
        subcategory: m.subcategory,
        amount: round2(m.amount),
        probability: Math.round(probability * 100) / 100,
        cadence: m.cadence,
        last: m.last,
      };
      if (probability >= 0.5) expectedOneOffs.push(item);
      else if (probability >= 0.15) possibleOneOffs.push(item);
    }
  }
  const byWeight = (a: PaceWatch, b: PaceWatch) => b.amount * b.probability - a.amount * a.probability;
  expectedOneOffs.sort(byWeight);
  possibleOneOffs.sort(byWeight);
  const oneoffsExpected = expectedOneOffs.reduce((s, w) => s + w.amount, 0);
  /* A large payment that is likely may still not come. That stretches the low
     end. One that is only possible is named on its own, outside the range. */
  const oneoffsDoubt = expectedOneOffs.reduce((s, w) => s + w.amount * (1 - w.probability), 0);

  /* ── the projection ────────────────────────────────────────────────── */

  const value = spent.total + everydayAhead + billsDue + oneoffsExpected + oneoffsUsual;
  const projection = {
    value: round2(value),
    low: round2(Math.max(spent.total, value + lowAdj - oneoffsDoubt)),
    high: round2(Math.max(value, value + highAdj)),
    everyday: round2(everydayAhead),
    billsDue: round2(billsDue),
    oneoffsExpected: round2(oneoffsExpected),
    oneoffsUsual: round2(oneoffsUsual),
    carry,
    typicalError: typicalError != null ? Math.round(typicalError * 1000) / 1000 : null,
  };

  /* ── pace of everyday spend ────────────────────────────────────────── */

  const statusOf = (now: number, history: readonly number[], usual: number): PaceStatus => {
    if (history.length < 3 || asOfDay === 0) return "normal";
    const delta = now - usual;
    if (Math.abs(delta) < Math.max(0.015 * typicalTotal, 0.12 * Math.abs(usual))) return "normal";
    const spread = Math.max(1.4826 * mad(history), 0.1 * Math.abs(usual), 0.004 * typicalTotal, 1e-9);
    const z = delta / spread;
    return z >= 2 ? "hot" : z >= 1 ? "warm" : z <= -1 ? "cool" : "normal";
  };
  const everydayHistory = recent.map((j) => byNow[EVERYDAY][j]);
  const lastByNow = H > 0 ? splitAt(byNow, H - 1) : emptySplit();
  const pace = {
    vsUsual: asOfDay > 0 && usualEverydayByNow > 0 ? everydayNow / usualEverydayByNow - 1 : null,
    vsLast: asOfDay > 0 && lastByNow.everyday > 0 ? everydayNow / lastByNow.everyday - 1 : null,
    status: statusOf(everydayNow, everydayHistory, usualEverydayByNow),
    rank: { below: everydayHistory.filter((v) => v < everydayNow).length, of: everydayHistory.length },
    usualRemaining: round2(usualRemaining),
  };

  /* ── categories ────────────────────────────────────────────────────── */

  const kindWeight = new Map<string, Map<PaceKind, number>>();
  const countByCat = new Map<string, number>();
  const topByCat = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (r.i < H - K) continue;
    let kw = kindWeight.get(r.category);
    if (!kw) kindWeight.set(r.category, (kw = new Map()));
    kw.set(r.kind, (kw.get(r.kind) ?? 0) + Math.abs(r.amount));
    if (r.i !== H) continue;
    countByCat.set(r.category, (countByCat.get(r.category) ?? 0) + 1);
    let top = topByCat.get(r.category);
    if (!top) topByCat.set(r.category, (top = new Map()));
    const name = r.merchant || r.subcategory;
    top.set(name, (top.get(name) ?? 0) + r.amount);
  }

  const categories: PaceCategory[] = [];
  for (const [name, t] of cats) {
    const now = splitAt(t.full, H);
    const everydayByNow = recent.map((j) => t.byNow[EVERYDAY][j]);
    const usualByNow = K > 0 ? weightedQuantile(everydayByNow, weights, 0.5) : 0;
    const usualMonth =
      K > 0 ? weightedQuantile(recent.map((j) => t.full[EVERYDAY][j] + t.full[BILL][j]), weights, 0.5) : 0;

    let ahead = 0;
    let oneoffYear = 0;
    let allYear = 0;
    let billYear = 0;
    let dominant: OneOffModel | null = null;
    let dominantWeight = 0;
    const drivers: PaceCategory["drivers"] = [];
    for (const [leaf, lt] of leaves) {
      if (!leaf.startsWith(`${name}\u0001`)) continue;
      ahead += leafAhead.get(leaf) ?? 0;
      const model = oneOffModels.get(leaf);
      if (model && model.monthly > dominantWeight) {
        dominant = model;
        dominantWeight = model.monthly;
      }
      const leafNow = lt.full[EVERYDAY][H];
      const leafUsual = K > 0 ? weightedQuantile(recent.map((j) => lt.byNow[EVERYDAY][j]), weights, 0.5) : 0;
      if (leafNow !== 0 || leafUsual !== 0) {
        drivers.push({ name: leaf.split("\u0001")[1], spent: round2(leafNow), usualByNow: round2(leafUsual) });
      }
    }
    for (const j of recent) {
      oneoffYear += Math.max(0, t.full[ONEOFF][j]);
      billYear += t.full[BILL][j];
      allYear += Math.max(0, t.full[EVERYDAY][j] + t.full[BILL][j] + t.full[ONEOFF][j]);
    }
    drivers.sort((a, b) => Math.abs(b.spent - b.usualByNow) - Math.abs(a.spent - a.usualByNow));

    let cadence: PaceCadence = { type: "everyday", label: "Everyday" };
    if (dominant && allYear > 0 && oneoffYear / allYear >= 0.4) cadence = dominant.cadence;
    else if (allYear > 0 && billYear / allYear >= 0.6) cadence = { type: "bills", label: "Monthly bills" };

    const billsAhead = bills.reduce((s, b) => s + (b.category === name ? b.expected : 0), 0);
    const oneoffsAhead = expectedOneOffs.reduce((s, w) => s + (w.category === name ? w.amount : 0), 0);
    const kinds = [...(kindWeight.get(name)?.entries() ?? [])].sort((a, b) => b[1] - a[1]);
    const top = [...(topByCat.get(name)?.entries() ?? [])]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([payee, amount]) => ({ name: tidyName(payee), amount: round2(amount) }));

    const row: PaceCategory = {
      name,
      color: input.colors?.[name] ?? "#64748B",
      kind: kinds[0]?.[0] ?? null,
      cadence,
      count: countByCat.get(name) ?? 0,
      spent: round2(now.total),
      everyday: round2(now.everyday),
      bills: round2(now.bills),
      oneoffs: round2(now.oneoffs),
      usualByNow: round2(usualByNow),
      usualCoreByNow: round2(
        K > 0 ? weightedQuantile(recent.map((j) => t.byNow[EVERYDAY][j] + t.byNow[BILL][j]), weights, 0.5) : 0,
      ),
      lastByNow: round2(H > 0 ? t.byNow[EVERYDAY][H - 1] : 0),
      delta: round2(now.everyday - usualByNow),
      status: statusOf(now.everyday, everydayByNow, usualByNow),
      projected: round2(now.total + ahead + billsAhead + oneoffsAhead),
      usualMonth: round2(usualMonth),
      lastMonth: round2(H > 0 ? splitAt(t.full, H - 1).total : 0),
      oneoffMonthly: round2(K > 0 ? oneoffYear / K : 0),
      ahead: round2(ahead),
      usualAhead: round2(
        K > 0 ? Math.max(0, weightedQuantile(recent.map((j) => t.full[EVERYDAY][j] - t.byNow[EVERYDAY][j]), weights, 0.5)) : 0,
      ),
      drivers: drivers.slice(0, 3),
      top,
    };
    const matters =
      row.spent !== 0 || row.projected > 0 || row.usualMonth >= 0.005 * typicalTotal || row.oneoffMonthly >= 0.005 * typicalTotal;
    if (matters) categories.push(row);
  }
  categories.sort((a, b) => Math.max(b.projected, b.usualMonth) - Math.max(a.projected, a.usualMonth));

  /* ── curves for the pace chart ─────────────────────────────────────── */

  const cumulative = (i: number, everydayOnly = false): number[] => {
    const at = (d: number) => dailyEveryday[i][d] + (everydayOnly ? 0 : dailyBills[i][d]);
    const out: number[] = [];
    let t = 0;
    for (let d = 1; d <= D; d++) {
      t += at(d);
      /** A longer month ends on this month's last day. */
      if (d === D) for (let x = D + 1; x <= 31; x++) t += at(x);
      out.push(t);
    }
    return out;
  };
  const curves = recent.map((j) => cumulative(j));
  const shapes = recent.map((j) => cumulative(j, true));
  const across = (set: number[][], q: number) =>
    Array.from({ length: D }, (_, d) => (K > 0 ? round2(weightedQuantile(set.map((c) => c[d]), weights, q)) : 0));
  const usualCurve = across(curves, 0.5);
  const shape = across(shapes, 0.5);
  const own = cumulative(H);
  const coreNow = spent.everyday + spent.bills;
  const shapeAt = (day: number) => (day <= 0 ? 0 : shape[Math.min(D, day) - 1]);
  const shapeSpan = shapeAt(D) - shapeAt(asOfDay);
  const dueBills = bills
    .filter((b) => b.expected > 0)
    .map((b) => ({ day: clamp(Math.max(b.day, asOfDay + 1), 1, D), amount: b.expected }));
  const path = (ahead: number): (number | null)[] =>
    Array.from({ length: D }, (_, idx) => {
      const day = idx + 1;
      if (day < asOfDay || asOfDay >= D) return day === D && asOfDay >= D ? round2(coreNow) : null;
      const share = shapeSpan > 0 ? (shapeAt(day) - shapeAt(asOfDay)) / shapeSpan : daysLeft > 0 ? (day - asOfDay) / daysLeft : 1;
      let t = coreNow + ahead * clamp(share, 0, 1);
      for (const b of dueBills) if (b.day <= day) t += b.amount;
      return round2(t);
    });
  const series: PaceSeries = {
    actual: own.map((v, idx) => (idx + 1 <= asOfDay ? round2(v) : null)),
    projected: path(everydayAhead),
    projectedLow: path(Math.max(0, everydayAhead + lowAdj)),
    projectedHigh: path(everydayAhead + highAdj),
    last: H > 0 ? cumulative(H - 1).map(round2) : new Array<number>(D).fill(0),
    usual: usualCurve,
    usualLow: across(curves, 0.25),
    usualHigh: across(curves, 0.75),
  };

  /* ── what the latest load added ────────────────────────────────────── */

  let fresh: MonthPace["fresh"] = null;
  const stamped = currentRows.filter((r) => r.importedAt);
  if (stamped.length > 0) {
    const latest = stamped.reduce((m, r) => (r.importedAt! > m ? r.importedAt! : m), "");
    const edge = Date.parse(latest) - 30 * 60_000;
    const batch = stamped.filter((r) => Date.parse(r.importedAt!) >= edge);
    if (batch.length < stamped.length) {
      fresh = {
        at: latest,
        count: batch.length,
        amount: round2(batch.reduce((s, r) => s + r.amount, 0)),
        top: [...batch]
          .sort((a, b) => b.amount - a.amount)
          .slice(0, 3)
          .map((r) => ({ name: tidyName(r.merchant) || r.subcategory, amount: round2(r.amount) })),
      };
    }
  }

  /* ── accounts ──────────────────────────────────────────────────────── */

  const usualAll = [...usualSpend.values()].reduce((s, v) => s + Math.max(0, v), 0);
  const pendingBy = new Map(input.accounts.map((a) => [a.id, a.pending ?? 0]));
  const accounts: PaceAccount[] = active
    .map((id) => {
      const day = through.get(id) ?? 0;
      return {
        id,
        name: accountName.get(id) ?? "Account",
        throughDay: day,
        status: (day === 0 ? "missing" : day < asOfDay - 3 ? "behind" : "current") as PaceAccount["status"],
        share: usualAll > 0 ? Math.round((Math.max(0, usualSpend.get(id) ?? 0) / usualAll) * 1000) / 1000 : 0,
        pending: day > 0 ? Math.max(0, pendingBy.get(id) ?? 0) : 0,
      };
    })
    .sort((a, b) => b.share - a.share);

  const usualFull = usualOf(full);
  return {
    month,
    daysInMonth: D,
    asOfDay,
    completeThroughDay,
    daysLeft,
    historyMonths: H,
    confidence: H >= 6 && tuned.errors.length >= 6 ? "high" : H >= 3 ? "medium" : "low",
    accounts,
    spent: roundSplit(spent),
    projection,
    last: {
      month: H > 0 ? keyAt(H - 1) : null,
      byNow: roundSplit(lastByNow),
      full: roundSplit(H > 0 ? splitAt(full, H - 1) : emptySplit()),
    },
    usual: {
      months: K,
      byNow: roundSplit(usualOf(byNow)),
      full: roundSplit(usualFull),
      average: round2(K > 0 ? recent.reduce((s, j) => s + monthTotals[j], 0) / K : 0),
    },
    pace,
    bills,
    oneoffs: { seen: seenOneOffs, expected: expectedOneOffs.slice(0, 4), possible: possibleOneOffs.slice(0, 4) },
    categories,
    series,
    fresh,
  };
}

/* ── the plan ─────────────────────────────────────────────────────────── */

export interface PacePlan {
  /** Where the month is meant to land. */
  goal: number;
  source: "target" | "usual";
  /** Already spent, plus bills and one-offs still expected. */
  committed: number;
  /** What is left for everyday spend. Negative when the goal is already passed. */
  room: number;
  daysLeft: number;
  /** Everyday spend per day that lands on the goal. Null when no days are left. */
  perDay: number | null;
  /** What those days usually cost, and what they cost at the current pace. */
  usualPerDay: number | null;
  pacePerDay: number | null;
  status: "ok" | "tight" | "over";
}

/**
 * Turns the projection into a daily figure. The goal is the user's own target
 * when one is set. Otherwise it is a usual month, plus this month's one-offs,
 * so a school term or a trip does not read as overspending on groceries.
 */
export function buildPacePlan(pace: MonthPace, target: number | null): PacePlan {
  const set = pace.projection.oneoffsExpected + pace.projection.oneoffsUsual;
  const usualGoal = pace.usual.full.everyday + pace.usual.full.bills + pace.spent.oneoffs + set;
  const goal = target != null && target > 0 ? target : usualGoal;
  const committed = pace.spent.total + pace.projection.billsDue + set;
  const room = goal - committed;
  const days = pace.daysLeft;
  const perDay = days > 0 ? room / days : null;
  const usualPerDay = days > 0 ? pace.pace.usualRemaining / days : null;
  const pacePerDay = days > 0 ? pace.projection.everyday / days : null;
  let status: PacePlan["status"] = "ok";
  if (room < 0) status = "over";
  else if (perDay != null && pacePerDay != null && perDay < pacePerDay * 0.97) status = "tight";
  return {
    goal: round2(goal),
    source: target != null && target > 0 ? "target" : "usual",
    committed: round2(committed),
    room: round2(room),
    daysLeft: days,
    perDay: perDay != null ? round2(perDay) : null,
    usualPerDay: usualPerDay != null ? round2(usualPerDay) : null,
    pacePerDay: pacePerDay != null ? round2(pacePerDay) : null,
    status,
  };
}

/* ── words ────────────────────────────────────────────────────────────── */

export function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

export function monthName(key: string | null, style: "long" | "short" = "long"): string {
  if (!key) return "";
  const m0 = parseInt(key.slice(5, 7), 10) - 1;
  return style === "long" ? monthLong(m0) : monthShort(m0);
}

export interface PaceVerdict {
  tone: "good" | "warn" | "info";
  /** Two or three words. */
  title: string;
  parts: NarrativePart[];
}

export interface PaceInsight {
  id: string;
  kind: "coverage" | "bill" | "pace" | "oneoff" | "watch" | "plan" | "fresh";
  tone: "warn" | "good" | "info";
  title: string;
  body: string;
  metric?: string;
  color?: string;
  /** Category whose transactions back the insight. */
  category?: string;
}

const KIND_RANK: Record<string, number> = { discretionary: 0, "semi-discretionary": 1, "non-discretionary": 2 };

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function describePace(
  pace: MonthPace,
  symbol: string,
  options: { target?: number | null } = {},
): { verdict: PaceVerdict; insights: PaceInsight[]; plan: PacePlan } {
  const money = (n: number) => compactMoney(n, symbol);
  const plan = buildPacePlan(pace, options.target ?? null);
  const name = monthName(pace.month);
  const lastName = monthName(pace.last.month);
  const day = ordinal(pace.asOfDay);
  const parts: NarrativePart[] = [];
  let title: string;
  let tone: PaceVerdict["tone"] = "info";

  const hot = pace.categories.filter((c) => c.status === "hot" || c.status === "warm");
  const cool = pace.categories.filter((c) => c.status === "cool");
  hot.sort((a, b) => b.delta - a.delta);
  cool.sort((a, b) => a.delta - b.delta);

  if (pace.asOfDay === 0) {
    title = "Not started";
    parts.push({ text: `Nothing is loaded for ${name} yet. A usual month runs ` });
    parts.push({ text: money(pace.usual.full.everyday + pace.usual.full.bills), tone: "strong" });
    parts.push({ text: pace.usual.full.bills > 0 ? `, ${money(pace.usual.full.bills)} of it bills.` : "." });
  } else if (pace.daysLeft === 0) {
    title = "Month closed";
    parts.push({ text: `${name} is fully loaded at ` });
    parts.push({ text: money(pace.spent.total), tone: "strong" });
    parts.push({ text: "." });
  } else {
    const { vsUsual, vsLast, status } = pace.pace;
    title = status === "hot" ? "Running hot" : status === "warm" ? "A little ahead" : status === "cool" ? "Running light" : "On pace";
    tone = status === "hot" || status === "warm" ? "warn" : "good";
    parts.push({ text: "Everyday spend is " });
    parts.push({ text: money(pace.spent.everyday), tone: "strong" });
    parts.push({ text: ` through the ${day}` });
    if (vsUsual != null) {
      parts.push({ text: ", " });
      if (Math.abs(vsUsual) < 0.03) parts.push({ text: "level with", tone: "strong" });
      else parts.push({ text: `${formatPct(vsUsual)} ${vsUsual > 0 ? "above" : "below"}`, tone: vsUsual > 0 ? "up" : "down" });
      parts.push({ text: ` your usual ${money(pace.usual.byNow.everyday)} by this day` });
    }
    if (vsLast != null && lastName) {
      parts.push({ text: " and " });
      if (Math.abs(vsLast) < 0.03) parts.push({ text: "level with", tone: "strong" });
      else parts.push({ text: `${formatPct(vsLast)} ${vsLast > 0 ? "above" : "below"}`, tone: vsLast > 0 ? "up" : "down" });
      parts.push({ text: ` ${lastName}` });
    }
    parts.push({ text: "." });
    const movers = (status === "cool" ? cool : hot).slice(0, 2);
    if (movers.length > 0 && status !== "normal") {
      parts.push({ text: " " });
      movers.forEach((c, i) => {
        if (i > 0) parts.push({ text: " and " });
        parts.push({ text: c.name, tone: "strong", color: c.color });
        parts.push({ text: ` (${c.delta > 0 ? "+" : "-"}${money(Math.abs(c.delta))})` });
      });
      parts.push({ text: movers.length > 1 ? " explain most of it." : " explains most of it." });
    }
  }

  const insights: PaceInsight[] = [];

  const missing = pace.accounts.filter((a) => a.status === "missing" && a.share >= 0.03);
  const behind = pace.accounts.filter((a) => a.status === "behind" && a.share >= 0.03);
  if (pace.asOfDay > 0 && missing.length > 0) {
    const share = missing.reduce((s, a) => s + a.share, 0);
    insights.push({
      id: "coverage-missing",
      kind: "coverage",
      tone: "warn",
      title: `${listNames(missing.map((a) => a.name))} not loaded for ${name}`,
      body: `It usually carries ${formatPct(share)} of your spend. Its part of the projection is a usual month until you load it.`,
      metric: formatPct(share),
    });
  }
  for (const a of behind.slice(0, 2)) {
    insights.push({
      id: `coverage-${a.id}`,
      kind: "coverage",
      tone: "info",
      title: `${a.name} is loaded through the ${ordinal(a.throughDay)}`,
      body: `The rest is loaded through the ${day}. Comparisons use each account's own day, so nothing is double counted.`,
    });
  }

  const pending = pace.accounts.reduce((s, a) => s + a.pending, 0);
  if (pending > 0 && pace.daysLeft > 0) {
    insights.push({
      id: "pending",
      kind: "coverage",
      tone: "info",
      title: `${pending} charge${pending === 1 ? " is" : "s are"} still pending`,
      body: "Not counted yet. A pending charge can change before it posts, so it is added, once, the next time you load the statement.",
    });
  }

  const late = pace.bills.filter((b) => b.status === "late");
  if (late.length > 0) {
    const sum = late.reduce((s, b) => s + b.amount - b.paid, 0);
    insights.push({
      id: "bills-late",
      kind: "bill",
      tone: "warn",
      title: late.length === 1 ? `${late[0].name} has not shown up` : `${late.length} bills have not shown up`,
      body:
        late.length === 1
          ? `Usually ${money(late[0].amount)} around the ${ordinal(late[0].day)}. Skipped, paid another way, or still to post.`
          : `${listNames(late.slice(0, 3).map((b) => b.name))}, ${money(sum)} in all. Skipped, paid another way, or still to post.`,
      metric: money(sum),
      category: late[0].category,
    });
  }

  const rankHot = [...hot].sort(
    (a, b) => (KIND_RANK[a.kind ?? ""] ?? 1) - (KIND_RANK[b.kind ?? ""] ?? 1) || b.delta - a.delta,
  );
  for (const c of rankHot.slice(0, 2)) {
    const driver = c.drivers.find((d) => d.spent - d.usualByNow > 0 && d.name !== c.name);
    const course = c.projected - c.oneoffs;
    const over = course - c.usualMonth;
    const saving = c.ahead - c.usualAhead;
    const canEase = c.kind !== "non-discretionary" && saving >= Math.max(1, 0.1 * c.usualAhead);
    insights.push({
      id: `hot-${c.name}`,
      kind: "pace",
      tone: "warn",
      title: `${c.name} is ${money(c.delta)} ahead of its usual pace`,
      body:
        `${money(c.everyday)} by the ${day} against a usual ${money(c.usualByNow)}` +
        (driver ? `, mostly ${driver.name}` : "") +
        "." +
        (over > 0 ? ` On course for ${money(course)}, ${money(over)} over a usual month.` : "") +
        (canEase ? ` Easing back to your usual pace from here saves about ${money(saving)}.` : ""),
      metric: `+${money(c.delta)}`,
      color: c.color,
      category: c.name,
    });
  }
  if (cool.length > 0 && pace.asOfDay > 0) {
    const c = cool[0];
    insights.push({
      id: `cool-${c.name}`,
      kind: "pace",
      tone: "good",
      title: `${c.name} is ${money(Math.abs(c.delta))} under its usual pace`,
      body: `${money(c.everyday)} by the ${day} against a usual ${money(c.usualByNow)}.`,
      metric: `-${money(Math.abs(c.delta))}`,
      color: c.color,
      category: c.name,
    });
  }

  for (const o of pace.oneoffs.seen.filter((x) => x.amount > 0).slice(0, 2)) {
    const spread = o.monthly != null && o.monthly > 0 ? ` Spread over a year it is about ${money(o.monthly)} a month.` : "";
    insights.push({
      id: `oneoff-${o.subcategory}-${o.date}`,
      kind: "oneoff",
      tone: "info",
      title: `${o.name}: ${money(o.amount)}, a one-off`,
      body:
        (o.expected && o.cadence
          ? `${o.subcategory} lands ${o.cadence.label.toLowerCase()}, so this was due.`
          : o.cadence
            ? `${o.subcategory} usually runs ${money(o.usual ?? 0)} when it lands (${o.cadence.label.toLowerCase()}).`
            : `Larger than anything ${o.subcategory} usually sees.`) +
        " It is counted once and kept out of the pace." +
        spread,
      metric: money(o.amount),
      category: o.category,
    });
  }

  for (const w of pace.oneoffs.expected.slice(0, 2)) {
    insights.push({
      id: `expected-${w.subcategory}`,
      kind: "watch",
      tone: "warn",
      title: `${w.subcategory} is likely this month: about ${money(w.amount)}`,
      body: `${w.cadence.label}${w.last ? `, last in ${monthName(w.last, "short")} ${w.last.slice(0, 4)}` : ""}. It is in the projection.`,
      metric: money(w.amount),
      category: w.category,
    });
  }
  for (const w of pace.oneoffs.possible.slice(0, 2)) {
    insights.push({
      id: `possible-${w.subcategory}`,
      kind: "watch",
      tone: "info",
      title: `${w.subcategory} could land: about ${money(w.amount)}`,
      body: `${w.cadence.label}${w.last ? `, last in ${monthName(w.last, "short")} ${w.last.slice(0, 4)}` : ""}. Roughly a ${formatPct(w.probability)} chance, so it is not in the projection.`,
      metric: formatPct(w.probability),
      category: w.category,
    });
  }

  const due = pace.bills.filter((b) => b.status === "due" && b.expected > 0);
  if (due.length > 0 && pace.daysLeft > 0) {
    const head = due
      .slice()
      .sort((a, b) => b.expected - a.expected)
      .slice(0, 3)
      .map((b) => `${b.name} ${money(b.expected)} around the ${ordinal(Math.max(b.day, pace.asOfDay + 1))}`);
    insights.push({
      id: "bills-due",
      kind: "bill",
      tone: "info",
      title: `${money(pace.projection.billsDue)} in bills still to come`,
      body: `${head.join(", ")}${due.length > 3 ? `, and ${due.length - 3} more` : ""}.`,
      metric: money(pace.projection.billsDue),
    });
  }

  if (pace.fresh && pace.fresh.count > 0) {
    insights.push({
      id: "fresh",
      kind: "fresh",
      tone: "info",
      title: `Your last load added ${pace.fresh.count} transaction${pace.fresh.count === 1 ? "" : "s"}`,
      body: `${money(pace.fresh.amount)} in all${pace.fresh.top[0] ? `, led by ${pace.fresh.top[0].name} (${money(pace.fresh.top[0].amount)})` : ""}. Everything loaded before is untouched.`,
      metric: `+${money(pace.fresh.amount)}`,
    });
  }

  return { verdict: { tone, title, parts }, insights, plan };
}
