/**
 * Period mosaic: one period's spend as a nested treemap, plus the history
 * each tile is judged against. Pure functions, no React, no I/O.
 */

import { compactMoney, formatPct, periodLabel, type Granularity } from "@/lib/analytics/spend-signals";
import { hexToOklch, oklchToHex } from "@/lib/category-palette";

export interface LargestCharge {
  payee: string;
  amount: number;
  date: string;
}

/** One leaf from the API: bucket key to [amount, count]. */
export interface LeafHistoryRow {
  category: string;
  subcategory: string;
  color: string;
  categoryColor: string;
  points: Record<string, [number, number]>;
  largest: LargestCharge | null;
}

export interface MosaicNode {
  id: string;
  category: string;
  /** Equals `category` when the node is a whole category. */
  subcategory: string;
  color: string;
  categoryColor: string;
  /** Aligned to `MosaicModel.keys`. The last value is the selected period. */
  values: number[];
  counts: number[];
  largest: LargestCharge | null;
}

export interface MosaicModel {
  granularity: Granularity;
  keys: string[];
  /** Leaves with spend in the selected period. */
  leaves: MosaicNode[];
  /** Every leaf seen in the history window, including ones that went quiet. */
  all: MosaicNode[];
  /** Every category seen in the history window, summed from all of its leaves. */
  categories: MosaicNode[];
  totals: number[];
  /** Share of the selected period already on the books, 0..1. 1 when complete. */
  progress: number;
}

/** How many prior periods make "your usual". */
export const MOSAIC_WINDOW: Record<Granularity, number> = { day: 28, month: 12, quarter: 4, year: 3 };
/** Periods back for the same point last cycle. Null when the previous period already is that. */
export const MOSAIC_CYCLE: Record<Granularity, number | null> = { day: 7, month: 12, quarter: 4, year: null };
const PER_YEAR: Record<Granularity, number> = { day: 365, month: 12, quarter: 4, year: 1 };
export const MOSAIC_UNIT: Record<Granularity, string> = { day: "day", month: "month", quarter: "quarter", year: "year" };

/** History periods to request before the selected one. */
export function mosaicLookback(g: Granularity): number {
  return Math.max(MOSAIC_WINDOW[g], MOSAIC_CYCLE[g] ?? 0) + 1;
}

export function bucketToPeriod(bucket: string, g: Granularity): string {
  if (g === "day" || g === "month") return bucket;
  const y = bucket.slice(0, 4);
  if (g === "year") return y;
  const m = parseInt(bucket.slice(5, 7), 10);
  return `${y}-Q${Math.ceil(m / 3)}`;
}

