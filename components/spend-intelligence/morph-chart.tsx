"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  compactMoney,
  formatMoneyWhole,
  formatPct,
  trailingAllSpendMonthlyAverage,
  trailingMonthlyAverage,
  median,
  nextPeriodKey,
  periodLabel,
  rollingMean,
  visibleTotals,
  type Granularity,
  type SpendSeries,
  type Spike,
  type WindowRange,
} from "@/lib/analytics/spend-signals";
import { formatCurrencyInteger } from "@/lib/format";
import { placeHoverCard } from "@/lib/smart-tooltip-position";
import { EditionClue } from "@/components/edition/surfaces";
import { cn } from "@/lib/utils";
import {
  bandPath,
  buildGeometry,
  centerSample,
  computeFrame,
  createFrame,
  crestPath,
  niceTicks,
  sampleSmooth,
  type Geometry,
} from "./geometry";
import { useSprings } from "./use-spring";

export type ChartLayout = "stack" | "share" | "ridge";
export type ChartShape = "bars" | "flow";

export interface ChartGhost {
  /** Period index. Equals series length when it is the next period. */
  index: number;
  value: number;
  low: number;
  high: number;
}

export interface MorphChartProps {
  series: SpendSeries;
  /** Visible periods. */
  range: WindowRange;
  /** Window the headline figures describe. Drawn as a quiet band. */
  focus?: WindowRange | null;
  focusLabel?: string;
  layout: ChartLayout;
  shape: ChartShape;
  hidden: ReadonlySet<string>;
  /** Layer to hold at full strength while the rest recede. */
  emphasis?: string | null;
  currency: string;
  symbol: string;
  surface: "light" | "dark";
  showIncome: boolean;
  /** False when the layers are not total spend (a drill-down, a size filter), so income is no yardstick. */
  incomeComparable?: boolean;
  /** Household income is a fixed amount, so the green line is horizontal. */
  incomeFlat?: boolean;
  /** Right-click on the green income line. */
  onIncomeContextMenu?: (point: { x: number; y: number }) => void;
  showTrend: boolean;
  /** Spend target per period, in the series' own granularity. */
  target: number | null;
  onTargetChange?: (value: number) => void;
  spikes: Spike[];
  ghost: ChartGhost | null;
  /** Snap instead of animating (range is being dragged). */
  immediate?: boolean;
  /** Play the entrance on mount. */
  enter?: boolean;
  onSegmentClick?: (layer: string, periodKey: string) => void;
  /** Opens the period mosaic. Index is into `series.keys`. */
  /** Origin is the clicked column, as fractions of the chart box. */
  onPeriodClick?: (index: number, origin: { l: number; r: number; t: number; b: number }) => void;
  /** Click on the projected bar. */
  onGhostClick?: () => void;
  /** Day inside the projected month, shown on that axis tick only. */
  projectedDay?: number | null;
  onLayerHover?: (layer: string | null) => void;
  className?: string;
}

const PAD = { l: 48, r: 14, t: 16, b: 40 };
const SPEND_LINE = "var(--si-spend-line)";
const INCOME_LINE = "#34E6B0";
const TARGET_LINE = "#F2C94C";
const OVER = "#FF5A5A";

const ROLLING_WINDOW: Record<Granularity, number> = { day: 7, month: 12, quarter: 4, year: 1 };

/** A trailing mean still fills the open month from earlier months. Drop that point. */
function clipOpenMonth(mean: (number | null)[], lastComplete: number): (number | null)[] {
  if (lastComplete < mean.length) mean[mean.length - 1] = null;
  return mean;
}
const YOY_OFFSET: Record<Granularity, number> = { day: 7, month: 12, quarter: 4, year: 1 };

