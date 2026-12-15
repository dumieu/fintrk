"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { placeHoverCard } from "@/lib/smart-tooltip-position";
import { EditionClue } from "@/components/edition/surfaces";
import { Clock, Minus, Sparkles, TrendingDown, TrendingUp, Zap } from "lucide-react";
import {
  MOSAIC_UNIT,
  MOSAIC_WINDOW,
  tilePaint,
  type MosaicModel,
  type MosaicNode,
  type Mover,
  type NodeStats,
} from "@/lib/analytics/period-mosaic";
import { compactMoney, formatPct, periodLabel } from "@/lib/analytics/spend-signals";
import { cn } from "@/lib/utils";

const UP = "#FF7A7A";
const DOWN = "#3DDC97";

function deltaText(d: number): string {
  if (Math.abs(d) >= 9.995) return `${(1 + d).toFixed(0)}x`;
  return `${d > 0 ? "▲" : d < 0 ? "▼" : ""} ${formatPct(d)}`.trim();
}

function shortKey(key: string): string {
  if (/^\d{4}-\d{2}$/.test(key)) return periodLabel(key, "short").replace(/ (\d{2})(\d{2})$/, " ’$2");
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return periodLabel(key, "short");
  return periodLabel(key, "short");
}

function Compare({ label, delta, base, symbol }: { label: string; delta: number | null; base: number | null; symbol: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-foreground/[0.035] px-2.5 py-2 ring-1 ring-inset ring-foreground/[0.07]">
      <p className="si-mono truncate text-[8.5px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{label}</p>
      {delta != null ? (
        <p className="mt-1 text-[14px] font-semibold leading-none tabular-nums" style={{ color: Math.abs(delta) < 0.005 ? undefined : delta > 0 ? UP : DOWN }}>
          {Math.abs(delta) < 0.005 ? "Level" : deltaText(delta)}
        </p>
      ) : (
        <p className="mt-1 text-[14px] font-semibold leading-none text-muted-foreground/70">n/a</p>
      )}
      <p className="mt-1 truncate text-[10px] tabular-nums text-muted-foreground">
        {base != null ? `was ${compactMoney(base, symbol)}` : "no history"}
      </p>
    </div>
  );
}

function HistoryBars({
  values,
  keys,
  avg,
  cycleKey,
  color,
  running,
}: {
  values: number[];
  keys: string[];
  avg: number | null;
  cycleKey: string | null;
  color: string;
  running: boolean;
}) {
  const W = 300;
  const H = 58;
  const n = values.length;
  if (n < 2) return null;
  const max = Math.max(...values, avg ?? 0, 1e-9);
  const slot = W / n;
  const bw = Math.max(2, Math.min(16, slot * 0.62));
  const paint = tilePaint(color);
  const avgY = avg != null ? H - (avg / max) * (H - 6) : null;
  return (
    <div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} className="block overflow-visible" aria-hidden>
        <defs>
          <linearGradient id="si-tip-now" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={paint.edge} />
            <stop offset="100%" stopColor={paint.bottom} />
          </linearGradient>
        </defs>
        {values.map((v, k) => {
          const h = Math.max(v > 0 ? 2 : 1, (v / max) * (H - 6));
          const x = k * slot + (slot - bw) / 2;
          const now = k === n - 1;
          const cycle = keys[k] === cycleKey;
          return (
            <g key={keys[k]}>
              <rect
                x={x}
                y={H - h}
                width={bw}
                height={h}
                rx={Math.min(3, bw / 2)}
                fill={now ? "url(#si-tip-now)" : "currentColor"}
                className={now ? undefined : "text-foreground"}
                fillOpacity={now ? 1 : cycle ? 0.34 : 0.14}
                stroke={cycle ? "currentColor" : undefined}
                strokeOpacity={cycle ? 0.55 : undefined}
                strokeDasharray={now && running ? "2 2" : undefined}
                style={now ? { filter: `drop-shadow(0 0 6px ${paint.glow})` } : undefined}
              />
            </g>
          );
        })}
        {avgY != null ? (
          <>
            <line x1={0} x2={W} y1={avgY} y2={avgY} stroke="currentColor" className="text-foreground" strokeOpacity={0.5} strokeDasharray="3 3" />
            <text x={W} y={avgY - 3} textAnchor="end" className="fill-muted-foreground" style={{ fontSize: 8.5, fontWeight: 600, letterSpacing: "0.08em" }}>
              AVG
            </text>
          </>
        ) : null}
      </svg>
      <div className="si-mono mt-1 flex justify-between text-[8.5px] uppercase tracking-[0.12em] text-muted-foreground">
        <span>{shortKey(keys[0])}</span>
        <span className="text-foreground/80">{shortKey(keys[n - 1])}</span>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-[11px]">
      <span className="text-muted-foreground">{label}</span>
      <span className="truncate text-right font-medium tabular-nums text-foreground">{children}</span>
    </div>
  );
}

