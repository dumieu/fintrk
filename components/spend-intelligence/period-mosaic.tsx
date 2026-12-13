"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AnimatePresence, animate, motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import {
  drivers,
  layoutMosaic,
  movers,
  nodeStats,
  periodSummary,
  tilePaint,
  withAlpha,
  type MosaicModel,
  type MosaicNode,
  type MosaicTile,
  type NodeStats,
} from "@/lib/analytics/period-mosaic";
import { compactMoney, formatPct, periodLabel } from "@/lib/analytics/spend-signals";
import { cn } from "@/lib/utils";
import { MosaicTooltip } from "./mosaic-tooltip";

/** The clicked column, as fractions of the overlay box. */
export interface MosaicOrigin {
  l: number;
  r: number;
  t: number;
  b: number;
}

export interface MosaicOpenTarget {
  category: string;
  /** Null opens the whole category. */
  subcategory: string | null;
}

type Hover =
  | { kind: "leaf" | "more"; id: string; category: string; x: number; y: number }
  | { kind: "category"; id: string; category: string; x: number; y: number }
  | { kind: "focus"; id: string; category: string };

const UP = "#FF7A7A";
const DOWN = "#3DDC97";
const EASE_OUT = [0.22, 1, 0.36, 1] as const;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function insetOf(o: MosaicOrigin | null): string {
  if (!o) return "inset(0% 0% 0% 0% round 18px)";
  const p = (v: number) => `${(clamp(v, 0, 1) * 100).toFixed(3)}%`;
  return `inset(${p(o.t)} ${p(1 - o.r)} ${p(1 - o.b)} ${p(o.l)} round 10px)`;
}

function deltaLabel(d: number): string {
  if (Math.abs(d) >= 9.995) return `${(1 + d).toFixed(0)}x`;
  return `${d > 0 ? "▲" : "▼"} ${formatPct(d)}`;
}

function shortKey(key: string): string {
  return periodLabel(key, "short").replace(/ (\d{2})(\d{2})$/, " ’$2");
}

function AnimatedMoney({ value, symbol }: { value: number; symbol: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const controls = animate(from.current, value, {
      duration: 0.7,
      ease: EASE_OUT,
      onUpdate: (v) => {
        from.current = v;
        setShown(v);
      },
    });
    return () => controls.stop();
  }, [value]);
  return <>{compactMoney(shown, symbol)}</>;
}

function MicroSpark({ values, ink }: { values: number[]; ink: string }) {
  const W = 72;
  const H = 26;
  if (values.length < 3) return null;
  const max = Math.max(...values, 1e-9);
  const step = W / (values.length - 1);
  const pts = values.map((v, k) => [k * step, H - 2 - (v / max) * (H - 5)] as const);
  const line = pts.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="shrink-0 overflow-visible" aria-hidden>
      <path d={`${line}L${W},${H}L0,${H}Z`} fill={ink} fillOpacity={0.12} />
      <path d={line} fill="none" stroke={ink} strokeOpacity={0.7} strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={lx} cy={ly} r={2.6} fill={ink} />
    </svg>
  );
}