function hexToRgb(hex: string): [number, number, number] | null {
  const h = hex.replace("#", "");
  if (h.length !== 6) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function mixHex(hex: string, toward: number, amount: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const c = rgb.map((v) => Math.round(v + (toward - v) * amount));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Layer colors are tuned for dark. Deepen them a little on light surfaces. */
export function surfaceColor(color: string, surface: "light" | "dark"): string {
  return surface === "dark" ? color : mixHex(color, 0, 0.16);
}

function minorLabel(key: string, g: Granularity): string {
  if (g === "day") return String(parseInt(key.slice(8, 10), 10));
  if (g === "month") return periodLabel(key, "short").slice(0, 3);
  if (g === "quarter") return key.slice(5);
  return key;
}

/** Projected month only: 15-Dec. Other ticks stay as the month. */
function projectedMonthLabel(key: string, day: number): string {
  return `${String(day).padStart(2, "0")}-${periodLabel(key.slice(0, 7), "short").slice(0, 3)}`;
}

function groupLabel(key: string, g: Granularity): string | null {
  if (g === "year") return null;
  if (g === "day") return periodLabel(key.slice(0, 7), "short");
  return key.slice(0, 4);
}

function minorStride(g: Granularity, slotPx: number): number {
  const pick = (opts: number[], min: number) => opts.find((s) => slotPx * s >= min) ?? opts[opts.length - 1];
  if (g === "month") return pick([1, 2, 3, 6, 12], 28);
  if (g === "quarter") return pick([1, 2, 4], 24);
  if (g === "day") return pick([1, 2, 5, 10], 18);
  return pick([1, 2, 5], 34);
}

function showsMinor(key: string, g: Granularity, stride: number): boolean {
  if (g === "month") return stride < 12 && (parseInt(key.slice(5, 7), 10) - 1) % stride === 0;
  if (g === "quarter") return stride < 4 && (parseInt(key.slice(6), 10) - 1) % stride === 0;
  if (g === "day") {
    const d = parseInt(key.slice(8, 10), 10);
    return stride === 1 || d === 1 || (d % stride === 0 && d < 30);
  }
  return parseInt(key, 10) % stride === 0;
}

function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm >= 5 ? 5 : norm >= 2.5 ? 2.5 : norm >= 1 ? 1 : 0.5) * mag;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

interface HoverState {
  i: number;
  k: number | null;
  clientX: number;
  clientY: number;
  /** Set by the keyboard, so the tooltip anchors to the column. */
  keyboard?: boolean;
}

export function MorphChart({
  series,
  range,
  focus = null,
  focusLabel,
  layout,
  shape,
  hidden,
  emphasis = null,
  currency,
  symbol,
  surface,
  showIncome,
  incomeComparable = true,
  incomeFlat = false,
  onIncomeContextMenu,
  showTrend,
  target,
  onTargetChange,
  spikes,
  ghost,
  immediate = false,
  enter = true,
  onSegmentClick,
  onPeriodClick,
  onGhostClick,
  projectedDay = null,
  onLayerHover,
  className,
}: MorphChartProps) {
  const uid = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ w: 900, h: 420 });
  const [hover, setHover] = useState<HoverState | null>(null);
  const [axisHot, setAxisHot] = useState<number | null>(null);
  const [ghostHot, setGhostHot] = useState(false);
  const [dragYMax, setDragYMax] = useState<number | null>(null);
  const [incomeHot, setIncomeHot] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const w = Math.max(320, Math.floor(r.width));
      const h = Math.max(200, Math.floor(r.height));
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const n = series.keys.length;
  const g = series.granularity;
  const geom = useMemo(() => buildGeometry(series.values, n), [series, n]);

  /** Keep the previous geometry so a data refresh blends instead of jumping. */
  const [gs, setGs] = useState<{ geom: Geometry; prev: Geometry | null; gen: number }>({
    geom,
    prev: null,
    gen: 0,
  });
  if (gs.geom !== geom) {
    setGs({
      geom,
      prev: gs.geom.m === geom.m && gs.geom.layers === geom.layers ? gs.geom : null,
      gen: gs.gen + 1,
    });
  }

  const box = useMemo(
    () => ({
      x: PAD.l,
      y: PAD.t,
      w: Math.max(40, size.w - PAD.l - PAD.r),
      h: Math.max(40, size.h - PAD.t - PAD.b),
    }),
    [size.w, size.h],
  );
  const baseY = box.y + box.h;

  const totals = useMemo(() => visibleTotals(series, hidden), [series, hidden]);
  const filtered = hidden.size > 0;
  const lastComplete = series.partialLast ? n - 1 : n;

  const rollWin = ROLLING_WINDOW[g];
  const trend = useMemo(() => {
    const src: (number | null)[] = totals.map((t, i) => (i < lastComplete ? t : null));
    return clipOpenMonth(rollingMean(src, rollWin, Math.min(3, rollWin)), lastComplete);
  }, [totals, lastComplete, rollWin]);
  const incomeLine = useMemo(() => {
    if (incomeFlat) {
      const v = series.income.find((x) => x != null && x > 0);
      if (v == null) return series.income.map(() => null);
      return series.income.map(() => v);
    }
    const src = series.income.map((v, i) => (i < lastComplete ? v : null));
    return clipOpenMonth(rollingMean(src, rollWin, Math.min(3, rollWin)), lastComplete);
  }, [series.income, lastComplete, rollWin, incomeFlat]);
  const hasIncome = useMemo(() => incomeLine.some((v) => v != null), [incomeLine]);

  const incomeOn = showIncome && incomeComparable && hasIncome && !filtered && g !== "day";
  const trendOn = showTrend && g !== "year";
  const targetOn = target != null && target > 0 && g !== "day";
  const ghostOn = ghost != null && layout === "stack" && !filtered;
  const ghostExtends = ghostOn && ghost!.index >= n && range.to >= n;

  const d0 = range.from;
  const d1 = Math.max(range.from + 1, range.to) + (ghostExtends ? 1 : 0);
  const slotPx = box.w / (d1 - d0);
  const barGap = slotPx >= 48 ? slotPx * 0.3 : slotPx >= 14 ? Math.max(2, slotPx * 0.14) : 1;
  const barFrac = Math.min(Math.max(0.4, 1 - barGap / slotPx), 76 / slotPx, 0.96);
  const labelsOnTop = layout === "stack" && shape === "bars" && slotPx >= 34;

  const yTarget = useMemo(() => {
    let top = 0;
    for (let i = Math.max(0, range.from); i < Math.min(n, range.to); i++) {
      top = Math.max(top, totals[i]);
      if (incomeOn && incomeLine[i] != null) top = Math.max(top, incomeLine[i]!);
    }
    if (targetOn) top = Math.max(top, target! * 1.03);
    if (ghostOn && range.to >= n) top = Math.max(top, ghost!.high);
    return top > 0 ? top * (labelsOnTop ? 1.09 : 1.05) : 1;
  }, [range.from, range.to, n, totals, incomeOn, incomeLine, targetOn, target, ghostOn, ghost, labelsOnTop]);

  const layers = series.layers;
  const targets = useMemo(
    () => [
      d0,
      d1,
      dragYMax ?? yTarget,
      shape === "flow" ? 1 : 0,
      layout === "stack" ? 1 : 0,
      layout === "share" ? 1 : 0,
      layout === "ridge" ? 1 : 0,
      barFrac,
      1,
      gs.gen,
      ...layers.map((l) => (hidden.has(l.name) ? 0 : 1)),
    ],
    [d0, d1, dragYMax, yTarget, shape, layout, barFrac, gs.gen, layers, hidden],
  );
  const [initial] = useState(() => {
    const seed = [...targets];
    if (enter) seed[8] = 0;
    return seed;
  });
  const { values, rev } = useSprings(targets, { immediate, initial });

  const params = {
    d0: values[0],
    d1: Math.max(values[0] + 0.01, values[1]),
    yMax: values[2],
    shape: clamp01(values[3]),
    wStack: clamp01(values[4]),
    wShare: clamp01(values[5]),
    wRidge: clamp01(values[6]),
    barFrac: values[7],
    grow: clamp01(values[8]),
    mix: gs.gen === 0 ? 1 : clamp01(values[9] - (gs.gen - 1)),
    vis: values.slice(10),
  };

  const buffer = useMemo(() => createFrame(geom), [geom]);
  const drawn = useMemo(
    () => {
      const frame = computeFrame(geom, gs.prev, params, box, buffer);
      const paths = layers.map((_, k) => (params.vis[k] > 0.004 ? bandPath(frame, k) : ""));
      return { frame, paths, crest: crestPath(frame, baseY) };
    },
    // `rev` stands in for the spring values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rev, geom, gs.prev, box, buffer, layers, baseY],
  );
  const { frame } = drawn;

  const pxPer = box.w / (params.d1 - params.d0);
  const X = (u: number) => box.x + (u - params.d0) * pxPer;
  const Y = (v: number) => baseY - (v / Math.max(1e-6, params.yMax)) * box.h;
  const settled = params.grow >= 0.999;
  const stackOnly = params.wStack;
  const barsOnly = 1 - params.shape;

  const iFirst = Math.max(0, Math.floor(params.d0));
  const iLast = Math.min(n - 1, Math.ceil(params.d1) - 1);

  /* ── overlay lines ─────────────────────────────────────────────────── */

  const lines = useMemo(() => {
    const build = (vals: (number | null)[]) => {
      let a = vals.findIndex((v) => v != null);
      if (a < 0) return null;
      let b = a;
      for (let i = vals.length - 1; i >= a; i--) {
        if (vals[i] != null) {
          b = i;
          break;
        }
      }
      const dense = vals.map((v, i) => (v != null ? v : i < a ? vals[a]! : vals[b]!));
      for (let i = a + 1; i < b; i++) if (vals[i] == null) dense[i] = dense[i - 1];
      a = Math.max(a, 0);
      return { a, b, samples: sampleSmooth(dense, geom) };
    };
    return { trend: build(trend), income: build(incomeLine) };
  }, [trend, incomeLine, geom]);

  const linePath = (line: { a: number; b: number; samples: Float32Array } | null): string => {
    if (!line) return "";
    const half = (geom.stride - 1) / 2;
    const from = Math.max(line.a, iFirst - 1) * geom.stride + half;
    const to = Math.min(line.b, iLast + 1) * geom.stride + half;
    let d = "";
    for (let m = from; m <= to; m++) {
      const u = Math.floor(m / geom.stride) + (m % geom.stride) / (geom.stride - 1);
      d += `${d ? "L" : "M"}${r1(X(u))} ${r1(Y(line.samples[m]))}`;
    }
    return d;
  };

  /** Right-click target: screen pixels from the pointer to the green line. */
  const hitIncome = (clientX: number, clientY: number): boolean => {
    if (!incomeOn || !onIncomeContextMenu || !lines.income || layout !== "stack") return false;
    const svg = svgRef.current;
    const line = lines.income;
    if (!svg) return false;
    const rect = svg.getBoundingClientRect();
    const vbW = svg.viewBox.baseVal.width || rect.width;
    const vbH = svg.viewBox.baseVal.height || rect.height;
    if (!(rect.width > 0) || !(rect.height > 0) || !(vbW > 0) || !(vbH > 0)) return false;
    const sx = rect.width / vbW;
    const sy = rect.height / vbH;
    const half = (geom.stride - 1) / 2;
    const from = Math.max(line.a, iFirst - 1) * geom.stride + half;
    const to = Math.min(line.b, iLast + 1) * geom.stride + half;
    const limit = 18 * 18;
    for (let m = Math.round(from); m <= to; m++) {
      const u = Math.floor(m / geom.stride) + (m % geom.stride) / (geom.stride - 1);
      const dx = clientX - (rect.left + X(u) * sx);
      const dy = clientY - (rect.top + Y(line.samples[m]) * sy);
      if (dx * dx + dy * dy <= limit) return true;
    }
    return false;
  };

  /** Area between income and spend trend, split into surplus and deficit. */
  const ribbon = (() => {
    const t = lines.trend;
    const inc = lines.income;
    if (!t || !inc || !incomeOn || !trendOn) return { surplus: "", deficit: "" };
    const half = (geom.stride - 1) / 2;
    const a = Math.max(t.a, inc.a, iFirst - 1);
    const b = Math.min(t.b, inc.b, iLast + 1);
    if (b <= a) return { surplus: "", deficit: "" };
    const from = a * geom.stride + half;
    const to = b * geom.stride + half;
    let surplus = "";
    let deficit = "";
    for (let m = from; m < to; m++) {
      const u0 = Math.floor(m / geom.stride) + (m % geom.stride) / (geom.stride - 1);
      const u1 = Math.floor((m + 1) / geom.stride) + ((m + 1) % geom.stride) / (geom.stride - 1);
      if (u1 <= u0) continue;
      const x0 = r1(X(u0));
      const x1 = r1(X(u1));
      const quad = `M${x0} ${r1(Y(inc.samples[m]))}L${x1} ${r1(Y(inc.samples[m + 1]))}L${x1} ${r1(Y(t.samples[m + 1]))}L${x0} ${r1(Y(t.samples[m]))}Z`;
      if (inc.samples[m] + inc.samples[m + 1] >= t.samples[m] + t.samples[m + 1]) surplus += quad;
      else deficit += quad;
    }
    return { surplus, deficit };
  })();

  /* ── hover ─────────────────────────────────────────────────────────── */

  const locate = useCallback(
    (clientX: number, clientY: number): HoverState | null => {
      const svg = svgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      if (px < box.x || px > box.x + box.w || py < box.y - 6 || py > baseY + 4) return null;
      const u = params.d0 + (px - box.x) / pxPer;
      const i = Math.floor(u);
      if (i < 0 || i >= n) return null;
      const mi =
        params.shape > 0.5
          ? i * geom.stride + Math.round((u - i) * (geom.stride - 1))
          : centerSample(geom, i);
      let k: number | null = null;
      for (let layer = 0; layer < geom.layers; layer++) {
        if (params.vis[layer] < 0.5) continue;
        if (py >= frame.tops[layer][mi] - 0.5 && py <= frame.bots[layer][mi] + 0.5 && frame.bots[layer][mi] - frame.tops[layer][mi] > 0.4) {
          k = layer;
          break;
        }
      }
      return { i, k, clientX, clientY };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rev, box, baseY, pxPer, n, geom, frame],
  );

  const hoveredLayer = hover?.k != null ? layers[hover.k]?.name ?? null : null;
  const lastHoverLayer = useRef<string | null>(null);
  useEffect(() => {
    if (lastHoverLayer.current === hoveredLayer) return;
    lastHoverLayer.current = hoveredLayer;
    onLayerHover?.(hoveredLayer);
  }, [hoveredLayer, onLayerHover]);

  const onPointerMove = (e: ReactPointerEvent<SVGRectElement>) => {
    const next = locate(e.clientX, e.clientY);
    setHover((prev) =>
      prev && next && prev.i === next.i && prev.k === next.k && Math.abs(prev.clientY - next.clientY) < 6
        ? prev
        : next,
    );
    const hot = hitIncome(e.clientX, e.clientY);
    setIncomeHot((prev) => (prev === hot ? prev : hot));
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const lo = Math.max(0, range.from);
      const hi = Math.min(n - 1, range.to - 1);
      const cur = hover?.i ?? (e.key === "ArrowLeft" ? hi + 1 : lo - 1);
      const i = Math.min(hi, Math.max(lo, cur + (e.key === "ArrowLeft" ? -1 : 1)));
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return;
      setHover({ i, k: null, clientX: rect.left + X(i + 0.5), clientY: rect.top + box.y + 40, keyboard: true });
    } else if (e.key === "Escape" && hover) {
      setHover(null);
    }
  };

  /* ── target drag ───────────────────────────────────────────────────── */

  const dragTarget = (e: ReactPointerEvent<SVGGElement>) => {
    if (!onTargetChange) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const scale = dragYMax ?? params.yMax;
    const raw = ((baseY - (e.clientY - rect.top)) / box.h) * scale;
    const step = niceStep(scale / 160);
    const snapped = Math.round(raw / step) * step;
    onTargetChange(Math.min(scale * 0.985, Math.max(step, snapped)));
  };

  /* ── derived overlays ──────────────────────────────────────────────── */

  const stackTicks = niceTicks(params.yMax / 1.05, size.h < 320 ? 3 : 4).filter((v) => v <= params.yMax);
  const stride = minorStride(g, pxPer);
  const keyAt = (i: number) => (i < n ? series.keys[i] : nextPeriodKey(series.keys[n - 1]));
  const labelLast = Math.min(ghostExtends ? n : n - 1, Math.ceil(params.d1) - 1);
  const tickLast = Math.max(iLast, g === "month" && ghostOn && projectedDay != null && ghost!.index <= labelLast ? ghost!.index : iLast);

  const groups: { label: string; x0: number; x1: number; startsAt: number }[] = [];
  for (let i = iFirst; i <= labelLast; i++) {
    const label = groupLabel(keyAt(i), g);
    if (label == null) break;
    const lastGroup = groups[groups.length - 1];
    if (lastGroup && lastGroup.label === label) lastGroup.x1 = X(i + 1);
    else groups.push({ label, x0: X(i), x1: X(i + 1), startsAt: i });
  }

  const spikeMarks = useMemo(() => {
    const seen = new Map<number, number>();
    return spikes
      .filter((s) => s.index >= range.from && s.index < range.to && !hidden.has(s.name))
      .slice(0, 14)
      .map((s) => {
        const slot = seen.get(s.index) ?? 0;
        seen.set(s.index, slot + 1);
        return { spike: s, slot };
      });
  }, [spikes, range.from, range.to, hidden]);

  const hoverX = hover
    ? { l: frame.xs[hover.i * geom.stride], r: frame.xs[hover.i * geom.stride + geom.stride - 1] }
    : null;
  const column = screenColumn(svgRef.current, hoverX, hover?.clientX ?? 0);
  const hoverSeg =
    hover && hover.k != null
      ? {
          top: frame.tops[hover.k][centerSample(geom, hover.i)],
          bot: frame.bots[hover.k][centerSample(geom, hover.i)],
        }
      : null;

  const bg = "var(--app-canvas-via)";
  const tickFont = 10;

  /** Column under the hovered axis period, from the bar itself when it is wide enough. */
  const columnOf = (i: number) => {
    const bl = frame.xs[i * geom.stride];
    const br = frame.xs[i * geom.stride + geom.stride - 1];
    if (bl != null && br != null && br - bl >= 6) return { l: bl, r: br };
    const inset = (X(i + 1) - X(i)) * 0.16;
    return { l: X(i) + inset, r: X(i + 1) - inset };
  };
  const axisCol = axisHot != null && axisHot < n && !hover ? columnOf(axisHot) : null;
  const axisCrest = axisHot != null && axisHot < n ? frame.crest[centerSample(geom, axisHot)] ?? box.y : box.y;

  return (
    <div
      ref={wrapRef}
      className={cn(
        "si-chart relative min-h-0 w-full outline-none focus-visible:ring-1 focus-visible:ring-[#0BC18D]/40",
        className,
      )}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        if (!hitIncome(e.clientX, e.clientY)) return;
        e.preventDefault();
        setHover(null);
        onIncomeContextMenu?.({ x: e.clientX, y: e.clientY });
      }}
      onBlur={() => setHover((h) => (h?.keyboard ? null : h))}
      role="group"
      aria-label="Spend over time. Use the left and right arrow keys to step through periods."
    >
      <svg
        ref={svgRef}
        width={size.w}
        height={size.h}
        viewBox={`0 0 ${size.w} ${size.h}`}
        className="absolute inset-0 block select-none"
        role="img"
        aria-label={`Spend by ${g}, ${layout} view`}
      >
        <defs>
          {layers.map((l, k) => {
            const c = surfaceColor(l.color, surface);
            return (
              <linearGradient key={l.name} id={`si-${uid}-g${k}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={mixHex(c, 255, surface === "dark" ? 0.2 : 0.08)} />
                <stop offset="100%" stopColor={c} stopOpacity={0.94} />
              </linearGradient>
            );
          })}
          <linearGradient id={`si-${uid}-beam`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--chart-label)", stopOpacity: 0 }} />
            <stop offset="70%" style={{ stopColor: "var(--chart-label)", stopOpacity: 0.07 }} />
            <stop offset="100%" style={{ stopColor: "var(--chart-label)", stopOpacity: 0.16 }} />
          </linearGradient>
          <clipPath id={`si-${uid}-plot`}>
            <rect x={box.x} y={0} width={box.w} height={baseY + 0.5} />
          </clipPath>
          <clipPath id={`si-${uid}-over`}>
            <rect x={box.x} y={0} width={box.w} height={Math.max(0, targetOn ? Y(target!) : 0)} />
          </clipPath>
          <pattern id={`si-${uid}-hatch`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill={OVER} fillOpacity="0.2" />
            <line x1="0" y1="0" x2="0" y2="5" stroke={OVER} strokeWidth="2" strokeOpacity="0.85" />
          </pattern>
          <pattern id={`si-${uid}-partial`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke={bg} strokeWidth="3" />
          </pattern>
          <linearGradient id={`si-${uid}-ghost`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--foreground)" stopOpacity="0.12" />
            <stop offset="100%" stopColor="var(--foreground)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Focus window band */}
        {focus && focusLabel && (focus.from > range.from || focus.to < range.to) && focus.to > focus.from ? (
          <g clipPath={`url(#si-${uid}-plot)`} opacity={settled ? 1 : 0} style={{ transition: "opacity .3s" }}>
            <rect
              x={X(focus.from)}
              y={box.y - 8}
              width={Math.max(0, X(focus.to) - X(focus.from))}
              height={box.h + 8}
              fill="var(--foreground)"
              fillOpacity={0.028}
            />
            <line x1={X(focus.from)} x2={X(focus.to)} y1={box.y - 8} y2={box.y - 8} stroke="#0BC18D" strokeOpacity={0.55} />
            <text
              x={Math.max(box.x + 4, X(focus.from) + 5)}
              y={box.y + 3}
              className="si-mono"
              style={{ fontSize: 8.5, letterSpacing: "0.14em", fill: "#0BC18D", fillOpacity: 0.9 }}
            >
              {focusLabel.toUpperCase()}
            </text>
          </g>
        ) : null}

        {/* Gridlines */}
        <g opacity={stackOnly}>
          {stackTicks.map((v, idx) => (
            <g key={`st-${idx}`}>
              <line
                x1={box.x}
                x2={box.x + box.w}
                y1={Y(v)}
                y2={Y(v)}
                stroke="var(--chart-grid)"
                strokeDasharray={v === 0 ? undefined : "2 5"}
              />
              <text x={box.x - 8} y={Y(v) + 3.5} textAnchor="end" className="fill-chart-axis" style={{ fontSize: tickFont, fontWeight: 500 }}>
                {compactMoney(v, symbol)}
              </text>
            </g>
          ))}
        </g>
        <g opacity={params.wShare}>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={`sh-${f}`}>
              <line
                x1={box.x}
                x2={box.x + box.w}
                y1={baseY - f * box.h}
                y2={baseY - f * box.h}
                stroke="var(--chart-grid)"
                strokeDasharray={f === 0 ? undefined : "2 5"}
              />
              <text x={box.x - 8} y={baseY - f * box.h + 3.5} textAnchor="end" className="fill-chart-axis" style={{ fontSize: tickFont, fontWeight: 500 }}>
                {Math.round(f * 100)}%
              </text>
            </g>
          ))}
        </g>
        <g opacity={params.wRidge}>
          {layers.map((l, k) =>
            params.vis[k] > 0.5 ? (
              <line key={`rb-${l.name}`} x1={box.x} x2={box.x + box.w} y1={frame.rowBase[k]} y2={frame.rowBase[k]} stroke="var(--chart-grid)" />
            ) : null,
          )}
        </g>

        {/* Projection ghost, under the layers so a partial period sits on top of it */}
        {ghostOn && ghost!.index >= iFirst - 1 ? (
          <g opacity={stackOnly * (settled ? 1 : 0)} style={{ transition: "opacity .4s" }}>
            {(() => {
              const gi = ghost!.index;
              const gap = (1 - params.barFrac) / 2;
              const x0 = X(gi + gap);
              const x1 = X(gi + 1 - gap);
              const cx = (x0 + x1) / 2;
              const yv = Y(ghost!.value);
              return (
                <>
                  <rect
                    x={x0}
                    y={yv}
                    width={Math.max(1, x1 - x0)}
                    height={Math.max(0, baseY - yv)}
                    fill={`url(#si-${uid}-ghost)`}
                    stroke="var(--foreground)"
                    strokeOpacity={ghostHot ? 0.95 : 0.5}
                    strokeWidth={ghostHot ? 1.4 : 1}
                    strokeDasharray="3 3"
                    rx={2}
                    style={{ transition: "stroke-opacity .18s" }}
                  />
                  {ghostHot ? (
                    <rect x={x0} y={yv} width={Math.max(1, x1 - x0)} height={Math.max(0, baseY - yv)} fill="var(--foreground)" fillOpacity={0.07} rx={2} />
                  ) : null}
                  <line x1={cx} x2={cx} y1={Y(ghost!.high)} y2={Y(ghost!.low)} stroke="var(--foreground)" strokeOpacity={0.45} />
                  <line x1={cx - 3} x2={cx + 3} y1={Y(ghost!.high)} y2={Y(ghost!.high)} stroke="var(--foreground)" strokeOpacity={0.45} />
                  <line x1={cx - 3} x2={cx + 3} y1={Y(ghost!.low)} y2={Y(ghost!.low)} stroke="var(--foreground)" strokeOpacity={0.45} />
                  <text
                    x={Math.min(cx, box.x + box.w - 30)}
                    y={Y(ghost!.high) - 16}
                    textAnchor="middle"
                    className="si-mono"
                    style={{ fontSize: 8, letterSpacing: "0.14em", fill: "var(--chart-axis)" }}
                  >
                    {onGhostClick ? (ghostHot ? "OPEN PACE ›" : "PROJECTED ›") : "PROJECTED"}
                  </text>
                  <text
                    x={Math.min(cx, box.x + box.w - 30)}
                    y={Y(ghost!.high) - 5}
                    textAnchor="middle"
                    style={{ fontSize: 10.5, fontWeight: 700, fill: "var(--chart-label)" }}
                  >
                    {compactMoney(ghost!.value, symbol)}
                  </text>
                </>
              );
            })()}
          </g>
        ) : null}

        {/* Layers */}
        <g clipPath={`url(#si-${uid}-plot)`}>
          {layers.map((l, k) =>
            drawn.paths[k] ? (
              <path
                key={l.name}
                d={drawn.paths[k]}
                fill={`url(#si-${uid}-g${k})`}
                opacity={emphasis && emphasis !== l.name ? 0.14 : 1}
                style={{ transition: "opacity .22s ease" }}
              />
            ) : null,
          )}

          {/* Partial last period reads as unfinished */}
          {series.partialLast && n - 1 >= iFirst && n - 1 <= iLast ? (
            <rect
              x={frame.xs[(n - 1) * geom.stride] - 0.5}
              y={box.y - 10}
              width={Math.max(0, frame.xs[(n - 1) * geom.stride + geom.stride - 1] - frame.xs[(n - 1) * geom.stride] + 1)}
              height={box.h + 10}
              fill={`url(#si-${uid}-partial)`}
              opacity={0.55}
              pointerEvents="none"
            />
          ) : null}

          {/* Spend above target */}
          {targetOn ? (
            <path d={drawn.crest} fill={`url(#si-${uid}-hatch)`} clipPath={`url(#si-${uid}-over)`} opacity={stackOnly} pointerEvents="none" />
          ) : null}

          {/* Income against spend */}
          <g opacity={stackOnly * (settled ? 1 : 0)} style={{ transition: "opacity .35s" }} pointerEvents="none">
            {ribbon.surplus ? <path d={ribbon.surplus} fill={INCOME_LINE} fillOpacity={0.16} /> : null}
            {ribbon.deficit ? <path d={ribbon.deficit} fill={OVER} fillOpacity={0.2} /> : null}
            {incomeOn && lines.income ? (
              <>
                <path d={linePath(lines.income)} fill="none" stroke={bg} strokeWidth={4.5} strokeOpacity={0.7} strokeLinejoin="round" />
                <path d={linePath(lines.income)} fill="none" stroke={INCOME_LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </>
            ) : null}
            {trendOn && lines.trend ? (
              <>
                <path d={linePath(lines.trend)} fill="none" stroke={bg} strokeWidth={4.5} strokeOpacity={0.7} strokeLinejoin="round" />
                <path d={linePath(lines.trend)} fill="none" stroke={SPEND_LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </>
            ) : null}
          </g>

          {/* Spotlight on the hovered period */}
          {hover && hoverX ? (
            <g pointerEvents="none">
              <rect x={box.x} y={0} width={Math.max(0, hoverX.l - 1 - box.x)} height={baseY} fill={bg} fillOpacity={0.5} />
              <rect x={hoverX.r + 1} y={0} width={Math.max(0, box.x + box.w - hoverX.r - 1)} height={baseY} fill={bg} fillOpacity={0.5} />
              {hoverSeg && hoverSeg.bot - hoverSeg.top > 1 ? (
                <rect
                  x={hoverX.l - 1}
                  y={hoverSeg.top - 1}
                  width={hoverX.r - hoverX.l + 2}
                  height={hoverSeg.bot - hoverSeg.top + 2}
                  fill="white"
                  fillOpacity={0.1}
                  stroke={surface === "dark" ? "white" : "black"}
                  strokeOpacity={0.9}
                  strokeWidth={1.25}
                  rx={2}
                />
              ) : null}
            </g>
          ) : null}

          {/* Spotlight on the axis period about to open as a mosaic */}
          {axisCol ? (
            <g pointerEvents="none" key={`axis-spot-${axisHot}`} className="si-axis-spot">
              <rect x={box.x} y={0} width={Math.max(0, axisCol.l - 3 - box.x)} height={baseY} fill={bg} fillOpacity={0.58} />
              <rect x={axisCol.r + 3} y={0} width={Math.max(0, box.x + box.w - axisCol.r - 3)} height={baseY} fill={bg} fillOpacity={0.58} />
              <rect
                className="si-axis-beam"
                x={axisCol.l - 3}
                y={box.y}
                width={axisCol.r - axisCol.l + 6}
                height={Math.max(0, baseY - box.y)}
                rx={7}
                fill={`url(#si-${uid}-beam)`}
              />
              <rect x={axisCol.l - 3} y={baseY - 1.25} width={axisCol.r - axisCol.l + 6} height={2.5} rx={1.25} style={{ fill: "var(--chart-label)" }} />
            </g>
          ) : null}
        </g>

        {axisCol ? (
          <text
            key={`axis-cue-${axisHot}`}
            className="si-axis-cue"
            pointerEvents="none"
            x={Math.min(box.x + box.w - 44, Math.max(box.x + 44, (axisCol.l + axisCol.r) / 2))}
            y={Math.max(box.y + 10, axisCrest - (labelsOnTop ? 22 : 10))}
            textAnchor="middle"
            style={{
              fontSize: 9.5,
              fontWeight: 650,
              letterSpacing: "0.08em",
              fill: "var(--chart-label)",
              paintOrder: "stroke",
              stroke: bg,
              strokeWidth: 4,
              strokeLinejoin: "round",
              textTransform: "uppercase",
            }}
          >
            Explore ↗
          </text>
        ) : null}

        {/* Bar totals and segment values */}
        {labelsOnTop && settled ? (
          <g opacity={stackOnly * barsOnly} pointerEvents="none">
            {Array.from({ length: Math.max(0, iLast - iFirst + 1) }, (_, idx) => iFirst + idx).map((i) => {
              if (i < range.from || i >= range.to || !(totals[i] > 0)) return null;
              const mi = centerSample(geom, i);
              const cx = frame.xs[mi];
              const wide = frame.xs[i * geom.stride + geom.stride - 1] - frame.xs[i * geom.stride];
              return (
                <g key={`tl-${i}`}>
                  <text
                    x={cx}
                    y={frame.crest[mi] - 5}
                    textAnchor="middle"
                    style={{
                      fontSize: slotPx >= 46 ? 10.5 : 9,
                      fontWeight: 700,
                      fill: "var(--chart-label)",
                      fontVariantNumeric: "tabular-nums",
                      paintOrder: "stroke",
                      stroke: bg,
                      strokeWidth: 3,
                      strokeLinejoin: "round",
                    }}
                  >
                    {compactMoney(totals[i], symbol)}
                  </text>
                  {wide >= 44
                    ? layers.map((l, k) => {
                        const h = frame.bots[k][mi] - frame.tops[k][mi];
                        if (h < 15 || params.vis[k] < 0.99) return null;
                        return (
                          <text
                            key={l.name}
                            x={cx}
                            y={frame.tops[k][mi] + h / 2 + 3.5}
                            textAnchor="middle"
                            style={{ fontSize: 9.5, fontWeight: 600, fill: "rgba(255,255,255,0.94)", fontVariantNumeric: "tabular-nums", textShadow: "0 1px 2px rgba(0,0,0,0.45)" }}
                          >
                            {compactMoney(series.values[k][i], symbol)}
                          </text>
                        );
                      })
                    : null}
                </g>
              );
            })}
          </g>
        ) : null}

        {/* Ridge row labels */}
        <g opacity={params.wRidge} pointerEvents="none">
          {layers.map((l, k) => {
            if (params.vis[k] < 0.5 || frame.rowH[k] < 13) return null;
            let sum = 0;
            for (let i = range.from; i < Math.min(n, range.to); i++) sum += series.values[k][i];
            const avg = sum / Math.max(1, Math.min(n, range.to) - range.from);
            const y = frame.rowBase[k] - frame.rowH[k] + 11;
            return (
              <text key={`rl-${l.name}`} x={box.x + 6} y={y} style={{ fontSize: 10, paintOrder: "stroke", stroke: bg, strokeWidth: 3, strokeLinejoin: "round" }}>
                <tspan style={{ fontWeight: 700, fill: surfaceColor(l.color, surface) }}>{l.name}</tspan>
                <tspan dx={6} style={{ fontWeight: 500, fill: "var(--chart-axis)", fontVariantNumeric: "tabular-nums" }}>
                  {compactMoney(avg, symbol)} avg
                </tspan>
              </text>
            );
          })}
        </g>

        {/* Target line */}
        {targetOn ? (
          <g
            opacity={stackOnly}
            style={{ cursor: onTargetChange ? "ns-resize" : "default", touchAction: "none" }}
            onPointerDown={(e) => {
              if (!onTargetChange) return;
              (e.currentTarget as SVGGElement).setPointerCapture(e.pointerId);
              setDragYMax(params.yMax);
              setHover(null);
            }}
            onPointerMove={(e) => {
              if (dragYMax != null) dragTarget(e);
            }}
            onPointerUp={(e) => {
              (e.currentTarget as SVGGElement).releasePointerCapture(e.pointerId);
              setDragYMax(null);
            }}
            onPointerCancel={() => setDragYMax(null)}
          >
            <line x1={box.x} x2={box.x + box.w} y1={Y(target!)} y2={Y(target!)} stroke="transparent" strokeWidth={16} />
            <line x1={box.x} x2={box.x + box.w} y1={Y(target!)} y2={Y(target!)} stroke={bg} strokeWidth={3.5} strokeOpacity={0.6} />
            <line x1={box.x} x2={box.x + box.w} y1={Y(target!)} y2={Y(target!)} stroke={TARGET_LINE} strokeWidth={1.5} strokeDasharray="6 4" />
            <g transform={`translate(${box.x + box.w - 4}, ${Y(target!)})`}>
              <rect x={-88} y={-9} width={88} height={18} rx={9} fill={TARGET_LINE} />
              <text x={-44} y={3.5} textAnchor="middle" style={{ fontSize: 9.5, fontWeight: 800, fill: "#1a1405", letterSpacing: "0.04em", fontVariantNumeric: "tabular-nums" }}>
                TARGET {compactMoney(target!, symbol)}
              </text>
            </g>
          </g>
        ) : null}

        {/* X axis. Year bands sit under the period hits. */}
        <g pointerEvents="none">
          {groups.map((grp, gi) => {
            const x0 = Math.max(box.x, grp.x0);
            const x1 = Math.min(box.x + box.w, grp.x1);
            const y = g === "month" && stride >= 12 ? baseY + 28 : g === "quarter" && stride >= 4 ? baseY + 28 : baseY + 30;
            return (
              <g key={`grp-${grp.label}-${grp.startsAt}`}>
                {gi > 0 && grp.x0 > box.x + 1 && grp.x0 < box.x + box.w - 1 ? (
                  <line x1={grp.x0} x2={grp.x0} y1={baseY + 3} y2={baseY + 34} stroke="var(--chart-border)" />
                ) : null}
                {x1 - x0 >= 30 ? (
                  <text x={(x0 + x1) / 2} y={y} textAnchor="middle" className="si-mono" style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.1em", fill: "var(--chart-label-muted)" }}>
                    {grp.label}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
        <g>
          {Array.from({ length: Math.max(0, tickLast - iFirst + 1) }, (_, idx) => iFirst + idx).map((i) => {
            const key = keyAt(i);
            const x0 = X(i);
            const x1 = X(i + 1);
            if (x1 < box.x - 1 || x0 > box.x + box.w + 1) return null;
            const live = i < n;
            const projected = g === "month" && ghostOn && projectedDay != null && i === ghost!.index;
            const show = showsMinor(key, g, stride);
            const hot = axisHot === i;
            const traced = hover?.i === i;
            if (!show && !hot && !traced && !projected) {
              if (!live || !onPeriodClick) return null;
            }
            const dim = !live || (series.partialLast && i === n - 1);
            const labelOn = (show || traced || projected) && !(hot && onPeriodClick);
            return (
              <g
                key={`xl-${i}`}
                className={live && onPeriodClick ? "si-axis-hit" : undefined}
                style={{ cursor: live && onPeriodClick ? "pointer" : "default" }}
                onPointerEnter={() => {
                  if (!live || !onPeriodClick) return;
                  setHover(null);
                  setAxisHot(i);
                }}
                onPointerLeave={() => setAxisHot((cur) => (cur === i ? null : cur))}
                onClick={() => {
                  if (!live || !onPeriodClick) return;
                  const col = columnOf(i);
                  const crest = frame.crest[centerSample(geom, i)] ?? box.y;
                  setAxisHot(null);
                  onPeriodClick(i, {
                    l: col.l / size.w,
                    r: col.r / size.w,
                    t: Math.min(crest, baseY - 8) / size.h,
                    b: baseY / size.h,
                  });
                }}
              >
                <rect x={x0} y={baseY + 1} width={Math.max(1, x1 - x0)} height={Math.max(22, size.h - baseY - 2)} fill="transparent" />
                {labelOn ? (
                  <text
                    x={(Math.max(x0, box.x) + Math.min(x1, box.x + box.w)) / 2}
                    y={baseY + 16}
                    textAnchor="middle"
                    className="si-axis-tick"
                    style={{ fillOpacity: dim ? 0.6 : 1 }}
                  >
                    {projected ? projectedMonthLabel(key, projectedDay!) : minorLabel(key, g)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
        {axisHot != null && axisHot < n && onPeriodClick ? (() => {
          const label = g === "month" && ghostOn && projectedDay != null && axisHot === ghost!.index
            ? projectedMonthLabel(keyAt(axisHot), projectedDay)
            : periodLabel(series.keys[axisHot], "short");
          const pw = label.length * 6.2 + 36;
          const col = columnOf(axisHot);
          const mid = (col.l + col.r) / 2;
          const cx = Math.min(box.x + box.w - pw / 2, Math.max(box.x + pw / 2 - 8, mid));
          const left = cx - pw / 2;
          const top = baseY + 6;
          return (
            <g key={`axis-pill-${axisHot}`} pointerEvents="none" className="si-axis-pill">
              <path d={`M${mid - 4.5},${top + 0.5} L${mid},${top - 3.5} L${mid + 4.5},${top + 0.5} Z`} style={{ fill: "var(--chart-label)" }} />
              <rect
                x={left}
                y={top}
                width={pw}
                height={21}
                rx={10.5}
                style={{ fill: "var(--chart-label)", filter: "drop-shadow(0 6px 14px rgba(0,0,0,0.28))" }}
              />
              <g style={{ fill: bg }}>
                <rect x={left + 9} y={top + 5.5} width={4.6} height={10} rx={1.3} />
                <rect x={left + 14.8} y={top + 5.5} width={4.6} height={4.4} rx={1.2} />
                <rect x={left + 14.8} y={top + 11.1} width={4.6} height={4.4} rx={1.2} />
              </g>
              <text
                x={left + 25}
                y={top + 14.6}
                style={{ fontSize: 10.5, fontWeight: 650, letterSpacing: "0.01em", fill: bg, fontVariantNumeric: "tabular-nums" }}
              >
                {label}
              </text>
            </g>
          );
        })() : null}

        {/* Pointer surface */}
        <rect
          x={box.x}
          y={0}
          width={box.w}
          height={baseY + 4}
          fill="transparent"
          style={{ cursor: incomeHot ? "context-menu" : hover?.k != null ? "pointer" : "crosshair" }}
          onPointerMove={onPointerMove}
          onPointerLeave={() => {
            setHover(null);
            setIncomeHot(false);
          }}
          onClick={(e) => {
            const at = locate(e.clientX, e.clientY);
            if (at && at.k != null) onSegmentClick?.(layers[at.k].name, series.keys[at.i]);
          }}
        />

        {/* The projected bar opens the month in progress */}
        {ghostOn && onGhostClick && settled && layout === "stack" && ghost!.index >= iFirst - 1 ? (() => {
          const gi = ghost!.index;
          const gap = (1 - params.barFrac) / 2;
          const x0 = X(gi + gap) - 4;
          const x1 = X(gi + 1 - gap) + 4;
          const top = Math.max(0, Y(ghost!.high) - 30);
          const bottom = gi < n ? Math.min(baseY, Y(totals[gi] ?? 0) - 2) : baseY;
          if (bottom - top < 6) return null;
          return (
            <rect
              x={x0}
              y={top}
              width={Math.max(8, x1 - x0)}
              height={bottom - top}
              fill="transparent"
              role="button"
              tabIndex={0}
              aria-label="Open the month in progress"
              style={{ cursor: "pointer", outline: "none" }}
              onPointerEnter={() => {
                setGhostHot(true);
                setHover(null);
              }}
              onPointerLeave={() => setGhostHot(false)}
              onFocus={() => setGhostHot(true)}
              onBlur={() => setGhostHot(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onGhostClick();
                }
              }}
              onClick={onGhostClick}
            >
              <title>See how this month is tracking</title>
            </rect>
          );
        })() : null}

        {/* Spikes */}
        <g opacity={1 - params.wShare} pointerEvents={layout === "share" ? "none" : undefined}>
        {settled
          ? spikeMarks.map(({ spike, slot }) => {
              const mi = centerSample(geom, spike.index);
              const cx = frame.xs[mi];
              if (cx < box.x || cx > box.x + box.w) return null;
              const above = frame.crest[mi] - (labelsOnTop ? 25 : 9) - slot * 11;
              const onRow = frame.tops[spike.layer][mi] - 7;
              const cy = Math.max(6, above * (1 - params.wRidge) + onRow * params.wRidge);
              const c = surfaceColor(spike.color, surface);
              return (
                <g
                  key={`sp-${spike.name}-${spike.key}`}
                  style={{ cursor: "pointer" }}
                  onPointerEnter={(e) => setHover({ i: spike.index, k: spike.layer, clientX: e.clientX, clientY: e.clientY })}
                  onPointerLeave={() => setHover(null)}
                  onClick={() => onSegmentClick?.(spike.name, spike.key)}
                >
                  <circle cx={cx} cy={cy} r={9} fill="transparent" />
                  {slot === 0 && (!focus || (spike.index >= focus.from && spike.index < focus.to)) ? <circle cx={cx} cy={cy} r={4} fill="none" stroke={c} className="si-pulse" /> : null}
                  <circle cx={cx} cy={cy} r={3.6} fill={c} stroke={bg} strokeWidth={1.5} />
                </g>
              );
            })
          : null}
        </g>
      </svg>

      {hover && typeof document !== "undefined"
        ? createPortal(
            <ChartTooltip
              series={series}
              totals={totals}
              hidden={hidden}
              spikes={spikes}
              index={hover.i}
              layer={hover.k}
              clientY={hover.clientY}
              columnLeft={column.left}
              columnRight={column.right}
              currency={currency}
              symbol={symbol}
              surface={surface}
              incomeComparable={incomeComparable && !filtered}
              spendTrend={trendOn ? trend[hover.i] ?? null : null}
              incomeTrend={incomeOn ? incomeLine[hover.i] ?? null : null}
              incomeName={incomeFlat ? "Household" : "Income"}
              clickable={Boolean(onSegmentClick)}
            />,
            document.body,
          )
        : null}
    </div>
  );
}

/** Green income line against the white 12-month spend line, and the gap between them. */
function TrendGap({ spend, income, symbol, incomeName = "Income" }: { spend: number; income: number; symbol: string; incomeName?: string }) {
  const gap = income - spend;
  const ahead = gap >= 0;
  const tone = ahead ? INCOME_LINE : "#FF6B6B";
  const max = Math.max(spend, income, 1);
  return (
    <div className="mt-2 space-y-1.5 rounded-xl border border-chart-border bg-chart-muted/70 px-2.5 py-2">
      <TrendRow label={incomeName} color={INCOME_LINE} value={income} width={(income / max) * 100} symbol={symbol} />
      <TrendRow label="12-mo" color="var(--si-spend-line)" value={spend} width={(spend / max) * 100} symbol={symbol} />
      <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-chart-border/80 pt-1.5">
        <span className="text-[10px] text-muted-foreground">{ahead ? "Income ahead of spend" : "Spend ahead of income"}</span>
        <span className="text-[11px] font-semibold tabular-nums" style={{ color: tone }}>
          {ahead ? "+" : "−"}
          {formatMoneyWhole(Math.abs(gap), symbol)}
        </span>
      </div>
    </div>
  );
}

function TrendRow({
  label,
  color,
  value,
  width,
  symbol,
}: {
  label: string;
  color: string;
  value: number;
  width: number;
  symbol: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="flex w-[5.4rem] shrink-0 items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        <span className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: color }} />
        {label}
      </span>
      <span className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/[0.08]">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(2, width)}%`, background: color }} />
      </span>
      <span className="w-[4.6rem] shrink-0 text-right text-[11px] font-semibold tabular-nums text-foreground">
        {formatMoneyWhole(value, symbol)}
      </span>
    </div>
  );
}

function DeltaChip({ value, label, invert = false }: { value: number; label: string; invert?: boolean }) {
  const up = value > 0;
  const bad = invert ? !up : up;
  if (Math.abs(value) < 0.005) {
    return (
      <span className="text-[10.5px] font-medium text-muted-foreground">
        level with {label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-baseline gap-1 text-[10.5px] font-medium text-muted-foreground">
      <span className={cn("font-bold tabular-nums", bad ? "text-[#FF6B6B]" : "text-[#0BC18D]")}>
        {up ? "▲" : "▼"} {formatPct(value)}
      </span>
      vs {label}
    </span>
  );
}

/** Bar edges in screen pixels. SVG user units are scaled when the drawing box and the viewBox differ. */
function screenColumn(
  svg: SVGSVGElement | null,
  hoverX: { l: number; r: number } | null,
  fallbackX: number,
): { left: number; right: number } {
  const rect = svg?.getBoundingClientRect();
  const vb = svg?.viewBox.baseVal.width ?? 0;
  if (!rect || !hoverX || !Number.isFinite(hoverX.l) || !Number.isFinite(hoverX.r) || vb <= 0) {
    return { left: fallbackX, right: fallbackX };
  }
  const sx = rect.width / vb;
  return { left: rect.left + hoverX.l * sx, right: rect.left + hoverX.r * sx };
}

function ChartTooltip({
  series,
  totals,
  hidden,
  spikes,
  index,
  layer,
  clientY,
  columnLeft,
  columnRight,
  currency,
  symbol,
  surface,
  incomeComparable,
  spendTrend,
  incomeTrend,
  incomeName = "Income",
  clickable,
}: {
  series: SpendSeries;
  totals: number[];
  hidden: ReadonlySet<string>;
  spikes: Spike[];
  index: number;
  layer: number | null;
  clientY: number;
  columnLeft: number;
  columnRight: number;
  currency: string;
  symbol: string;
  surface: "light" | "dark";
  incomeComparable: boolean;
  /** White 12-month spend line at this candle. Null when it is not drawn. */
  spendTrend: number | null;
  /** Green income line at this candle. Null when it is not drawn. */
  incomeTrend: number | null;
  incomeName?: string;
  clickable: boolean;
}) {
  const g = series.granularity;
  const key = series.keys[index];
  const total = totals[index];
  const partial = series.partialLast && index === series.keys.length - 1;

  const history = totals.slice(Math.max(0, index - ROLLING_WINDOW[g === "year" ? "quarter" : g]), index);
  const typical = history.length >= 3 ? median(history) : null;
  const yoyIndex = index - YOY_OFFSET[g];
  const yoy = yoyIndex >= 0 ? totals[yoyIndex] : null;
  const income = incomeComparable ? series.income[index] : null;

  /** Trailing year, ending on the hovered period. Months use 12, quarters 4, days 365. */
  const trailSpan = g === "day" ? 365 : g === "quarter" ? 4 : g === "year" ? series.keys.length : 12;
  const trailFrom = Math.max(0, index - trailSpan + 1);
  const trailCount = index - trailFrom + 1;
  const trailByLayer: number[] = [];
  let trailTotal = 0;
  for (let k = 0; k < series.layers.length; k++) {
    if (hidden.has(series.layers[k].name)) {
      trailByLayer.push(0);
      continue;
    }
    let sum = 0;
    for (let i = trailFrom; i <= index; i++) sum += series.values[k][i];
    trailByLayer.push(sum);
    trailTotal += sum;
  }
  const trailLabel =
    g === "month"
      ? trailCount >= 12 ? "12 mo" : `${trailCount} mo`
      : g === "quarter"
        ? trailCount >= 4 ? "1 yr" : `${trailCount} qtr`
        : g === "day"
          ? trailCount >= 365 ? "1 yr" : `${trailCount}d`
          : trailCount > 1 ? `${trailCount} yr` : "Year";

  const avgEnd = partial ? index - 1 : index;
  const avg12All = trailingAllSpendMonthlyAverage(series.values, g, series.partialLast);
  const rows = series.layers
    .map((l, k) => ({
      k,
      name: l.name,
      color: l.color,
      value: series.values[k][index],
      trail: trailByLayer[k],
      avg12: trailingMonthlyAverage(series.values[k], avgEnd, g),
    }))
    .filter((r) => r.value > 0 && !hidden.has(r.name))
    .sort((a, b) => b.value - a.value);
  const MAX_ROWS = 9;
  const shown = rows.slice(0, MAX_ROWS);
  if (layer != null && !shown.some((r) => r.k === layer)) {
    const extra = rows.find((r) => r.k === layer);
    if (extra) shown[shown.length - 1] = extra;
  }
  const rest = rows.length - shown.length;
  const spikeAt = new Map(spikes.filter((s) => s.index === index).map((s) => [s.layer, s]));

  const linesReady = spendTrend != null && incomeTrend != null;
  const tipRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;
    const place = () => {
      placeHoverCard(el, {
        anchorLeft: columnLeft,
        anchorRight: columnRight,
        clientY,
        preferredWidth: 412,
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    const vv = window.visualViewport;
    window.addEventListener("resize", place);
    vv?.addEventListener("resize", place);
    vv?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      vv?.removeEventListener("resize", place);
      vv?.removeEventListener("scroll", place);
    };
  }, [clientY, columnLeft, columnRight, index, layer, shown.length, linesReady, income, clickable, partial, rest]);

  return (
    <div
      ref={tipRef}
      role="tooltip"
      data-si-tip=""
      className="si-tooltip pointer-events-none fixed z-[260] rounded-2xl border border-chart-border p-3.5 text-card-foreground"
      style={{ width: 412 }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="si-mono text-[9.5px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          {periodLabel(key, "long")}
        </p>
        {partial ? (
          <span className="si-mono rounded-full border border-chart-border px-1.5 py-px text-[8.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Partial
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-[22px] font-semibold leading-none tracking-tight tabular-nums text-foreground">
        {formatCurrencyInteger(total, currency)}
      </p>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
        {typical != null && typical > 0 && !partial ? (
          <DeltaChip value={(total - typical) / typical} label="typical" />
        ) : null}
        {yoy != null && yoy > 0 && !partial ? (
          <DeltaChip value={(total - yoy) / yoy} label={periodLabel(series.keys[yoyIndex], "short")} />
        ) : null}
      </div>
      {income != null ? (
        <div className="mt-2 flex items-center justify-between rounded-lg bg-chart-muted px-2 py-1 text-[10.5px]">
          <span className="text-muted-foreground">
            {incomeName} <span className="font-semibold tabular-nums text-foreground">{compactMoney(income, symbol)}</span>
          </span>
          <span className={cn("font-bold tabular-nums", income - total >= 0 ? "text-[#0BC18D]" : "text-[#FF6B6B]")}>
            {income - total >= 0 ? "+" : "-"}
            {compactMoney(Math.abs(income - total), symbol)} net
          </span>
        </div>
      ) : null}

      {linesReady ? <TrendGap spend={spendTrend} income={incomeTrend} symbol={symbol} incomeName={incomeName} /> : null}
      {g === "month" && incomeComparable && (
        <EditionClue month={key} currency={currency} category={layer == null ? undefined : series.layers[layer]?.name} />
      )}

      <div className="mt-2.5 space-y-[3px] border-t border-chart-border pt-2.5">
        <div className="flex items-center justify-end gap-2 px-1.5 text-[8px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
          <span className="w-8 text-right">Now</span>
          <span className="w-10 text-right" title="Share of all spend over the trailing year">{trailLabel}</span>
          <span className="w-[4.5rem] text-right normal-case tracking-normal" title="Average spend per month over the last 12 months">Avr 12M</span>
        </div>
        {shown.map((r) => {
          const share = total > 0 ? r.value / total : 0;
          const trailShare = trailTotal > 0 ? r.trail / trailTotal : 0;
          const spike = spikeAt.get(r.k);
          const active = r.k === layer;
          const c = surfaceColor(r.color, surface);
          return (
            <div
              key={r.name}
              className={cn(
                "relative flex items-center gap-2 rounded-md px-1.5 py-[3px] text-[11.5px]",
                active && "bg-chart-hover",
              )}
            >
              <span
                className="pointer-events-none absolute inset-y-0 left-0 rounded-md"
                style={{ width: `${Math.max(1.5, share * 100)}%`, background: c, opacity: active ? 0.2 : 0.1 }}
              />
              <span className="relative h-2 w-2 shrink-0 rounded-[3px]" style={{ background: c }} />
              <span className={cn("relative min-w-0 flex-1 truncate", active ? "font-semibold text-foreground" : "text-foreground/85")}>
                {r.name}
              </span>
              {spike ? (
                <span className="relative shrink-0 rounded-full bg-[#FF5A5A]/15 px-1.5 text-[9px] font-bold tabular-nums text-[#FF6B6B]">
                  {spike.ratio != null && spike.ratio < 50 ? `${spike.ratio.toFixed(1)}x usual` : "spike"}
                </span>
              ) : null}
              <span className="relative shrink-0 font-semibold tabular-nums text-foreground">
                {compactMoney(r.value, symbol)}
              </span>
              <span className="relative w-8 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
                {formatPct(share)}
              </span>
              <span className="relative w-10 shrink-0 text-right text-[10px] font-semibold tabular-nums" style={{ color: c }}>
                {formatPct(trailShare)}
              </span>
              <span className="relative w-[4.5rem] shrink-0 text-right text-[10px] font-semibold tabular-nums text-foreground">
                {formatMoneyWhole(r.avg12, symbol)}
              </span>
            </div>
          );
        })}
        {avg12All > 0 ? (
          <div className="flex justify-end px-1.5 pt-0.5">
            <div
              className="w-[4.5rem] border-t border-foreground/30 pt-1 text-right text-[10px] font-semibold tabular-nums text-foreground"
              title="Average of all spend per month over the last 12 complete months"
            >
              {formatMoneyWhole(avg12All, symbol)}
            </div>
          </div>
        ) : null}
        {rest > 0 ? (
          <p className="px-1.5 pt-0.5 text-[10px] text-muted-foreground">
            + {rest} smaller {rest === 1 ? "category" : "categories"}
          </p>
        ) : null}
      </div>
      {clickable ? (
        <p className="mt-2 border-t border-chart-border pt-2 text-[10px] text-muted-foreground">
          {layer != null ? (
            <>
              Click to open <span className="font-semibold text-foreground">{series.layers[layer].name}</span> transactions
            </>
          ) : (
            "Point at a color for its transactions"
          )}
        </p>
      ) : null}
    </div>
  );
}