const TONE: Record<NodeStats["insight"]["tone"], { icon: typeof TrendingUp; color: string }> = {
  up: { icon: TrendingUp, color: UP },
  down: { icon: TrendingDown, color: DOWN },
  flat: { icon: Minus, color: "#9AA4B2" },
  new: { icon: Sparkles, color: "#B79CFF" },
  oneoff: { icon: Zap, color: "#F2C94C" },
  early: { icon: Clock, color: "#9AA4B2" },
};

export function MosaicTooltip({
  node,
  stats,
  model,
  symbol,
  clientX,
  clientY,
  kind,
  drivers = [],
  members = [],
}: {
  node: MosaicNode;
  stats: NodeStats;
  model: MosaicModel;
  symbol: string;
  clientX: number;
  clientY: number;
  kind: "leaf" | "category" | "more";
  drivers?: Mover[];
  members?: MosaicNode[];
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const g = model.granularity;
  const unit = MOSAIC_UNIT[g];
  const i = model.keys.length - 1;
  const key = model.keys[i];
  const running = model.progress < 1;
  const tone = TONE[stats.insight.tone];
  const ToneIcon = tone.icon;
  const paint = tilePaint(node.color);
  const width = 344;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      placeHoverCard(el, {
        anchorLeft: clientX,
        anchorRight: clientX,
        clientY,
        preferredWidth: width,
        gap: 18,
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
  }, [clientX, clientY, width, node.id, kind, drivers.length, members.length, stats.insight.text]);

  if (typeof document === "undefined") return null;

  const title =
    kind === "category" || node.subcategory === node.category ? node.category : node.subcategory;
  const eyebrow = kind === "category" ? "Category" : kind === "more" ? `${node.category} · smaller lines` : node.category;

  return createPortal(
    <div ref={ref} data-si-tip="" className="pointer-events-none fixed z-[300]" style={{ width }}>
    <motion.div
      role="tooltip"
      initial={{ opacity: 0, y: 6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 520, damping: 38, mass: 0.6 }}
      className="si-tooltip overflow-hidden rounded-[18px] border border-chart-border text-card-foreground"
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-24 opacity-70"
        style={{ background: `radial-gradient(120% 100% at 0% 0%, ${paint.glow}, transparent 70%)` }}
      />
      <div className="relative p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="si-mono flex items-center gap-1.5 truncate text-[9px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: `linear-gradient(160deg, ${paint.top}, ${paint.bottom})` }} />
              {eyebrow}
            </p>
            <p className="mt-1 truncate text-[15px] font-semibold tracking-tight text-foreground">{title}</p>
          </div>
          {stats.rankOf > 1 && kind !== "more" ? (
            <span className="si-mono shrink-0 rounded-full border border-chart-border px-2 py-0.5 text-[9.5px] font-semibold tabular-nums text-muted-foreground">
              #{stats.rank} of {stats.rankOf}
            </span>
          ) : null}
        </div>

        <div className="mt-2.5 flex items-end justify-between gap-3">
          <div>
            <p className="text-[28px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-foreground">
              {compactMoney(stats.amount, symbol)}
            </p>
            <p className="mt-1.5 text-[11px] tabular-nums text-muted-foreground">
              {formatPct(stats.share)} of {periodLabel(key, "short")}
              {running && model.progress >= 0.25 ? (
                <span className="text-foreground/80"> · on pace for {compactMoney(stats.pace, symbol)}</span>
              ) : null}
            </p>
          </div>
          {stats.record ? (
            <span className="max-w-[9.5rem] rounded-lg bg-foreground/[0.06] px-2 py-1 text-right text-[10px] font-medium leading-tight text-foreground/90 ring-1 ring-inset ring-foreground/10">
              {stats.record}
            </span>
          ) : null}
        </div>

        <div
          className="mt-3 flex gap-2.5 rounded-xl px-3 py-2.5 text-[11.5px] leading-snug text-foreground/90"
          style={{ background: `color-mix(in srgb, ${tone.color} 11%, transparent)`, boxShadow: `inset 2px 0 0 ${tone.color}` }}
        >
          <ToneIcon className="mt-px h-3.5 w-3.5 shrink-0" style={{ color: tone.color }} />
          <span>{stats.insight.text}</span>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-1.5">
          <Compare
            label={`vs ${model.keys[i - 1] ? shortKey(model.keys[i - 1]) : "prior"}`}
            delta={stats.prevDelta}
            base={stats.prev}
            symbol={symbol}
          />
          <Compare label={`vs ${MOSAIC_WINDOW[g]}-${unit.slice(0, 2)} avg`} delta={stats.avgDelta} base={stats.avg} symbol={symbol} />
          {stats.cycleKey ? (
            <Compare label={`vs ${shortKey(stats.cycleKey)}`} delta={stats.cycleDelta} base={stats.cycle} symbol={symbol} />
          ) : (
            <Compare label="Share shift" delta={null} base={null} symbol={symbol} />
          )}
        </div>

        <div className="mt-3.5 text-foreground">
          <HistoryBars
            values={stats.spark}
            keys={stats.sparkKeys}
            avg={stats.avg}
            cycleKey={stats.cycleKey}
            color={node.color}
            running={running}
          />
        </div>

        <div className="mt-3 space-y-1.5 border-t border-chart-border pt-3">
          {stats.usualShare != null ? (
            <Fact label="Share of spend">
              {formatPct(stats.share)}
              <span className="text-muted-foreground"> vs {formatPct(stats.usualShare)} usual</span>
              {stats.shareShift != null && Math.abs(stats.shareShift) >= 0.005 ? (
                <span style={{ color: stats.shareShift > 0 ? UP : DOWN }}>
                  {" "}
                  {stats.shareShift > 0 ? "+" : "-"}
                  {(Math.abs(stats.shareShift) * 100).toFixed(1)}pp
                </span>
              ) : null}
            </Fact>
          ) : null}
          {stats.count > 0 ? (
            <Fact label="Transactions">
              {stats.count}
              {stats.usualCount != null ? <span className="text-muted-foreground"> vs {stats.usualCount.toFixed(1)} usual</span> : null}
            </Fact>
          ) : null}
          {stats.avgTicket != null ? <Fact label="Average charge">{compactMoney(stats.avgTicket, symbol)}</Fact> : null}
          {Math.abs(stats.streak) >= 2 ? (
            <Fact label="Momentum">
              <span style={{ color: stats.streak > 0 ? UP : DOWN }}>
                {stats.streak > 0 ? "▲" : "▼"} {Math.abs(stats.streak)} {unit}s in a row
              </span>
            </Fact>
          ) : null}
          {stats.annualGap != null && Math.abs(stats.annualGap) >= 50 ? (
            <Fact label="Yearly impact at this pace">
              <span style={{ color: stats.annualGap > 0 ? UP : DOWN }}>
                {stats.annualGap > 0 ? "+" : "-"}
                {compactMoney(Math.abs(stats.annualGap), symbol)}
              </span>
            </Fact>
          ) : null}
          {node.largest ? (
            <Fact label="Largest charge">
              <span className="text-foreground/85">{node.largest.payee || "Charge"}</span> {compactMoney(node.largest.amount, symbol)}
            </Fact>
          ) : null}
        </div>

        {kind === "category" && drivers.length > 0 ? (
          <div className="mt-3 border-t border-chart-border pt-3">
            <p className="si-mono mb-1.5 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">What moved vs usual</p>
            <div className="space-y-1">
              {drivers.map((d) => (
                <div key={d.node.id} className="flex items-center gap-2 text-[11px]">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tilePaint(d.node.color).edge }} />
                  <span className="min-w-0 flex-1 truncate text-foreground/90">{d.node.subcategory}</span>
                  <span className="font-semibold tabular-nums" style={{ color: d.gap > 0 ? UP : DOWN }}>
                    {d.gap > 0 ? "+" : "-"}
                    {compactMoney(Math.abs(d.gap), symbol)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {kind === "more" && members.length > 0 ? (
          <div className="mt-3 border-t border-chart-border pt-3">
            <div className="space-y-1">
              {members.slice(0, 8).map((m) => (
                <div key={m.id} className="flex items-center gap-2 text-[11px]">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tilePaint(m.color).edge }} />
                  <span className="min-w-0 flex-1 truncate text-foreground/90">{m.subcategory}</span>
                  <span className="tabular-nums text-foreground">{compactMoney(Math.max(0, m.values[i] ?? 0), symbol)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {g === "month" && <EditionClue category={node.category} month={key} />}
        <p className={cn("mt-3 text-[10px] text-muted-foreground")}>Click to open the transactions</p>
      </div>
    </motion.div>
    </div>,
    document.body,
  );
}