function Tile({
  tile,
  stats,
  sparkInk,
  hot,
  dim,
  sibling,
  delay,
  entered,
  reduce,
  showCategory,
  symbol,
  onHover,
  onLeave,
  onOpen,
}: {
  tile: MosaicTile;
  stats: NodeStats | null;
  sparkInk: string;
  hot: boolean;
  dim: boolean;
  sibling: boolean;
  delay: number;
  entered: boolean;
  reduce: boolean;
  showCategory: boolean;
  symbol: string;
  onHover: (x: number, y: number) => void;
  onLeave: () => void;
  onOpen: () => void;
}) {
  const pointer = (e: ReactPointerEvent) => onHover(e.clientX, e.clientY);
  const { x, y, w, h } = tile.box;
  const paint = tilePaint(tile.color);
  const more = tile.members.length > 1;
  const radius = clamp(Math.min(w, h) / 5, 4, 12);
  const tier = w >= 150 && h >= 86 ? 3 : w >= 92 && h >= 46 ? 2 : w >= 46 && h >= 24 ? 1 : 0;
  const nameSize = clamp(Math.min(w, h) / 7.5, 10.5, 15);
  const amountSize = clamp(Math.sqrt(w * h) / 8, 11.5, 34);
  const pad = clamp(Math.min(w, h) / 12, 5, 13);
  const label = tile.subcategory === tile.category && !more ? tile.category : tile.subcategory;
  const avgDelta = stats?.avgDelta ?? null;
  const showPill = !more && avgDelta != null && Math.abs(avgDelta) >= 0.12 && tier >= 2 && w >= 128;
  const opacity = dim ? 0.34 : sibling ? 0.82 : 1;
  const saturate = dim ? 0.45 : 1;

  return (
    <motion.button
      type="button"
      aria-label={`${label}, ${compactMoney(tile.amount, symbol)}`}
      onPointerEnter={pointer}
      onPointerMove={pointer}
      onPointerLeave={onLeave}
      onFocus={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onHover(r.right - 12, r.top + 12);
      }}
      onBlur={onLeave}
      onClick={onOpen}
      initial={
        reduce
          ? { opacity: 0, left: x, top: y, width: w, height: h }
          : { opacity: 0, scale: 0.84, filter: "blur(10px) saturate(1)", left: x, top: y, width: w, height: h }
      }
      animate={{
        opacity,
        scale: hot && !reduce ? 1.018 : 1,
        filter: `blur(0px) saturate(${saturate})`,
        left: x,
        top: y,
        width: w,
        height: h,
      }}
      exit={{ opacity: 0, scale: reduce ? 1 : 0.9, filter: "blur(6px) saturate(1)", transition: { duration: 0.22 } }}
      transition={{
        default: reduce ? { duration: 0 } : { type: "spring", stiffness: 230, damping: 30, mass: 0.9 },
        opacity: { duration: entered ? 0.22 : 0.5, delay: entered ? 0 : delay, ease: "easeOut" },
        filter: { duration: entered ? 0.22 : 0.65, delay: entered ? 0 : delay, ease: EASE_OUT },
        scale: entered || reduce
          ? { type: "spring", stiffness: 420, damping: 26 }
          : { type: "spring", stiffness: 210, damping: 20, delay },
      }}
      className="group/tile absolute cursor-pointer overflow-hidden text-left outline-none [transition:box-shadow_220ms_ease] focus-visible:ring-2 focus-visible:ring-white/90"
      style={{
        borderRadius: radius,
        zIndex: hot ? 4 : 1,
        color: paint.ink,
        background: `radial-gradient(140% 110% at 0% 0%, rgba(255,255,255,${paint.light ? 0.34 : 0.2}) 0%, rgba(255,255,255,0) 56%), linear-gradient(158deg, ${paint.top} 0%, ${paint.bottom} 100%)`,
        boxShadow: hot
          ? `0 22px 44px -18px ${paint.glow}, 0 0 0 1.5px rgba(255,255,255,0.92), inset 0 1px 0 rgba(255,255,255,0.35)`
          : `inset 0 1px 0 rgba(255,255,255,${paint.light ? 0.4 : 0.2}), inset 0 0 0 1px rgba(255,255,255,0.06), 0 1px 2px rgba(0,0,0,0.22)`,
      }}
    >
      <span aria-hidden className="si-mosaic-grain pointer-events-none absolute inset-0" />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover/tile:opacity-100"
        style={{ background: "linear-gradient(115deg, rgba(255,255,255,0) 30%, rgba(255,255,255,0.14) 50%, rgba(255,255,255,0) 70%)" }}
      />
      {tier === 0 ? null : (
        <span className="pointer-events-none absolute inset-0 flex flex-col justify-between" style={{ padding: pad }}>
          {tier === 1 ? (
            <span className="truncate font-semibold tabular-nums leading-none" style={{ fontSize: clamp(amountSize, 10.5, 13) }}>
              {w >= 84 ? label : compactMoney(tile.amount, symbol)}
            </span>
          ) : (
            <>
              <span className="min-w-0">
                {showCategory && tier === 3 ? (
                  <span className="si-mono block truncate text-[8.5px] font-semibold uppercase tracking-[0.18em]" style={{ color: paint.inkSoft }}>
                    {tile.category}
                  </span>
                ) : null}
                <span
                  className={cn("block font-semibold leading-[1.15] tracking-[-0.005em]", tier === 3 ? "line-clamp-2" : "truncate")}
                  style={{ fontSize: nameSize, paddingRight: showPill ? 58 : 0 }}
                >
                  {label}
                </span>
              </span>
              <span className="flex min-w-0 items-end justify-between gap-2">
                <span className="min-w-0">
                  <span
                    className="block font-semibold leading-none tracking-[-0.025em] tabular-nums"
                    style={{ fontSize: tier === 3 ? amountSize : clamp(amountSize, 11.5, 17) }}
                  >
                    <AnimatedMoney value={tile.amount} symbol={symbol} />
                  </span>
                  {tier === 3 && stats ? (
                    <span className="mt-1.5 block truncate text-[10.5px] font-medium tabular-nums" style={{ color: paint.inkSoft }}>
                      {formatPct(stats.share)} of spend
                      {stats.count > 0 ? ` · ${stats.count} txn${stats.count === 1 ? "" : "s"}` : ""}
                    </span>
                  ) : null}
                </span>
                {tier === 3 && stats && w >= 210 && h >= 112 ? <MicroSpark values={stats.spark.slice(-13)} ink={sparkInk} /> : null}
              </span>
            </>
          )}
        </span>
      )}
      {showPill && avgDelta != null ? (
        <span
          className="pointer-events-none absolute flex items-center gap-1 rounded-full px-1.5 py-[3px] text-[9.5px] font-semibold tabular-nums leading-none"
          style={{
            top: pad - 1,
            right: pad - 2,
            background: paint.light ? "rgba(255,255,255,0.42)" : "rgba(0,0,0,0.24)",
            boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.14)",
          }}
          title="Against the usual"
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: avgDelta > 0 ? UP : DOWN, boxShadow: `0 0 6px ${avgDelta > 0 ? UP : DOWN}` }} />
          {deltaLabel(avgDelta)}
        </span>
      ) : null}
    </motion.button>
  );
}