function sumInto(target: number[], add: readonly number[]): void {
  for (let i = 0; i < target.length; i++) target[i] += add[i] ?? 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function buildMosaicModel(input: {
  rows: LeafHistoryRow[];
  keys: string[];
  granularity: Granularity;
  hidden?: ReadonlySet<string>;
  progress?: number;
}): MosaicModel {
  const { rows, keys, granularity: g, hidden } = input;
  const at = new Map(keys.map((k, i) => [k, i]));
  const last = keys.length - 1;
  const leavesAll: MosaicNode[] = [];
  const cats = new Map<string, MosaicNode>();
  for (const row of rows) {
    if (hidden?.has(row.category)) continue;
    const values = new Array(keys.length).fill(0);
    const counts = new Array(keys.length).fill(0);
    for (const [bucket, [amount, count]] of Object.entries(row.points)) {
      const i = at.get(bucketToPeriod(bucket, g));
      if (i == null) continue;
      values[i] += amount;
      counts[i] += count;
    }
    const node: MosaicNode = {
      id: `${row.category}\u0001${row.subcategory}`,
      category: row.category,
      subcategory: row.subcategory,
      color: row.color,
      categoryColor: row.categoryColor,
      values: values.map(round2),
      counts,
      largest: row.largest,
    };
    leavesAll.push(node);
    let cat = cats.get(row.category);
    if (!cat) {
      cat = {
        id: row.category,
        category: row.category,
        subcategory: row.category,
        color: row.categoryColor,
        categoryColor: row.categoryColor,
        values: new Array(keys.length).fill(0),
        counts: new Array(keys.length).fill(0),
        largest: null,
      };
      cats.set(row.category, cat);
    }
    sumInto(cat.values, node.values);
    sumInto(cat.counts, node.counts);
    if (node.largest && (!cat.largest || node.largest.amount > cat.largest.amount)) cat.largest = node.largest;
  }
  const categories = Array.from(cats.values()).map((c) => ({ ...c, values: c.values.map(round2) }));
  const totals = new Array(keys.length).fill(0);
  for (const c of categories) sumInto(totals, c.values.map((v) => Math.max(0, v)));
  return {
    granularity: g,
    keys,
    leaves: leavesAll.filter((l) => (l.values[last] ?? 0) > 0),
    all: leavesAll,
    categories,
    totals: totals.map(round2),
    progress: input.progress ?? 1,
  };
}

/** Same shape from the chart series alone, used before the leaf history arrives. */
export function mosaicModelFromLayers(input: {
  keys: string[];
  granularity: Granularity;
  layers: { name: string; color: string; values: number[]; counts: number[] }[];
  /** Set when the layers are the subcategories of one category. */
  parent: string | null;
  parentColor?: string;
  progress?: number;
}): MosaicModel {
  const { keys, layers, parent } = input;
  const last = keys.length - 1;
  const leaves: MosaicNode[] = layers.map((l) => ({
    id: parent ? `${parent}\u0001${l.name}` : l.name,
    category: parent ?? l.name,
    subcategory: l.name,
    color: l.color,
    categoryColor: parent ? input.parentColor ?? l.color : l.color,
    values: l.values,
    counts: l.counts,
    largest: null,
  }));
  let categories = leaves.map((l) => ({ ...l, id: l.category }));
  if (parent) {
    const values = new Array(keys.length).fill(0);
    const counts = new Array(keys.length).fill(0);
    for (const l of leaves) {
      sumInto(values, l.values);
      sumInto(counts, l.counts);
    }
    categories = [
      {
        id: parent,
        category: parent,
        subcategory: parent,
        color: input.parentColor ?? leaves[0]?.color ?? "#64748B",
        categoryColor: input.parentColor ?? leaves[0]?.color ?? "#64748B",
        values: values.map(round2),
        counts,
        largest: null,
      },
    ];
  }
  const totals = new Array(keys.length).fill(0);
  for (const c of categories) sumInto(totals, c.values.map((v) => Math.max(0, v)));
  return {
    granularity: input.granularity,
    keys,
    leaves: leaves.filter((l) => (l.values[last] ?? 0) > 0),
    all: leaves,
    categories,
    totals: totals.map(round2),
    progress: input.progress ?? 1,
  };
}

/* ── statistics ───────────────────────────────────────────────────────── */

export type InsightTone = "up" | "down" | "flat" | "new" | "oneoff" | "early";

export interface NodeStats {
  amount: number;
  count: number;
  /** Amount scaled to a full period when the period is still running. */
  pace: number;
  share: number;
  prev: number | null;
  prevDelta: number | null;
  avg: number | null;
  avgDelta: number | null;
  cycle: number | null;
  cycleKey: string | null;
  cycleDelta: number | null;
  usualShare: number | null;
  shareShift: number | null;
  rank: number;
  rankOf: number;
  avgTicket: number | null;
  usualCount: number | null;
  record: string | null;
  /** Consecutive moves in one direction ending at this period. Positive is up. */
  streak: number;
  /** Yearly money at stake if this pace holds against the usual. */
  annualGap: number | null;
  /** Largest single charge as a share of the period. */
  largestShare: number | null;
  insight: { tone: InsightTone; text: string };
  spark: number[];
  sparkKeys: string[];
}

function deltaOf(now: number, base: number | null): number | null {
  if (base == null || !(base > 0)) return null;
  return (now - base) / base;
}

function lastIndex(model: MosaicModel): number {
  return model.keys.length - 1;
}

export function nodeStats(
  node: MosaicNode,
  peers: readonly MosaicNode[],
  model: MosaicModel,
  symbol: string,
): NodeStats {
  const g = model.granularity;
  const i = lastIndex(model);
  const unit = MOSAIC_UNIT[g];
  const amount = Math.max(0, node.values[i] ?? 0);
  const count = node.counts[i] ?? 0;
  const progress = Math.min(1, Math.max(0, model.progress));
  const running = progress < 1;
  const usable = !running || progress >= 0.25;
  const pace = running && usable ? amount / progress : amount;
  const total = model.totals[i] ?? 0;
  const share = total > 0 ? amount / total : 0;

  const W = MOSAIC_WINDOW[g];
  const priorFrom = Math.max(0, i - W);
  const prior = node.values.slice(priorFrom, i).map((v) => Math.max(0, v));
  const priorCounts = node.counts.slice(priorFrom, i);
  const priorTotals = model.totals.slice(priorFrom, i);
  const enoughHistory = prior.length >= Math.min(3, W);

  const prev = i >= 1 ? Math.max(0, node.values[i - 1] ?? 0) : null;
  const avg = enoughHistory ? prior.reduce((s, v) => s + v, 0) / prior.length : null;
  const cycleBack = MOSAIC_CYCLE[g];
  const cycleIndex = cycleBack != null ? i - cycleBack : -1;
  const cycle = cycleIndex >= 0 ? Math.max(0, node.values[cycleIndex] ?? 0) : null;

  const shares = prior
    .map((v, k) => (priorTotals[k] > 0 ? v / priorTotals[k] : null))
    .filter((v): v is number => v != null);
  const usualShare = shares.length >= 3 ? shares.reduce((s, v) => s + v, 0) / shares.length : null;

  const ranked = [...peers]
    .map((p) => Math.max(0, p.values[i] ?? 0))
    .filter((v) => v > 0)
    .sort((a, b) => b - a);
  const rank = Math.max(1, ranked.findIndex((v) => v <= amount) + 1);

  let record: string | null = null;
  if (!running && amount > 0 && i >= 3) {
    let higher = -1;
    let lower = -1;
    for (let k = i - 1; k >= 0; k--) {
      const v = Math.max(0, node.values[k] ?? 0);
      if (higher < 0 && v >= amount) higher = k;
      if (lower < 0 && v <= amount && v > 0) lower = k;
      if (higher >= 0 && lower >= 0) break;
    }
    if (higher < 0) record = `Highest in ${i + 1} ${unit}s on record here`;
    else if (i - higher >= 4) record = `Highest since ${periodLabel(model.keys[higher], "short")}`;
    else if (lower < 0 && prior.some((v) => v > 0)) record = `Lowest in ${i + 1} ${unit}s`;
    else if (lower >= 0 && i - lower >= 4) record = `Lowest since ${periodLabel(model.keys[lower], "short")}`;
  }

  let streak = 0;
  for (let k = i; k >= 1; k--) {
    const a = Math.max(0, node.values[k] ?? 0);
    const b = Math.max(0, node.values[k - 1] ?? 0);
    const dir = a > b * 1.02 ? 1 : a < b * 0.98 ? -1 : 0;
    if (dir === 0) break;
    if (streak === 0) streak = dir;
    else if (Math.sign(streak) === dir) streak += dir;
    else break;
  }

  const avgCount = priorCounts.length >= 3 ? priorCounts.reduce((s, v) => s + v, 0) / priorCounts.length : null;
  /** Periods in a row, ending now, on the same side of the usual by more than 10%. */
  let sustained = 0;
  if (avg != null && avg > 0 && usable) {
    const side = Math.sign(pace - avg);
    for (let k = i; k >= 0 && side !== 0; k--) {
      const v = k === i ? pace : Math.max(0, node.values[k] ?? 0);
      if (Math.sign(v - avg) !== side || Math.abs(v - avg) <= avg * 0.1) break;
      sustained += 1;
    }
  }
  const annualGap = avg != null && usable && sustained >= 2 ? (pace - avg) * PER_YEAR[g] : null;
  const largestShare = node.largest && amount > 0 ? Math.min(1, node.largest.amount / amount) : null;
  const sparkFrom = Math.max(0, i - Math.max(W, cycleBack ?? 0));

  const materiality = Math.max(20, total * 0.004);
  const money = (v: number) => compactMoney(Math.abs(v), symbol);
  let insight: NodeStats["insight"];
  if (running && !usable) {
    insight = { tone: "early", text: `Early in the ${unit}. ${money(amount)} so far, too soon to call a trend.` };
  } else if (avg != null && avg <= 0 && amount > 0) {
    insight = {
      tone: "new",
      text: `New this ${unit}. Nothing landed here in the prior ${prior.length} ${unit}s.`,
    };
  } else if (
    node.largest &&
    largestShare != null &&
    largestShare >= 0.6 &&
    amount > materiality &&
    (avg == null || pace > avg * 1.25)
  ) {
    insight = {
      tone: "oneoff",
      text: `One charge, ${node.largest.payee || "a single payment"} at ${money(node.largest.amount)}, is ${formatPct(largestShare)} of it. Read it as a one-off, not a trend.`,
    };
  } else if (avg != null && pace > avg * 1.15 && pace - avg > materiality) {
    const lead = `${running ? "On pace to run" : "Ran"} ${money(pace - avg)} above your usual ${unit}`;
    const ratio = avg > 0 && pace >= avg * 1.9 ? `, ${(pace / avg).toFixed(1)}x normal` : "";
    insight = {
      tone: "up",
      text:
        annualGap != null
          ? `${lead}${ratio}, the ${sustained === 2 ? "second" : `${sustained}th`} ${unit} running. Kept up for a year, that adds about ${money(annualGap)}.`
          : `${lead}${ratio}. A single spike so far. Watch whether it repeats next ${unit}.`,
    };
  } else if (avg != null && pace < avg * 0.85 && avg - pace > materiality) {
    insight = {
      tone: "down",
      text:
        annualGap != null
          ? `${money(avg - pace)} under your usual ${unit}, ${sustained} ${unit}s running. Holding this level frees about ${money(annualGap)} a year.`
          : `${money(avg - pace)} under your usual ${unit}. One ${unit} so far, not yet a trend.`,
    };
  } else if (avg != null) {
    const off = avg > 0 ? Math.abs(pace - avg) / avg : 0;
    insight = {
      tone: "flat",
      text: `Steady. Within ${formatPct(off)} of your ${prior.length}-${unit} average of ${money(avg)}.`,
    };
  } else {
    insight = { tone: "new", text: `Not enough history yet to compare this ${unit}.` };
  }

  return {
    amount,
    count,
    pace,
    share,
    prev,
    prevDelta: usable ? deltaOf(pace, prev) : null,
    avg,
    avgDelta: usable ? deltaOf(pace, avg) : null,
    cycle,
    cycleKey: cycleIndex >= 0 ? model.keys[cycleIndex] : null,
    cycleDelta: usable ? deltaOf(pace, cycle) : null,
    usualShare,
    shareShift: usualShare != null ? share - usualShare : null,
    rank,
    rankOf: ranked.length,
    avgTicket: count > 0 ? amount / count : null,
    usualCount: avgCount,
    record,
    streak,
    annualGap,
    largestShare,
    insight,
    spark: node.values.slice(sparkFrom, i + 1).map((v) => Math.max(0, v)),
    sparkKeys: model.keys.slice(sparkFrom, i + 1),
  };
}

export interface PeriodSummary {
  total: number;
  pace: number;
  prev: number | null;
  prevDelta: number | null;
  avg: number | null;
  avgDelta: number | null;
  cycle: number | null;
  cycleKey: string | null;
  cycleDelta: number | null;
}

export function periodSummary(model: MosaicModel): PeriodSummary {
  const node: MosaicNode = {
    id: "__total",
    category: "",
    subcategory: "",
    color: "",
    categoryColor: "",
    values: model.totals,
    counts: model.totals.map(() => 0),
    largest: null,
  };
  const s = nodeStats(node, [node], model, "");
  return {
    total: s.amount,
    pace: s.pace,
    prev: s.prev,
    prevDelta: s.prevDelta,
    avg: s.avg,
    avgDelta: s.avgDelta,
    cycle: s.cycle,
    cycleKey: s.cycleKey,
    cycleDelta: s.cycleDelta,
  };
}

export interface Mover {
  node: MosaicNode;
  gap: number;
}

/** Largest moves against the usual, among the given nodes. */
export function movers(nodes: readonly MosaicNode[], model: MosaicModel): { up: Mover | null; down: Mover | null } {
  const i = lastIndex(model);
  const W = MOSAIC_WINDOW[model.granularity];
  const progress = model.progress >= 0.25 ? Math.min(1, model.progress) : 0;
  if (progress === 0) return { up: null, down: null };
  let up: Mover | null = null;
  let down: Mover | null = null;
  for (const node of nodes) {
    const prior = node.values.slice(Math.max(0, i - W), i).map((v) => Math.max(0, v));
    if (prior.length < 3) continue;
    const avg = prior.reduce((s, v) => s + v, 0) / prior.length;
    const gap = Math.max(0, node.values[i] ?? 0) / progress - avg;
    if (!up || gap > up.gap) up = { node, gap };
    if (!down || gap < down.gap) down = { node, gap };
  }
  return { up: up && up.gap > 0 ? up : null, down: down && down.gap < 0 ? down : null };
}

/** The leaves that moved a category the most against their own usual. */
export function drivers(category: string, model: MosaicModel, rows: readonly MosaicNode[]): Mover[] {
  const i = lastIndex(model);
  const W = MOSAIC_WINDOW[model.granularity];
  const progress = model.progress >= 0.25 ? Math.min(1, model.progress) : 1;
  return rows
    .filter((r) => r.category === category)
    .map((node) => {
      const prior = node.values.slice(Math.max(0, i - W), i).map((v) => Math.max(0, v));
      const avg = prior.length ? prior.reduce((s, v) => s + v, 0) / prior.length : 0;
      return { node, gap: Math.max(0, node.values[i] ?? 0) / progress - avg };
    })
    .filter((m) => Math.abs(m.gap) >= 1)
    .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
    .slice(0, 3);
}

/* ── layout ───────────────────────────────────────────────────────────── */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MosaicTile {
  id: string;
  category: string;
  subcategory: string;
  color: string;
  categoryColor: string;
  amount: number;
  box: Rect;
  /** Leaves folded into this tile. One entry unless it is a "+N more" tile. */
  members: string[];
}

export interface MosaicGroup {
  id: string;
  category: string;
  color: string;
  amount: number;
  box: Rect;
  /** Room for the category header band. */
  header: boolean;
}

function worstRatio(areas: number[], side: number): number {
  const sum = areas.reduce((a, b) => a + b, 0);
  const max = Math.max(...areas);
  const min = Math.min(...areas);
  return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
}

/** Squarified treemap in pixel space. Weights must be sorted largest first. */
export function squarify(weights: readonly number[], frame: Rect): Rect[] {
  const total = weights.reduce((s, v) => s + Math.max(0, v), 0);
  const out: Rect[] = new Array(weights.length);
  if (!(total > 0) || frame.w <= 0 || frame.h <= 0) return out;
  const scale = (frame.w * frame.h) / total;
  const items = weights.map((v, i) => ({ i, area: Math.max(0, v) * scale })).filter((d) => d.area > 0);
  let { x, y, w, h } = frame;
  let at = 0;
  while (at < items.length) {
    const side = Math.min(w, h);
    const row = [items[at]];
    let best = worstRatio([items[at].area], side);
    for (let k = at + 1; k < items.length; k++) {
      const next = worstRatio(row.map((d) => d.area).concat(items[k].area), side);
      if (next > best) break;
      row.push(items[k]);
      best = next;
    }
    const rowArea = row.reduce((s, d) => s + d.area, 0);
    const isLast = at + row.length >= items.length;
    if (w >= h) {
      const thick = isLast ? w : rowArea / h;
      let oy = y;
      row.forEach((cell, k) => {
        const dh = k === row.length - 1 ? y + h - oy : cell.area / thick;
        out[cell.i] = { x, y: oy, w: thick, h: dh };
        oy += dh;
      });
      x += thick;
      w -= thick;
    } else {
      const thick = isLast ? h : rowArea / w;
      let ox = x;
      row.forEach((cell, k) => {
        const dw = k === row.length - 1 ? x + w - ox : cell.area / thick;
        out[cell.i] = { x: ox, y, w: dw, h: thick };
        ox += dw;
      });
      y += thick;
      h -= thick;
    }
    at += row.length;
  }
  return out;
}

function shrink(r: Rect, by: number): Rect {
  const p = Math.min(by, r.w / 3, r.h / 3);
  return { x: r.x + p, y: r.y + p, w: Math.max(0, r.w - p * 2), h: Math.max(0, r.h - p * 2) };
}

const HEADER_H = 28;
const MIN_TILE_AREA = 52 * 34;

/** Nested layout: category frames, then their leaves inside. Tiny leaves fold into one "more" tile. */
export function layoutMosaic(model: MosaicModel, width: number, height: number): { groups: MosaicGroup[]; tiles: MosaicTile[] } {
  const i = lastIndex(model);
  const byCat = new Map<string, MosaicNode[]>();
  for (const leaf of model.leaves) {
    const list = byCat.get(leaf.category) ?? [];
    list.push(leaf);
    byCat.set(leaf.category, list);
  }
  const cats = Array.from(byCat.entries())
    .map(([category, kids]) => {
      const sorted = [...kids].sort((a, b) => (b.values[i] ?? 0) - (a.values[i] ?? 0));
      return {
        category,
        kids: sorted,
        color: sorted[0]?.categoryColor ?? "#64748B",
        amount: sorted.reduce((s, k) => s + Math.max(0, k.values[i] ?? 0), 0),
      };
    })
    .filter((c) => c.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  const groups: MosaicGroup[] = [];
  const tiles: MosaicTile[] = [];
  const frames = squarify(
    cats.map((c) => c.amount),
    { x: 0, y: 0, w: width, h: height },
  );
  cats.forEach((cat, c) => {
    const frame = frames[c];
    if (!frame) return;
    const box = shrink(frame, 3);
    if (box.w < 6 || box.h < 6) return;
    const header = box.h >= 84 && box.w >= 132 && cat.kids.length > 1;
    groups.push({ id: cat.category, category: cat.category, color: cat.color, amount: cat.amount, box, header });
    const inner: Rect = header
      ? { x: box.x + 4, y: box.y + HEADER_H, w: box.w - 8, h: box.h - HEADER_H - 4 }
      : cat.kids.length > 1
        ? shrink(box, 4)
        : box;
    const area = inner.w * inner.h;
    const kept: MosaicNode[] = [];
    const folded: MosaicNode[] = [];
    for (const kid of cat.kids) {
      const kidArea = (Math.max(0, kid.values[i] ?? 0) / cat.amount) * area;
      if (kept.length > 0 && kidArea < MIN_TILE_AREA) folded.push(kid);
      else kept.push(kid);
    }
    if (folded.length === 1) {
      kept.push(folded[0]);
      folded.length = 0;
    }
    const entries: { node: MosaicNode | null; amount: number; members: MosaicNode[] }[] = kept.map((k) => ({
      node: k,
      amount: Math.max(0, k.values[i] ?? 0),
      members: [k],
    }));
    if (folded.length > 0) {
      entries.push({
        node: null,
        amount: folded.reduce((s, k) => s + Math.max(0, k.values[i] ?? 0), 0),
        members: folded,
      });
    }
    entries.sort((a, b) => b.amount - a.amount);
    const cells = squarify(
      entries.map((e) => e.amount),
      inner,
    );
    entries.forEach((entry, k) => {
      const cell = cells[k];
      if (!cell) return;
      const tileBox = entries.length > 1 ? shrink(cell, 1.5) : cell;
      if (tileBox.w < 2 || tileBox.h < 2) return;
      const node = entry.node;
      tiles.push({
        id: node ? node.id : `${cat.category}\u0001__more`,
        category: cat.category,
        subcategory: node ? node.subcategory : `${entry.members.length} more`,
        color: node ? node.color : cat.color,
        categoryColor: cat.color,
        amount: entry.amount,
        box: tileBox,
        members: entry.members.map((m) => m.id),
      });
    });
  });
  return { groups, tiles };
}

/* ── color ────────────────────────────────────────────────────────────── */

function hexToRgb(hex: string): [number, number, number] | null {
  const h = hex.replace("#", "").trim();
  if (h.length !== 6) return null;
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return null;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export interface TilePaint {
  top: string;
  bottom: string;
  glow: string;
  edge: string;
  ink: string;
  inkSoft: string;
  /** True when the tile is light enough to need dark text. */
  light: boolean;
}

const paintCache = new Map<string, TilePaint>();

/**
 * Jewel tones for tiles, built in OKLCH. Lightness is remapped into a band that
 * holds its text, keeping the order so subcategory nuances stay distinct.
 * Yellows and ambers stay bright with dark ink instead of turning muddy.
 */
export function tilePaint(hex: string): TilePaint {
  const hit = paintCache.get(hex);
  if (hit) return hit;
  const base = hexToOklch(hex);
  const warm = base.h >= 55 && base.h <= 118 && base.c > 0.08;
  const t = Math.min(1, Math.max(0, (base.l - 0.45) / 0.45));
  const L = warm ? 0.62 + t * 0.15 : 0.42 + t * 0.2;
  const C = Math.min(0.2, base.c * 1.02 + 0.006);
  const glowHex = oklchToHex({ l: Math.min(0.85, L + 0.1), c: C, h: base.h });
  const light = L > 0.64;
  const paint: TilePaint = {
    top: oklchToHex({ l: Math.min(0.9, L + 0.055), c: C * 1.04, h: base.h }),
    bottom: oklchToHex({ l: Math.max(0.2, L - 0.075), c: C * 0.96, h: (base.h + 6) % 360 }),
    glow: withAlpha(glowHex, 0.5),
    edge: oklchToHex({ l: Math.max(0.8, L + 0.2), c: C * 0.8, h: base.h }),
    ink: light ? "#17130b" : "#ffffff",
    inkSoft: light ? "rgba(23,19,11,0.66)" : "rgba(255,255,255,0.74)",
    light,
  };
  paintCache.set(hex, paint);
  return paint;
}

export function withAlpha(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}
