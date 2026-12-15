"use client";

import { FocusCard } from "@/components/edition/surfaces";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { animate, motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, ArrowLeft, Check, Target, X } from "lucide-react";
import {
  describePace,
  monthName,
  ordinal,
  type MonthPace,
  type PaceBill,
  type PaceCategory,
  type PaceInsight,
  type PacePlan,
  type PaceStatus,
} from "@/lib/analytics/month-pace";
import { compactMoney, formatPct, type NarrativePart } from "@/lib/analytics/spend-signals";
import { cn } from "@/lib/utils";

const UP = "#FF7A7A";
const DOWN = "#3DDC97";
const WARM = "#F2B450";
const EASE_OUT = [0.22, 1, 0.36, 1] as const;

export interface PaceOpenTarget {
  name: string;
  level: "category" | "subcategory";
}

const STATUS_COLOR: Record<PaceStatus, string> = { hot: UP, warm: WARM, normal: DOWN, cool: DOWN };

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function useBox<T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, box];
}

function Money({ value, symbol }: { value: number; symbol: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const controls = animate(from.current, value, {
      duration: 0.8,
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

function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("si-mono text-[9.5px] font-semibold uppercase leading-none tracking-[0.2em] text-muted-foreground", className)}>
      {children}
    </p>
  );
}

function Card({ title, aside, children, className }: { title?: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("shrink-0 rounded-xl border border-chart-border bg-chart-surface p-3.5", className)}>
      {title ? (
        <div className="mb-2.5 flex items-baseline justify-between gap-2">
          <h3 className="si-mono text-[9.5px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">{title}</h3>
          {aside ? <span className="truncate text-[10px] text-muted-foreground">{aside}</span> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

function Parts({ parts }: { parts: NarrativePart[] }) {
  return (
    <>
      {parts.map((part, i) => (
        <span
          key={i}
          className={cn((part.tone === "strong" || part.tone === "up" || part.tone === "down") && "font-semibold", part.tone === "strong" && "text-foreground")}
          style={part.tone === "up" ? { color: UP } : part.tone === "down" ? { color: DOWN } : undefined}
        >
          {part.text}
        </span>
      ))}
    </>
  );
}

/** A percentage against a reference, red when higher. */
function Versus({ now, base }: { now: number; base: number }) {
  if (!(base > 0)) return <span className="text-muted-foreground/50">-</span>;
  const d = now / base - 1;
  if (Math.abs(d) < 0.005) return <span className="text-foreground">level</span>;
  return (
    <span style={{ color: d > 0 ? UP : DOWN }}>
      {d > 0 ? "▲" : "▼"} {formatPct(d)}
    </span>
  );
}

function Stat({ label, children, foot }: { label: string; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 border-l border-chart-border pl-4 first:border-l-0 first:pl-0 max-md:odd:border-l-0 max-md:odd:pl-0">
      <Eyebrow className="truncate">{label}</Eyebrow>
      <div className="flex items-end gap-2 text-[22px] font-semibold leading-none tracking-tight tabular-nums text-foreground">{children}</div>
      <div className="min-h-[13px] text-[10.5px] leading-snug text-muted-foreground md:truncate md:leading-none">{foot}</div>
    </div>
  );
}

/* ── the pace chart ───────────────────────────────────────────────────── */

function niceStep(max: number, ticks: number): number {
  const raw = max / Math.max(1, ticks);
  const pow = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

function PaceChart({ pace, symbol, accent }: { pace: MonthPace; symbol: string; accent: string }) {
  const [ref, { w, h }] = useBox<HTMLDivElement>();
  const reduce = useReducedMotion();
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const D = pace.daysInMonth;
  const { series, asOfDay } = pace;
  const lastName = monthName(pace.last.month, "short");
  const short = monthName(pace.month, "short");

  const geo = useMemo(() => {
    const padL = 46;
    const padR = 78;
    const padT = 18;
    const padB = 24;
    const iw = Math.max(10, w - padL - padR);
    const ih = Math.max(10, h - padT - padB);
    let top = 0;
    for (let d = 0; d < D; d++) {
      top = Math.max(top, series.usualHigh[d] ?? 0, series.last[d] ?? 0, series.actual[d] ?? 0, series.projectedHigh[d] ?? 0);
    }
    const yMax = top > 0 ? top * 1.07 : 1;
    const step = niceStep(yMax, 4);
    const X = (day: number) => padL + (day / D) * iw;
    const Y = (v: number) => padT + ih - (v / yMax) * ih;
    const ticks: number[] = [];
    for (let v = 0; v <= yMax + 1e-6; v += step) ticks.push(v);
    return { padL, padR, padT, padB, iw, ih, yMax, X, Y, ticks };
  }, [w, h, D, series]);

  const { X, Y } = geo;
  /** A cumulative curve from day 0 at zero. */
  const curve = (values: readonly (number | null)[], from = 0): string => {
    let d = "";
    if (from === 0) d = `M${X(0).toFixed(1)},${Y(0).toFixed(1)}`;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v == null || i + 1 < from) continue;
      d += `${d ? "L" : "M"}${X(i + 1).toFixed(1)},${Y(v).toFixed(1)}`;
    }
    return d;
  };
  const band = (lo: readonly (number | null)[], hi: readonly (number | null)[], from = 0): string => {
    const up: string[] = [];
    const down: string[] = [];
    if (from === 0) {
      up.push(`${X(0).toFixed(1)},${Y(0).toFixed(1)}`);
    }
    for (let i = 0; i < hi.length; i++) {
      const a = hi[i];
      const b = lo[i];
      if (a == null || b == null || i + 1 < from) continue;
      up.push(`${X(i + 1).toFixed(1)},${Y(a).toFixed(1)}`);
      down.push(`${X(i + 1).toFixed(1)},${Y(b).toFixed(1)}`);
    }
    if (up.length < 2) return "";
    return `M${up.join("L")}L${down.reverse().join("L")}Z`;
  };

  const actualPath = asOfDay > 0 ? curve(series.actual) : "";
  const projectedPath = curve(series.projected, asOfDay === 0 ? 0 : asOfDay);
  const conePath = band(series.projectedLow, series.projectedHigh, asOfDay === 0 ? 0 : asOfDay);
  const usualBand = band(series.usualLow, series.usualHigh);
  const usualPath = curve(series.usual);
  const lastPath = pace.last.month ? curve(series.last) : "";

  const nowValue = asOfDay > 0 ? (series.actual[asOfDay - 1] ?? 0) : 0;
  const endProjected = series.projected[D - 1];
  const endUsual = series.usual[D - 1] ?? 0;
  const endLast = series.last[D - 1] ?? 0;

  /** Labels at the right edge, nudged apart. */
  const labels = useMemo(() => {
    const items: { y: number; text: string; sub: string; color: string; strong: boolean }[] = [];
    if (endProjected != null && pace.daysLeft > 0) {
      items.push({ y: Y(endProjected), text: compactMoney(endProjected, symbol), sub: "on course", color: accent, strong: true });
    }
    if (pace.usual.months > 0) items.push({ y: Y(endUsual), text: compactMoney(endUsual, symbol), sub: "usual", color: "var(--chart-axis)", strong: false });
    if (pace.last.month) items.push({ y: Y(endLast), text: compactMoney(endLast, symbol), sub: lastName, color: "var(--chart-label-muted)", strong: false });
    items.sort((a, b) => a.y - b.y);
    for (let i = 1; i < items.length; i++) if (items[i].y - items[i - 1].y < 21) items[i].y = items[i - 1].y + 21;
    const overflow = items.length > 0 ? items[items.length - 1].y - (geo.padT + geo.ih + 6) : 0;
    if (overflow > 0) for (const it of items) it.y -= overflow;
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endProjected, endUsual, endLast, geo, accent, symbol, lastName, pace.daysLeft, pace.usual.months, pace.last.month]);

  const oneoffDays = useMemo(() => {
    const m = new Map<number, { name: string; amount: number }[]>();
    for (const o of pace.oneoffs.seen) {
      if (o.amount <= 0) continue;
      const day = parseInt(o.date.slice(8, 10), 10);
      const list = m.get(day);
      if (list) list.push({ name: o.name, amount: o.amount });
      else m.set(day, [{ name: o.name, amount: o.amount }]);
    }
    return m;
  }, [pace.oneoffs.seen]);

  const xTicks = useMemo(() => {
    const out = [1];
    for (let d = 5; d < D - 1; d += 5) out.push(d);
    out.push(D);
    return out;
  }, [D]);

  const tip = hoverDay != null ? {
    day: hoverDay,
    actual: hoverDay <= asOfDay ? series.actual[hoverDay - 1] : null,
    projected: hoverDay > asOfDay ? series.projected[hoverDay - 1] : null,
    usual: series.usual[hoverDay - 1] ?? 0,
    last: series.last[hoverDay - 1] ?? 0,
    oneoffs: oneoffDays.get(hoverDay) ?? [],
  } : null;
  const tipValue = tip ? (tip.actual ?? tip.projected) : null;

  return (
    <div
      ref={ref}
      className="relative h-full w-full select-none"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const day = Math.round(((e.clientX - r.left - geo.padL) / geo.iw) * D);
        setHoverDay(day >= 1 && day <= D ? day : null);
      }}
      onPointerLeave={() => setHoverDay(null)}
    >
      {w > 0 && h > 0 ? (
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="block overflow-visible" role="img" aria-label="Spend by day against a usual month">
          <defs>
            <linearGradient id="pace-actual-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={accent} stopOpacity={0.22} />
              <stop offset="100%" stopColor={accent} stopOpacity={0} />
            </linearGradient>
          </defs>

          {geo.ticks.map((v) => (
            <g key={v}>
              <line x1={geo.padL} x2={geo.padL + geo.iw} y1={Y(v)} y2={Y(v)} stroke="var(--chart-grid)" strokeDasharray={v === 0 ? undefined : "2 4"} />
              <text x={geo.padL - 8} y={Y(v) + 3} textAnchor="end" className="si-mono" style={{ fontSize: 9, fill: "var(--chart-axis)" }}>
                {compactMoney(v, symbol)}
              </text>
            </g>
          ))}
          {xTicks.map((d) => (
            <text key={d} x={X(d)} y={h - 7} textAnchor="middle" className="si-mono" style={{ fontSize: 9, fill: "var(--chart-axis)" }}>
              {d === 1 ? `${short} 1` : d}
            </text>
          ))}

          {usualBand ? <path d={usualBand} fill="var(--foreground)" fillOpacity={0.055} /> : null}
          {lastPath ? <path d={lastPath} fill="none" stroke="var(--foreground)" strokeOpacity={0.26} strokeWidth={1.2} strokeLinejoin="round" /> : null}
          {usualPath && pace.usual.months > 0 ? (
            <path d={usualPath} fill="none" stroke="var(--foreground)" strokeOpacity={0.55} strokeWidth={1.3} strokeDasharray="1 4" strokeLinecap="round" />
          ) : null}

          {conePath ? <path d={conePath} fill={accent} fillOpacity={0.1} /> : null}
          {projectedPath && pace.daysLeft > 0 ? (
            <motion.path
              d={projectedPath}
              fill="none"
              stroke={accent}
              strokeWidth={1.8}
              strokeDasharray="5 5"
              strokeLinecap="round"
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 0.95 }}
              transition={{ duration: 0.5, delay: 0.75 }}
            />
          ) : null}

          {actualPath ? (
            <>
              <motion.path
                d={`${actualPath}L${X(asOfDay).toFixed(1)},${Y(0).toFixed(1)}L${X(0).toFixed(1)},${Y(0).toFixed(1)}Z`}
                fill="url(#pace-actual-fill)"
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.6, delay: 0.5 }}
              />
              <motion.path
                d={actualPath}
                fill="none"
                stroke={accent}
                strokeWidth={2.6}
                strokeLinejoin="round"
                strokeLinecap="round"
                initial={reduce ? false : { pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.9, ease: EASE_OUT, delay: 0.1 }}
              />
            </>
          ) : null}

          {asOfDay > 0 && asOfDay < D ? (
            <g>
              <line x1={X(asOfDay)} x2={X(asOfDay)} y1={geo.padT - 6} y2={geo.padT + geo.ih} stroke="var(--foreground)" strokeOpacity={0.22} strokeDasharray="2 3" />
              <text x={X(asOfDay)} y={geo.padT - 9} textAnchor="middle" className="si-mono" style={{ fontSize: 8.5, letterSpacing: "0.14em", fill: "var(--chart-axis)" }}>
                LOADED TO THE {ordinal(asOfDay).toUpperCase()}
              </text>
            </g>
          ) : null}
          {asOfDay > 0 ? (
            <g>
              <circle cx={X(asOfDay)} cy={Y(nowValue)} r={9} fill={accent} fillOpacity={0.18} className="si-pulse" />
              <circle cx={X(asOfDay)} cy={Y(nowValue)} r={4.2} fill={accent} stroke="var(--app-canvas-via)" strokeWidth={1.6} />
            </g>
          ) : null}

          {[...oneoffDays.entries()].map(([day]) => (
            <rect
              key={day}
              x={X(day) - 3.2}
              y={geo.padT + geo.ih - 3.2}
              width={6.4}
              height={6.4}
              transform={`rotate(45 ${X(day)} ${geo.padT + geo.ih})`}
              fill="var(--app-canvas-via)"
              stroke="var(--foreground)"
              strokeOpacity={0.7}
              strokeWidth={1.2}
            />
          ))}

          {labels.map((l) => (
            <g key={l.sub}>
              <text x={geo.padL + geo.iw + 8} y={l.y + 1} style={{ fontSize: l.strong ? 11.5 : 10.5, fontWeight: l.strong ? 700 : 600, fill: l.strong ? l.color : "var(--chart-label)" }}>
                {l.text}
              </text>
              <text x={geo.padL + geo.iw + 8} y={l.y + 11} className="si-mono" style={{ fontSize: 8, letterSpacing: "0.12em", fill: "var(--chart-axis)" }}>
                {l.sub.toUpperCase()}
              </text>
            </g>
          ))}

          {tip ? (
            <g pointerEvents="none">
              <line x1={X(tip.day)} x2={X(tip.day)} y1={geo.padT} y2={geo.padT + geo.ih} stroke="var(--foreground)" strokeOpacity={0.35} />
              {tipValue != null ? <circle cx={X(tip.day)} cy={Y(tipValue)} r={3.6} fill={accent} stroke="var(--app-canvas-via)" strokeWidth={1.4} /> : null}
              <circle cx={X(tip.day)} cy={Y(tip.usual)} r={2.6} fill="var(--foreground)" fillOpacity={0.7} />
            </g>
          ) : null}
        </svg>
      ) : null}

      {tip ? (
        <div
          className="pointer-events-none absolute top-1 z-10 w-[188px] rounded-lg border border-chart-border p-2.5 text-[11px] shadow-xl backdrop-blur-md"
          style={{
            background: "var(--si-tooltip-bg)",
            left: clamp(X(tip.day) + (tip.day > D * 0.6 ? -200 : 12), 0, Math.max(0, w - 190)),
          }}
        >
          <p className="si-mono mb-1.5 text-[9px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
            {short} {tip.day}
          </p>
          {tipValue != null ? (
            <TipRow label={tip.actual != null ? "This month" : "On course"} value={compactMoney(tipValue, symbol)} color={accent} strong />
          ) : null}
          {pace.usual.months > 0 ? <TipRow label="Usual by this day" value={compactMoney(tip.usual, symbol)} /> : null}
          {pace.last.month ? <TipRow label={`${lastName} by this day`} value={compactMoney(tip.last, symbol)} /> : null}
          {tipValue != null && tip.usual > 0 ? (
            <p className="mt-1.5 border-t border-chart-border pt-1.5 text-[10.5px] text-muted-foreground">
              <span className="font-semibold" style={{ color: tipValue > tip.usual ? UP : DOWN }}>
                {tipValue > tip.usual ? "+" : "-"}
                {compactMoney(Math.abs(tipValue - tip.usual), symbol)}
              </span>{" "}
              against usual
            </p>
          ) : null}
          {tip.oneoffs.map((o, i) => (
            <p key={i} className="mt-1 truncate text-[10.5px] text-muted-foreground">
              ◆ {o.name} <span className="font-semibold text-foreground">{compactMoney(o.amount, symbol)}</span>
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TipRow({ label, value, color, strong }: { label: string; value: string; color?: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[1.5px]">
      <span className="flex items-center gap-1.5 truncate text-muted-foreground">
        {color ? <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: color }} /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-foreground/40" />}
        {label}
      </span>
      <span className={cn("tabular-nums", strong ? "font-bold text-foreground" : "font-medium text-foreground/80")}>{value}</span>
    </div>
  );
}

/* ── category pace ────────────────────────────────────────────────────── */

function CategoryRow({ c, symbol, started, index, onOpen }: { c: PaceCategory; symbol: string; started: boolean; index: number; onOpen: () => void }) {
  const core = c.everyday + c.bills;
  const scale = Math.max(c.spent, c.projected, c.usualMonth, 1e-9) * 1.04;
  const pct = (v: number) => `${clamp((v / scale) * 100, 0, 100)}%`;
  const judged = started && (c.usualByNow > 0 || c.everyday > 0) && (c.cadence.type !== "bills" || c.status !== "normal");
  const tone = c.status === "normal" ? undefined : STATUS_COLOR[c.status];
  const lumpy = c.cadence.type === "cycle" || c.cadence.type === "seasonal" || c.cadence.type === "occasional";
  return (
    <motion.button
      type="button"
      onClick={onOpen}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: EASE_OUT, delay: 0.25 + Math.min(index, 12) * 0.025 }}
      className="group grid w-full grid-cols-[minmax(0,1.25fr)_minmax(0,1.5fr)_64px_84px_84px] items-center gap-x-3 rounded-lg px-2 py-[7px] text-left transition-colors hover:bg-foreground/[0.045] max-sm:grid-cols-[minmax(0,1fr)_64px_84px]"
      title={`See ${c.name} transactions this month`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: c.color }} />
        <span className="min-w-0 truncate text-[12px] font-medium text-foreground">{c.name}</span>
        <span
          className={cn(
            "si-mono hidden shrink-0 rounded-full border px-1.5 py-[2px] text-[8px] font-semibold uppercase leading-none tracking-[0.1em] md:inline",
            lumpy ? "border-foreground/25 text-foreground/80" : "border-chart-border text-muted-foreground",
          )}
        >
          {c.cadence.label}
        </span>
      </span>

      <span className="relative h-[14px] max-sm:hidden" aria-hidden>
        <span className="absolute inset-x-0 top-1/2 h-[6px] -translate-y-1/2 rounded-full bg-foreground/[0.06]" />
        {c.projected > c.spent ? (
          <span
            className="absolute top-1/2 h-[6px] -translate-y-1/2 rounded-full"
            style={{ left: 0, width: pct(c.projected), background: `repeating-linear-gradient(90deg, ${c.color}55 0 3px, transparent 3px 6px)` }}
          />
        ) : null}
        {c.oneoffs > 0 ? (
          <span className="absolute top-1/2 h-[6px] -translate-y-1/2 rounded-full" style={{ left: 0, width: pct(c.spent), background: c.color, opacity: 0.38 }} />
        ) : null}
        <motion.span
          className="absolute top-1/2 h-[6px] -translate-y-1/2 rounded-full"
          style={{ left: 0, background: c.color }}
          initial={{ width: 0 }}
          animate={{ width: pct(Math.max(0, core)) }}
          transition={{ duration: 0.7, ease: EASE_OUT, delay: 0.3 + Math.min(index, 12) * 0.025 }}
        />
        {c.usualCoreByNow > 0 && started ? (
          <span className="absolute top-0 h-full w-[2px] rounded-full bg-foreground" style={{ left: pct(c.usualCoreByNow) }} title="Usual by now" />
        ) : null}
        {c.usualMonth > 0 ? (
          <span className="absolute top-[2px] h-[10px] w-px bg-foreground/35" style={{ left: pct(c.usualMonth) }} title="A usual month" />
        ) : null}
      </span>

      <span className="text-right text-[12px] font-semibold tabular-nums text-foreground">{compactMoney(c.spent, symbol)}</span>

      <span className="text-right text-[11px] tabular-nums">
        {judged ? (
          Math.abs(c.delta) < 1 || c.status === "normal" ? (
            <span className="text-muted-foreground">on pace</span>
          ) : (
            <span className="font-semibold" style={{ color: tone }}>
              {c.delta > 0 ? "+" : "-"}
              {compactMoney(Math.abs(c.delta), symbol)}
            </span>
          )
        ) : c.oneoffs > 0 ? (
          <span className="text-muted-foreground">one-off</span>
        ) : c.cadence.type === "bills" && c.bills > 0 ? (
          <span className="text-muted-foreground">paid</span>
        ) : (
          <span className="text-muted-foreground/50">-</span>
        )}
      </span>

      <span className="text-right text-[11px] tabular-nums text-muted-foreground max-sm:hidden">
        <span className="font-medium text-foreground/85">{compactMoney(c.projected, symbol)}</span>
      </span>
    </motion.button>
  );
}

/* ── right column ─────────────────────────────────────────────────────── */

function PlanCard({
  pace,
  plan,
  symbol,
  target,
  onTargetChange,
}: {
  pace: MonthPace;
  plan: PacePlan;
  symbol: string;
  target: number | null;
  onTargetChange: (v: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const name = monthName(pace.month);
  const over = plan.status === "over";
  const color = over ? UP : plan.status === "tight" ? WARM : DOWN;
  const goalText = plan.source === "target" ? `your ${compactMoney(plan.goal, symbol)} target` : `a usual ${name} of ${compactMoney(plan.goal, symbol)}`;
  const scale = Math.max(plan.goal, plan.committed, 1e-9);
  const seg = (v: number) => `${clamp((v / scale) * 100, 0, 100)}%`;
  const set = pace.projection.oneoffsExpected + pace.projection.oneoffsUsual;

  const commit = () => {
    const v = parseFloat(draft.replace(/[^0-9.]/g, ""));
    onTargetChange(Number.isFinite(v) && v > 0 ? Math.round(v) : null);
    setEditing(false);
  };

  return (
    <section
      className="relative shrink-0 overflow-hidden rounded-xl border p-4"
      style={{ borderColor: `${color}55`, background: `linear-gradient(160deg, ${color}1c, transparent 62%)` }}
    >
      <div className="flex items-start justify-between gap-2">
        <Eyebrow>{pace.daysLeft === 0 ? "Month closed" : over ? "Past the goal" : "Safe to spend"}</Eyebrow>
        {editing ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              commit();
            }}
          >
            <input
              autoFocus
              inputMode="numeric"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              placeholder="Monthly target"
              aria-label="Monthly spend target"
              className="h-6 w-[108px] rounded-md border border-chart-border bg-transparent px-2 text-[11px] tabular-nums text-foreground outline-none focus:border-foreground/40"
            />
          </form>
        ) : (
          <span className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setDraft(target != null ? String(Math.round(target)) : "");
                setEditing(true);
              }}
              className="inline-flex h-6 items-center gap-1 rounded-full border border-chart-border px-2 text-[10px] font-semibold text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <Target className="h-3 w-3" />
              {target != null ? `${compactMoney(target, symbol)} target` : "Set a target"}
            </button>
            {target != null ? (
              <button
                type="button"
                onClick={() => onTargetChange(null)}
                aria-label="Clear the target"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-chart-border text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </span>
        )}
      </div>

      {pace.daysLeft === 0 ? (
        <p className="mt-3 text-[34px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-foreground">
          <Money value={pace.spent.total} symbol={symbol} />
        </p>
      ) : over ? (
        <p className="mt-3 text-[34px] font-semibold leading-none tracking-[-0.03em] tabular-nums" style={{ color }}>
          <Money value={Math.abs(plan.room)} symbol={symbol} />
          <span className="ml-2 text-[12px] font-medium tracking-normal text-muted-foreground">over</span>
        </p>
      ) : (
        <p className="mt-3 flex items-baseline gap-2 text-[34px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-foreground">
          <span style={{ color }}>
            <Money value={plan.perDay ?? 0} symbol={symbol} />
          </span>
          <span className="text-[12px] font-medium tracking-normal text-muted-foreground">
            a day for {plan.daysLeft} day{plan.daysLeft === 1 ? "" : "s"}
          </span>
        </p>
      )}

      <p className="mt-2.5 text-[11.5px] leading-[1.5] text-muted-foreground [text-wrap:pretty]">
        {pace.daysLeft === 0 ? (
          <>
            {name} is fully loaded. {plan.goal > 0 ? `Against ${goalText}.` : ""}
          </>
        ) : over ? (
          <>
            What is spent and what is still owed already pass {goalText}. Everyday spend from here adds to the gap.
          </>
        ) : (
          <>
            Everyday spend at that rate lands the month on {goalText}.
            {plan.usualPerDay != null && plan.pacePerDay != null ? (
              <>
                {" "}
                These days usually cost <span className="font-semibold text-foreground">{compactMoney(plan.usualPerDay, symbol)}</span> a day
                {Math.abs(plan.pacePerDay - plan.usualPerDay) > Math.max(1, plan.usualPerDay * 0.05) ? (
                  <>
                    , and at this month&rsquo;s pace{" "}
                    <span className="font-semibold" style={{ color: plan.pacePerDay > plan.usualPerDay ? UP : DOWN }}>
                      {compactMoney(plan.pacePerDay, symbol)}
                    </span>
                  </>
                ) : null}
                .
              </>
            ) : null}
          </>
        )}
      </p>

      {plan.goal > 0 ? (
        <div className="mt-3.5">
          <div className="relative flex h-[7px] overflow-hidden rounded-full bg-foreground/[0.07]">
            <span className="h-full" style={{ width: seg(pace.spent.total), background: "var(--foreground)", opacity: 0.85 }} />
            <span className="h-full" style={{ width: seg(pace.projection.billsDue), background: "var(--foreground)", opacity: 0.4 }} />
            <span className="h-full" style={{ width: seg(set), background: "var(--foreground)", opacity: 0.2 }} />
            {!over ? <span className="h-full" style={{ width: seg(Math.max(0, plan.room)), background: color, opacity: 0.75 }} /> : null}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
            <Key shade={0.85} label="Spent" value={compactMoney(pace.spent.total, symbol)} />
            {pace.projection.billsDue > 0 ? <Key shade={0.4} label="Bills due" value={compactMoney(pace.projection.billsDue, symbol)} /> : null}
            {set > 0 ? <Key shade={0.2} label="One-offs" value={compactMoney(set, symbol)} /> : null}
            {!over && pace.daysLeft > 0 ? <Key color={color} label="Free" value={compactMoney(Math.max(0, plan.room), symbol)} /> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Key({ shade, color, label, value }: { shade?: number; color?: string; label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-1.5 w-1.5 rounded-full" style={color ? { background: color } : { background: "var(--foreground)", opacity: shade }} />
      {label} <span className="font-semibold tabular-nums text-foreground/90">{value}</span>
    </span>
  );
}

function InsightCard({ insight, onOpen }: { insight: PaceInsight; onOpen?: () => void }) {
  const color = insight.color ?? (insight.tone === "warn" ? WARM : insight.tone === "good" ? DOWN : "var(--chart-axis)");
  const body = (
    <>
      <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: color, boxShadow: insight.tone === "info" ? undefined : `0 0 8px ${color}` }} />
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-semibold leading-snug text-foreground [text-wrap:pretty]">{insight.title}</span>
        <span className="mt-1 block text-[11px] leading-[1.45] text-muted-foreground [text-wrap:pretty]">{insight.body}</span>
      </span>
    </>
  );
  const cls = "flex w-full items-start gap-2.5 rounded-xl border border-chart-border bg-chart-surface p-3 text-left";
  return onOpen ? (
    <button type="button" onClick={onOpen} className={cn(cls, "transition-colors hover:bg-foreground/[0.045]")}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function BillRow({ bill, symbol, asOfDay, onOpen }: { bill: PaceBill; symbol: string; asOfDay: number; onOpen: () => void }) {
  const icon =
    bill.status === "paid" ? (
      <span className="flex h-4 w-4 items-center justify-center rounded-full" style={{ background: `${DOWN}26`, color: DOWN }}>
        <Check className="h-2.5 w-2.5" strokeWidth={3.2} />
      </span>
    ) : bill.status === "late" ? (
      <span className="flex h-4 w-4 items-center justify-center rounded-full" style={{ background: `${WARM}26`, color: WARM }}>
        <AlertTriangle className="h-2.5 w-2.5" strokeWidth={2.6} />
      </span>
    ) : (
      <span className={cn("block h-4 w-4 rounded-full border", bill.status === "missed" ? "border-dashed border-foreground/25" : "border-foreground/45")} />
    );
  const when =
    bill.status === "paid"
      ? "paid"
      : bill.status === "late"
        ? `usually by the ${ordinal(bill.day)}`
        : bill.status === "missed"
          ? "did not come"
          : bill.catchUp
            ? "last month's came late, this one is still due"
            : `around the ${ordinal(Math.max(bill.day, Math.min(asOfDay + 1, 31)))}`;
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-[5px] text-left transition-colors hover:bg-foreground/[0.045]">
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[11.5px] font-medium", bill.status === "missed" ? "text-muted-foreground" : "text-foreground")}>{bill.name}</span>
        <span className="block truncate text-[10px] text-muted-foreground">
          {bill.subcategory} · {when}
        </span>
      </span>
      <span className={cn("shrink-0 text-[11.5px] font-semibold tabular-nums", bill.status === "paid" ? "text-foreground" : "text-muted-foreground")}>
        {bill.status === "paid" ? compactMoney(bill.paid, symbol) : `~${compactMoney(bill.amount, symbol)}`}
      </span>
    </button>
  );
}

/* ── the view ─────────────────────────────────────────────────────────── */

export function MonthPaceView({
  pace,
  symbol,
  target,
  padded = false,
  loading = false,
  onTargetChange,
  onClose,
  onOpen,
}: {
  pace: MonthPace;
  symbol: string;
  target: number | null;
  /** Full screen: the view carries its own page margins. */
  padded?: boolean;
  loading?: boolean;
  onTargetChange: (v: number | null) => void;
  onClose: () => void;
  onOpen: (target: PaceOpenTarget) => void;
}) {
  const reduce = useReducedMotion();
  const said = useMemo(() => describePace(pace, symbol, { target }), [pace, symbol, target]);
  const [allBills, setAllBills] = useState(false);
  const name = monthName(pace.month);
  const year = pace.month.slice(0, 4);
  const lastName = monthName(pace.last.month, "short");
  const started = pace.asOfDay > 0;
  const closed = started && pace.daysLeft === 0;
  const accent = !started || closed ? "var(--foreground)" : STATUS_COLOR[pace.pace.status];
  const chartAccent = !started || closed ? "#9AA4B2" : STATUS_COLOR[pace.pace.status];
  const p = pace.projection;

  const bills = allBills ? pace.bills : pace.bills.slice(0, 6);
  const paidCount = pace.bills.filter((b) => b.status === "paid").length;
  const rows = pace.categories;
  const lumps = [
    ...pace.oneoffs.seen.filter((o) => o.amount > 0).slice(0, 4).map((o) => ({
      key: `seen-${o.subcategory}-${o.date}-${o.amount}`,
      state: "landed" as const,
      title: o.name,
      sub: `${o.subcategory}${o.cadence ? ` · ${o.cadence.label.toLowerCase()}` : ""}`,
      amount: compactMoney(o.amount, symbol),
      category: o.category,
      subcategory: o.subcategory,
    })),
    ...pace.oneoffs.expected.map((w) => ({
      key: `exp-${w.subcategory}`,
      state: "likely" as const,
      title: w.subcategory,
      sub: `${w.cadence.label}${w.last ? ` · last ${monthName(w.last, "short")} ${w.last.slice(0, 4)}` : ""}`,
      amount: `~${compactMoney(w.amount, symbol)}`,
      category: w.category,
      subcategory: w.subcategory,
    })),
    ...pace.oneoffs.possible.map((w) => ({
      key: `pos-${w.subcategory}`,
      state: "possible" as const,
      title: w.subcategory,
      sub: `${w.cadence.label}${w.last ? ` · last ${monthName(w.last, "short")} ${w.last.slice(0, 4)}` : ""} · ${formatPct(w.probability)} chance`,
      amount: `~${compactMoney(w.amount, symbol)}`,
      category: w.category,
      subcategory: w.subcategory,
    })),
  ];

  const build: { label: string; value: number; note?: string }[] = [
    { label: "Spent so far", value: pace.spent.total },
    { label: "Everyday spend still to come", value: p.everyday, note: p.carry > 0 && started ? "leaning on this month's pace" : "a usual rest of the month" },
    { label: "Bills still due", value: p.billsDue },
    { label: "Large payments likely", value: p.oneoffsExpected },
    { label: "Smaller one-offs, most months", value: p.oneoffsUsual },
  ].filter((r, i) => i === 0 || r.value > 0);

  return (
    <motion.div
      data-si-stage
      role="dialog"
      aria-label={`${name} ${year}, month in progress`}
      className={cn(
        "absolute z-30 flex flex-col overflow-hidden bg-[var(--app-canvas-via)]",
        padded ? "inset-0 px-6 py-5 sm:px-10" : "inset-y-0 -inset-x-4 px-4",
      )}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.99, transition: { duration: 0.22, ease: "easeIn" } }}
      transition={{ duration: 0.45, ease: EASE_OUT }}
    >
      {/* Header */}
      <div className="relative flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 pb-3.5">
        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-chart-border bg-foreground/[0.03] text-muted-foreground transition-all hover:-translate-x-0.5 hover:bg-foreground/[0.07] hover:text-foreground"
          aria-label="Back to the chart"
          title="Back to the chart (Esc)"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <div className="min-w-0">
          <Eyebrow>
            {!started ? "Month ahead" : closed ? "Month closed" : `Month in progress · day ${pace.asOfDay} of ${pace.daysInMonth}`}
          </Eyebrow>
          <p className="mt-1 whitespace-nowrap text-[19px] font-semibold leading-[24px] tracking-[-0.02em] text-foreground">
            {name} {year}
          </p>
        </div>
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold leading-none"
          style={{ background: started && !closed ? `${chartAccent}22` : "var(--chart-muted)", color: accent }}
        >
          {started && !closed ? <span className="h-1.5 w-1.5 rounded-full" style={{ background: chartAccent, boxShadow: `0 0 8px ${chartAccent}` }} /> : null}
          {said.verdict.title}
        </span>

        <div className="ml-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden flex flex-wrap items-center justify-end gap-1.5 max-sm:ml-0 max-sm:w-full max-sm:flex-nowrap max-sm:justify-start max-sm:overflow-x-auto">
          {pace.accounts.map((a) => (
            <span
              key={a.id}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-chart-border bg-foreground/[0.03] px-2.5 py-1 text-[10.5px] leading-none text-muted-foreground"
              title={`Usually ${formatPct(a.share)} of your spend`}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ background: a.status === "current" ? DOWN : a.status === "behind" ? WARM : "var(--chart-axis)" }}
              />
              <span className="text-foreground/90">{a.name}</span>
              {a.status === "missing" ? "not loaded yet" : `through the ${ordinal(a.throughDay)}`}
              {a.pending > 0 ? ` · ${a.pending} pending` : ""}
            </span>
          ))}
        </div>
        {loading ? <div className="si-loading-bar pointer-events-none absolute inset-x-0 bottom-1 h-px" /> : null}
      </div>

      <div className="scrollbar-slim grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto overscroll-contain lg:grid-cols-[minmax(0,1fr)_372px] lg:overflow-hidden">
        {/* Left: numbers, pace, categories */}
        <div className="flex min-w-0 flex-col gap-3.5 lg:min-h-0">
          <div className="grid shrink-0 grid-cols-2 gap-x-4 gap-y-4 md:grid-cols-4">
            <Stat
              label="Spent so far"
              foot={
                started ? (
                  <>
                    everyday {compactMoney(pace.spent.everyday, symbol)} · bills {compactMoney(pace.spent.bills, symbol)}
                    {pace.spent.oneoffs !== 0 ? ` · one-offs ${compactMoney(pace.spent.oneoffs, symbol)}` : ""}
                  </>
                ) : (
                  "nothing loaded yet"
                )
              }
            >
              <Money value={pace.spent.total} symbol={symbol} />
            </Stat>
            <Stat
              label={closed ? `${name} total` : `${name} projected`}
              foot={
                closed ? (
                  `a usual month is ${compactMoney(pace.usual.full.everyday + pace.usual.full.bills, symbol)} before one-offs`
                ) : (
                  <>
                    likely {compactMoney(p.low, symbol)} to {compactMoney(p.high, symbol)}
                    {p.typicalError != null ? ` · typical miss ${formatPct(p.typicalError)}` : ""}
                  </>
                )
              }
            >
              <span style={{ color: started && !closed ? chartAccent : undefined }}>
                <Money value={p.value} symbol={symbol} />
              </span>
            </Stat>
            <Stat
              label={lastName ? `vs ${lastName} by now` : "vs last month"}
              foot={
                started && pace.last.month ? (
                  <>
                    {lastName} had {compactMoney(pace.last.byNow.total, symbol)} by the {ordinal(pace.asOfDay)}, {compactMoney(pace.last.full.total, symbol)} in all
                  </>
                ) : pace.last.month ? (
                  `${lastName} ended at ${compactMoney(pace.last.full.total, symbol)}`
                ) : (
                  "no earlier month"
                )
              }
            >
              {started ? <Versus now={pace.spent.total} base={pace.last.byNow.total} /> : <span className="text-muted-foreground/50">-</span>}
            </Stat>
            <Stat
              label="vs usual by now"
              foot={
                started && pace.usual.months > 0 ? (
                  <>
                    usually {compactMoney(pace.usual.byNow.everyday + pace.usual.byNow.bills, symbol)} by now
                    {pace.pace.rank.of >= 3 ? ` · above ${pace.pace.rank.below} of ${pace.pace.rank.of} months` : ""}
                  </>
                ) : pace.usual.months > 0 ? (
                  `across the last ${pace.usual.months} months`
                ) : (
                  "needs a month of history"
                )
              }
            >
              {started ? (
                <Versus now={pace.spent.everyday + pace.spent.bills} base={pace.usual.byNow.everyday + pace.usual.byNow.bills} />
              ) : (
                <span className="text-muted-foreground/50">-</span>
              )}
            </Stat>
          </div>

          <p className="max-w-[86ch] shrink-0 text-[12.5px] leading-[1.5] text-muted-foreground [text-wrap:pretty]">
            <Parts parts={said.verdict.parts} />
          </p>

          <div className="chart-stage flex min-h-[210px] shrink-0 flex-col rounded-xl border border-chart-border bg-chart-surface p-3 lg:min-h-[210px] lg:flex-[1.15] lg:shrink" style={{ "--chart-aspect": "2.15" } as CSSProperties}>
            <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted-foreground">
              <span className="si-mono text-[9.5px] font-semibold uppercase tracking-[0.2em]">Pace, day by day</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-[2.5px] w-4 rounded-full" style={{ background: chartAccent }} /> {monthName(pace.month, "short")}
              </span>
              {pace.daysLeft > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0 w-4 border-t-2 border-dashed" style={{ borderColor: chartAccent }} /> on course
                </span>
              ) : null}
              {pace.usual.months > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0 w-4 border-t-2 border-dotted border-foreground/60" /> usual, with its normal range
                </span>
              ) : null}
              {pace.last.month ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-px w-4 bg-foreground/35" /> {lastName}
                </span>
              ) : null}
              <span className="ml-auto hidden xl:inline">Everyday spend and bills. One-offs are counted apart.</span>
            </div>
            <div className="chart-stage-frame min-h-0 flex-1">
              <PaceChart pace={pace} symbol={symbol} accent={chartAccent} />
            </div>
          </div>

          <div className="flex min-h-0 flex-col rounded-xl border border-chart-border bg-chart-surface p-2 lg:flex-1">
            <div className="grid shrink-0 grid-cols-[minmax(0,1.25fr)_minmax(0,1.5fr)_64px_84px_84px] gap-x-3 px-2 pb-1.5 pt-1 max-sm:grid-cols-[minmax(0,1fr)_64px_84px]">
              <Eyebrow>Category</Eyebrow>
              <Eyebrow className="max-sm:hidden">So far · usual by now · usual month</Eyebrow>
              <Eyebrow className="text-right">Spent</Eyebrow>
              <Eyebrow className="text-right">Pace</Eyebrow>
              <Eyebrow className="text-right max-sm:hidden">On course</Eyebrow>
            </div>
            <div className="scrollbar-slim min-h-0 flex-1 overscroll-contain lg:overflow-y-auto">
              {rows.map((c, i) => (
                <CategoryRow key={c.name} c={c} symbol={symbol} started={started} index={i} onOpen={() => onOpen({ name: c.name, level: "category" })} />
              ))}
              {rows.length === 0 ? <p className="px-2 py-6 text-center text-[12px] text-muted-foreground">No spend to compare yet</p> : null}
            </div>
          </div>
        </div>

        {/* Right: the plan and what stands out */}
        <div className="scrollbar-slim flex min-w-0 flex-col gap-2.5 pb-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pr-0.5">
          <PlanCard pace={pace} plan={said.plan} symbol={symbol} target={target} onTargetChange={onTargetChange} />
          <FocusCard kind="pace" />

          {said.insights.map((ins, i) => (
            <motion.div
              key={ins.id}
              className="shrink-0"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, ease: EASE_OUT, delay: 0.18 + i * 0.04 }}
            >
              <InsightCard insight={ins} onOpen={ins.category ? () => onOpen({ name: ins.category!, level: "category" }) : undefined} />
            </motion.div>
          ))}

          {pace.bills.length > 0 ? (
            <Card title="Bills" aside={`${paidCount} of ${pace.bills.length} paid`}>
              <div className="-mx-1.5">
                {bills.map((b) => (
                  <BillRow key={b.id} bill={b} symbol={symbol} asOfDay={pace.asOfDay} onOpen={() => onOpen({ name: b.subcategory, level: "subcategory" })} />
                ))}
              </div>
              {pace.bills.length > 6 ? (
                <button
                  type="button"
                  onClick={() => setAllBills((v) => !v)}
                  className="mt-1.5 text-[10.5px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                >
                  {allBills ? "Show fewer" : `Show all ${pace.bills.length}`}
                </button>
              ) : null}
            </Card>
          ) : null}

          {lumps.length > 0 ? (
            <Card title="Large and occasional" aside="kept out of the pace">
              <div className="-mx-1.5">
                {lumps.map((l) => (
                  <button
                    key={l.key}
                    type="button"
                    onClick={() => onOpen({ name: l.subcategory, level: "subcategory" })}
                    className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-[5px] text-left transition-colors hover:bg-foreground/[0.045]"
                  >
                    <span
                      className={cn("h-2 w-2 shrink-0 rotate-45 rounded-[1.5px] border", l.state === "landed" ? "border-transparent bg-foreground" : l.state === "likely" ? "border-foreground/80" : "border-dashed border-foreground/45")}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11.5px] font-medium text-foreground">{l.title}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{l.sub}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className={cn("block text-[11.5px] font-semibold tabular-nums", l.state === "landed" ? "text-foreground" : "text-muted-foreground")}>{l.amount}</span>
                      <span className="si-mono block text-[8px] uppercase tracking-[0.12em] text-muted-foreground">{l.state}</span>
                    </span>
                  </button>
                ))}
              </div>
            </Card>
          ) : null}

          {!closed ? (
            <Card title={`How ${compactMoney(p.value, symbol)} is built`}>
              <div className="space-y-1.5">
                {build.map((r) => (
                  <div key={r.label} className="flex items-baseline justify-between gap-3 text-[11.5px]">
                    <span className="min-w-0 truncate text-muted-foreground">
                      {r.label}
                      {r.note ? <span className="text-muted-foreground/60"> · {r.note}</span> : null}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-foreground">{compactMoney(r.value, symbol)}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2.5 border-t border-chart-border pt-2 text-[10.5px] leading-[1.45] text-muted-foreground [text-wrap:pretty]">
                {pace.historyMonths === 0
                  ? "There is no earlier month to compare with yet, so this is the month's own run-rate."
                  : `Built from the same days of your last ${pace.usual.months} month${pace.usual.months === 1 ? "" : "s"}, each account cut at the day it is loaded to. A school term or a holiday is counted once, never multiplied.`}
              </p>
            </Card>
          ) : null}
        </div>
      </div>
    </motion.div>
  );
}