function Chip({ label, delta }: { label: string; delta: number | null }) {
  if (delta == null) return null;
  const flat = Math.abs(delta) < 0.005;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-chart-border bg-foreground/[0.03] px-2.5 py-1 text-[10.5px] leading-none">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-semibold tabular-nums" style={{ color: flat ? undefined : delta > 0 ? UP : DOWN }}>
        {flat ? "level" : deltaLabel(delta)}
      </span>
    </span>
  );
}

export function PeriodMosaic({
  model,
  symbol,
  origin,
  loading,
  canPrev,
  canNext,
  onPrev,
  onNext,
  onClose,
  onOpen,
}: {
  model: MosaicModel;
  symbol: string;
  origin: MosaicOrigin | null;
  loading: boolean;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onOpen: (target: MosaicOpenTarget) => void;
}) {
  const reduce = useReducedMotion() ?? false;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [entered, setEntered] = useState(false);
  const [direction, setDirection] = useState(0);
  const i = model.keys.length - 1;
  const key = model.keys[i];
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setDirection(key > seenKey ? 1 : -1);
    setHover(null);
  }

  useEffect(() => {
    const t = window.setTimeout(() => setEntered(true), 1300);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) => (s && Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]:not([data-si-stage])')) return;
      e.preventDefault();
      if (e.key === "ArrowLeft" && canPrev) onPrev();
      if (e.key === "ArrowRight" && canNext) onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canPrev, canNext, onPrev, onNext]);

  const layout = useMemo(() => (size ? layoutMosaic(model, size.w, size.h) : { groups: [], tiles: [] }), [model, size]);
  const leafById = useMemo(() => new Map(model.leaves.map((l) => [l.id, l])), [model]);
  const summary = useMemo(() => periodSummary(model), [model]);
  const move = useMemo(() => movers(model.all, model), [model]);
  const singleCategory = model.categories.filter((c) => (c.values[i] ?? 0) > 0).length <= 1;

  const statsById = useMemo(() => {
    const out = new Map<string, NodeStats>();
    for (const t of layout.tiles) {
      const node = leafById.get(t.members[0]);
      if (t.members.length === 1 && node) out.set(t.id, nodeStats(node, model.leaves, model, symbol));
    }
    return out;
  }, [layout.tiles, leafById, model, symbol]);

  const groupHeads = useMemo(() => new Set(layout.groups.filter((g) => g.header).map((g) => g.category)), [layout.groups]);

  const originCx = origin ? ((origin.l + origin.r) / 2) * (size?.w ?? 1) : (size?.w ?? 0) / 2;
  const delayFor = (t: MosaicTile) => {
    if (!size || reduce) return 0;
    const cx = t.box.x + t.box.w / 2;
    const cy = t.box.y + t.box.h / 2;
    const dist = Math.hypot((cx - originCx) / size.w, (cy / size.h) * 0.45);
    return 0.16 + clamp(dist, 0, 1) * 0.42;
  };

  const hotCategory = hover?.category ?? null;
  const hotId = hover && hover.kind !== "category" ? hover.id : null;

  const tooltip = useMemo(() => {
    if (!hover || hover.kind === "focus") return null;
    if (hover.kind === "category") {
      const node = model.categories.find((c) => c.id === hover.id);
      if (!node) return null;
      const peers = model.categories.filter((c) => (c.values[i] ?? 0) > 0);
      return {
        node,
        stats: nodeStats(node, peers, model, symbol),
        drivers: drivers(node.category, model, model.all),
        members: [] as MosaicNode[],
      };
    }
    const tile = layout.tiles.find((t) => t.id === hover.id);
    if (!tile) return null;
    const members = tile.members.map((id) => leafById.get(id)).filter((n): n is MosaicNode => !!n);
    if (members.length === 0) return null;
    const node: MosaicNode =
      members.length === 1
        ? members[0]
        : {
            id: tile.id,
            category: tile.category,
            subcategory: tile.subcategory,
            color: tile.color,
            categoryColor: tile.categoryColor,
            values: model.keys.map((_, k) => members.reduce((s, m) => s + (m.values[k] ?? 0), 0)),
            counts: model.keys.map((_, k) => members.reduce((s, m) => s + (m.counts[k] ?? 0), 0)),
            largest: members.reduce<MosaicNode["largest"]>(
              (best, m) => (m.largest && (!best || m.largest.amount > best.amount) ? m.largest : best),
              null,
            ),
          };
    return {
      node,
      stats: statsById.get(tile.id) ?? nodeStats(node, model.leaves, model, symbol),
      drivers: [],
      members: [...members].sort((a, b) => (b.values[i] ?? 0) - (a.values[i] ?? 0)),
    };
  }, [hover, model, layout.tiles, leafById, statsById, symbol, i]);

  const openTile = (t: MosaicTile) => {
    if (t.members.length > 1 || t.subcategory === t.category) onOpen({ category: t.category, subcategory: null });
    else onOpen({ category: t.category, subcategory: t.subcategory });
  };

  const running = model.progress < 1;
  const enter = insetOf(origin);

  return (
    <motion.div
      data-si-stage
      className="absolute inset-0 z-10 flex flex-col overflow-hidden rounded-[18px] bg-[var(--app-canvas-via)]"
      initial={reduce ? { opacity: 0 } : { clipPath: enter, opacity: 1 }}
      animate={reduce ? { opacity: 1 } : { clipPath: "inset(0% 0% 0% 0% round 18px)", opacity: 1 }}
      exit={
        reduce
          ? { opacity: 0, transition: { duration: 0.15 } }
          : {
              clipPath: enter,
              opacity: 0,
              transition: {
                clipPath: { duration: 0.5, ease: [0.4, 0, 0.2, 1] },
                opacity: { duration: 0.24, delay: 0.3, ease: "easeIn" },
              },
            }
      }
      transition={{ clipPath: { duration: 0.68, ease: EASE_OUT }, opacity: { duration: 0.2 } }}
    >
      <div className="relative flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-1 pb-3 pt-0.5">
        <button
          type="button"
          onClick={onClose}
          className="group flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-chart-border bg-foreground/[0.03] text-muted-foreground transition-all hover:-translate-x-0.5 hover:bg-foreground/[0.07] hover:text-foreground"
          aria-label="Back to the chart"
          title="Back to the chart (Esc)"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>

        <div className="min-w-0">
          <p className="si-mono text-[9px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
            Spend mosaic{running ? " · in progress" : ""}
          </p>
          <div className="relative h-[24px] overflow-hidden">
            <AnimatePresence mode="popLayout" initial={false} custom={direction}>
              <motion.p
                key={key}
                custom={direction}
                initial={{ y: direction >= 0 ? 18 : -18, opacity: 0, filter: "blur(4px)" }}
                animate={{ y: 0, opacity: 1, filter: "blur(0px)" }}
                exit={{ y: direction >= 0 ? -18 : 18, opacity: 0, filter: "blur(4px)" }}
                transition={{ duration: 0.38, ease: EASE_OUT }}
                className="whitespace-nowrap text-[19px] font-semibold leading-[24px] tracking-[-0.02em] text-foreground"
              >
                {periodLabel(key, "long")}
              </motion.p>
            </AnimatePresence>
          </div>
        </div>

        <div className="flex items-baseline gap-2">
          <span className="text-[26px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-foreground">
            <AnimatedMoney value={summary.total} symbol={symbol} />
          </span>
          {running && model.progress >= 0.25 ? (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              on pace for <span className="font-medium text-foreground">{compactMoney(summary.pace, symbol)}</span>
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Chip label={`vs ${model.keys[i - 1] ? shortKey(model.keys[i - 1]) : "prior"}`} delta={summary.prevDelta} />
          <Chip label="vs usual" delta={summary.avgDelta} />
          {summary.cycleKey ? <Chip label={`vs ${shortKey(summary.cycleKey)}`} delta={summary.cycleDelta} /> : null}
        </div>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={onPrev}
            disabled={!canPrev}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-chart-border text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
            aria-label="Previous period"
            title="Previous (←)"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={!canNext}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-chart-border text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
            aria-label="Next period"
            title="Next (→)"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        {loading ? <div className="si-loading-bar pointer-events-none absolute inset-x-0 bottom-1 h-px" /> : null}
      </div>

      <div ref={stageRef} className="relative min-h-0 flex-1" onPointerLeave={() => setHover(null)}>
        <AnimatePresence>
          {layout.groups.map((g) => {
            const paint = tilePaint(g.color);
            const dim = hotCategory != null && hotCategory !== g.category;
            const hot = hotCategory === g.category;
            const share = summary.total > 0 ? g.amount / summary.total : 0;
            return (
              <motion.div
                key={`g:${g.id}`}
                className="absolute"
                initial={{ opacity: 0, left: g.box.x, top: g.box.y, width: g.box.w, height: g.box.h }}
                animate={{ opacity: dim ? 0.45 : 1, left: g.box.x, top: g.box.y, width: g.box.w, height: g.box.h }}
                exit={{ opacity: 0, transition: { duration: 0.2 } }}
                transition={{
                  default: reduce ? { duration: 0 } : { type: "spring", stiffness: 230, damping: 30, mass: 0.9 },
                  opacity: { duration: entered ? 0.22 : 0.45, delay: entered ? 0 : 0.08 },
                }}
                style={{
                  borderRadius: 16,
                  background: `linear-gradient(180deg, ${withAlpha(g.color, hot ? 0.13 : 0.085)}, ${withAlpha(g.color, 0.03)})`,
                  boxShadow: `inset 0 0 0 1px ${withAlpha(g.color, hot ? 0.42 : 0.2)}`,
                  transition: "background 220ms ease, box-shadow 220ms ease",
                }}
              >
                {g.header ? (
                  <button
                    type="button"
                    className="absolute inset-x-0 top-0 flex h-[28px] items-center gap-2 px-3 text-left"
                    onPointerEnter={(e) => setHover({ kind: "category", id: g.category, category: g.category, x: e.clientX, y: e.clientY })}
                    onPointerMove={(e) => setHover({ kind: "category", id: g.category, category: g.category, x: e.clientX, y: e.clientY })}
                    onPointerLeave={() => setHover(null)}
                    onClick={() => onOpen({ category: g.category, subcategory: null })}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: `linear-gradient(160deg, ${paint.top}, ${paint.bottom})`, boxShadow: `0 0 8px ${paint.glow}` }} />
                    <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-[0.12em] text-foreground/90">{g.category}</span>
                    <span className="ml-auto shrink-0 text-[11px] font-semibold tabular-nums text-foreground">{compactMoney(g.amount, symbol)}</span>
                    {g.box.w >= 190 ? (
                      <span className="si-mono shrink-0 text-[10px] tabular-nums text-muted-foreground">{formatPct(share)}</span>
                    ) : null}
                  </button>
                ) : null}
              </motion.div>
            );
          })}
        </AnimatePresence>

        <AnimatePresence>
          {layout.tiles.map((t) => {
            const stats = statsById.get(t.id) ?? null;
            const tilePaintInk = tilePaint(t.color).ink;
            return (
              <Tile
                key={t.id}
                tile={t}
                stats={stats}
                sparkInk={tilePaintInk}
                hot={hotId === t.id}
                dim={hotCategory != null && hotCategory !== t.category}
                sibling={hotId != null && hotId !== t.id && hotCategory === t.category}
                delay={delayFor(t)}
                entered={entered}
                reduce={reduce}
                showCategory={!groupHeads.has(t.category) && !singleCategory}
                symbol={symbol}
                onHover={(x, y) =>
                  setHover({ kind: t.members.length > 1 ? "more" : "leaf", id: t.id, category: t.category, x, y })
                }
                onLeave={() => setHover(null)}
                onOpen={() => openTile(t)}
              />
            );
          })}
        </AnimatePresence>

        {size && layout.tiles.length === 0 && !loading ? (
          <div className="absolute inset-0 flex items-center justify-center text-[12px] text-muted-foreground">
            No spend in {periodLabel(key, "long")} with these filters
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-1 pt-2.5 text-[10.5px] text-muted-foreground">
        {move.up ? (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.05]"
            onPointerEnter={() => setHover({ kind: "focus", id: move.up!.node.id, category: move.up!.node.category })}
            onPointerLeave={() => setHover(null)}
            onClick={() => onOpen({ category: move.up!.node.category, subcategory: move.up!.node.subcategory === move.up!.node.category ? null : move.up!.node.subcategory })}
          >
            <span className="si-mono text-[8.5px] font-semibold uppercase tracking-[0.16em]">Biggest jump</span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: tilePaint(move.up.node.color).edge }} />
            <span className="text-foreground/90">{move.up.node.subcategory}</span>
            <span className="font-semibold tabular-nums" style={{ color: UP }}>+{compactMoney(move.up.gap, symbol)}</span>
          </button>
        ) : null}
        {move.down ? (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.05]"
            onPointerEnter={() => setHover({ kind: "focus", id: move.down!.node.id, category: move.down!.node.category })}
            onPointerLeave={() => setHover(null)}
            onClick={() => onOpen({ category: move.down!.node.category, subcategory: move.down!.node.subcategory === move.down!.node.category ? null : move.down!.node.subcategory })}
          >
            <span className="si-mono text-[8.5px] font-semibold uppercase tracking-[0.16em]">Biggest drop</span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: tilePaint(move.down.node.color).edge }} />
            <span className="text-foreground/90">{move.down.node.subcategory}</span>
            <span className="font-semibold tabular-nums" style={{ color: DOWN }}>-{compactMoney(Math.abs(move.down.gap), symbol)}</span>
          </button>
        ) : null}
        <span className="si-mono ml-auto hidden text-[9px] uppercase tracking-[0.16em] sm:inline">
          ← → step · Esc back · click a tile for its transactions
        </span>
      </div>

      <AnimatePresence>
        {tooltip && hover && hover.kind !== "focus" ? (
          <MosaicTooltip
            key="tip"
            node={tooltip.node}
            stats={tooltip.stats}
            model={model}
            symbol={symbol}
            clientX={hover.x}
            clientY={hover.y}
            kind={hover.kind}
            drivers={tooltip.drivers}
            members={tooltip.members}
          />
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}
