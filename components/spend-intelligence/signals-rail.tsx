"use client";

import { useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUpRight,
  CalendarClock,
  PieChart,
  Scale,
  Target,
  TrendingDown,
  TrendingUp,
  Zap,
} from "lucide-react";
import {
  compactMoney,
  formatPct,
  type LayerDelta,
  type Signal,
  type SignalAction,
  type WindowComparison,
} from "@/lib/analytics/spend-signals";
import { cn } from "@/lib/utils";
import { surfaceColor } from "./morph-chart";
import { FocusCard } from "@/components/edition/surfaces";

function CardShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border border-chart-border bg-chart-surface p-3", className)}>
      {children}
    </section>
  );
}

function CardTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2.5 flex items-baseline justify-between gap-2">
      <h3 className="si-mono text-[9.5px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">{children}</h3>
      {aside ? <span className="truncate text-[10px] text-muted-foreground">{aside}</span> : null}
    </div>
  );
}

function MoverRow({
  m,
  max,
  symbol,
  surface,
  diverging,
  total,
  onClick,
  onHover,
}: {
  m: LayerDelta;
  max: number;
  symbol: string;
  surface: "light" | "dark";
  diverging: boolean;
  total: number;
  onClick?: () => void;
  onHover: (name: string | null) => void;
}) {
  const c = surfaceColor(m.color, surface);
  const up = m.delta > 0;
  const frac = diverging ? Math.abs(m.delta) / max : m.current / max;
  const Row = onClick ? "button" : "div";
  return (
    <Row
      {...(onClick ? { type: "button" as const, onClick } : {})}
      onPointerEnter={() => onHover(m.name)}
      onPointerLeave={() => onHover(null)}
      title={onClick ? `Show only ${m.name}` : undefined}
      className={cn(
        "group grid w-full grid-cols-[minmax(0,5.75rem)_minmax(0,1fr)_3.5rem] items-center gap-2 rounded-md px-1 py-[5px] text-left",
        onClick && "transition-colors hover:bg-chart-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0BC18D]/60",
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: c }} />
        <span className="truncate text-[11.5px] font-medium text-foreground">{m.name}</span>
      </span>
      {diverging ? (
        <span className="relative h-[7px]">
          <span className="absolute inset-y-[-3px] left-1/2 w-px bg-chart-border" />
          <motion.span
            className={cn("absolute inset-y-0 rounded-[2px]", up ? "left-1/2 bg-[#FF5A5A]" : "right-1/2 bg-[#0BC18D]")}
            initial={{ width: 0 }}
            animate={{ width: `${Math.max(1.5, frac * 50)}%` }}
            transition={{ type: "spring", stiffness: 180, damping: 26 }}
          />
        </span>
      ) : (
        <span className="relative h-[7px] overflow-hidden rounded-[2px] bg-chart-muted">
          <motion.span
            className="absolute inset-y-0 left-0 rounded-[2px]"
            style={{ background: c }}
            initial={{ width: 0 }}
            animate={{ width: `${Math.max(1.5, frac * 100)}%` }}
            transition={{ type: "spring", stiffness: 180, damping: 26 }}
          />
        </span>
      )}
      <span
        className={cn(
          "text-right text-[11px] font-semibold tabular-nums",
          diverging ? (up ? "text-[#FF6B6B]" : "text-[#0BC18D]") : "text-foreground",
        )}
      >
        {diverging
          ? `${up ? "+" : "-"}${compactMoney(Math.abs(m.delta), symbol)}`
          : total > 0
            ? formatPct(m.current / total)
            : ""}
      </span>
    </Row>
  );
}

const KIND_ICON: Record<Signal["kind"], typeof Zap> = {
  spike: Zap,
  deficit: Scale,
  surplus: Scale,
  season: CalendarClock,
  share: PieChart,
  streak: TrendingUp,
};

function SignalCard({
  signal,
  surface,
  onAction,
}: {
  signal: Signal;
  surface: "light" | "dark";
  onAction: (a: SignalAction) => void;
}) {
  const Icon = signal.kind === "streak" && signal.tone === "good" ? TrendingDown : KIND_ICON[signal.kind];
  const accent =
    signal.color != null
      ? surfaceColor(signal.color, surface)
      : signal.tone === "warn"
        ? "#FF6B6B"
        : signal.tone === "good"
          ? "#0BC18D"
          : "#5DA9FF";
  const action = signal.action;
  const Shell = action ? "button" : "div";
  return (
    <Shell
      {...(action ? { type: "button" as const, onClick: () => onAction(action) } : {})}
      className={cn(
        "group relative flex w-full items-start gap-2.5 overflow-hidden rounded-xl border border-chart-border bg-chart-surface p-3 text-left",
        action &&
          "transition-colors hover:bg-chart-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0BC18D]/60",
      )}
    >
      <span className="absolute inset-y-0 left-0 w-[2px]" style={{ background: accent }} />
      <span
        className="mt-px grid h-6 w-6 shrink-0 place-items-center rounded-md"
        style={{ background: `color-mix(in srgb, ${accent} 14%, transparent)`, color: accent }}
      >
        <Icon className="h-3.5 w-3.5" strokeWidth={2.2} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-2">
          <span className="text-[12px] font-semibold leading-snug text-foreground">{signal.title}</span>
          {signal.metric ? (
            <span className="shrink-0 text-[11.5px] font-bold leading-snug tabular-nums" style={{ color: accent }}>
              {signal.metric}
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{signal.body}</span>
      </span>
      {action ? (
        <ArrowUpRight className="absolute bottom-2 right-2 h-3 w-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
      ) : null}
    </Shell>
  );
}

export interface PlanInput {
  /** What gets trimmed, e.g. "discretionary spend". */
  leverLabel: string;
  /** Average of the lever per period over the focus window. */
  leverAvg: number;
  /** Average total spend per period. */
  avg: number;
  incomeAvg: number | null;
  unit: string;
  /** Periods in a year (12 for months). */
  perYear: number;
  /** Current target per period, if any. */
  target: number | null;
  onSetTarget: (perPeriod: number | null) => void;
}

function PlanCard({ plan, symbol }: { plan: PlanInput; symbol: string }) {
  const [pct, setPct] = useState(10);
  const saving = (plan.leverAvg * pct) / 100;
  const next = Math.max(0, plan.avg - saving);
  const netNow = plan.incomeAvg != null ? plan.incomeAvg - plan.avg : null;
  const netNext = plan.incomeAvg != null ? plan.incomeAvg - next : null;
  return (
    <CardShell>
      <CardTitle aside={`trim ${plan.leverLabel}`}>Plan</CardTitle>
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={50}
          step={5}
          value={pct}
          onChange={(e) => setPct(Number(e.target.value))}
          aria-label={`Trim ${plan.leverLabel} by percent`}
          className="si-range h-4 min-w-0 flex-1"
          style={{ ["--si-fill" as string]: `${(pct / 50) * 100}%` }}
        />
        <span className="w-9 text-right text-[13px] font-bold tabular-nums text-foreground">{pct}%</span>
      </div>
      <p className="mt-2.5 text-[11.5px] leading-snug text-muted-foreground">
        Frees{" "}
        <span className="font-semibold text-[#0BC18D]">{compactMoney(saving, symbol)}</span> a {plan.unit},{" "}
        <span className="font-semibold text-foreground">{compactMoney(saving * plan.perYear, symbol)}</span> a year.
        {netNow != null && netNext != null ? (
          <>
            {" "}
            Net moves from{" "}
            <span className={cn("font-semibold", netNow < 0 ? "text-[#FF6B6B]" : "text-[#0BC18D]")}>
              {netNow < 0 ? "-" : "+"}
              {compactMoney(Math.abs(netNow), symbol)}
            </span>{" "}
            to{" "}
            <span className={cn("font-semibold", netNext < 0 ? "text-[#FF6B6B]" : "text-[#0BC18D]")}>
              {netNext < 0 ? "-" : "+"}
              {compactMoney(Math.abs(netNext), symbol)}
            </span>
            .
          </>
        ) : null}
      </p>
      <div className="mt-2.5 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => plan.onSetTarget(Math.round(next / 50) * 50)}
          disabled={pct === 0}
          className={cn(
            "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-lg text-[11px] font-bold transition-colors",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#F2C94C]",
            pct === 0
              ? "cursor-default bg-chart-muted text-muted-foreground/50"
              : "bg-[#F2C94C] text-[#1a1405] hover:bg-[#f7d669]",
          )}
        >
          <Target className="h-3.5 w-3.5" strokeWidth={2.4} />
          Set {compactMoney(Math.round(next / 50) * 50, symbol)} target
        </button>
        {plan.target != null ? (
          <button
            type="button"
            onClick={() => plan.onSetTarget(null)}
            className="h-7 shrink-0 rounded-lg border border-chart-border px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
          >
            Clear
          </button>
        ) : null}
      </div>
      {plan.target != null ? (
        <p className="mt-2 text-[10.5px] leading-snug text-muted-foreground">
          Target is {compactMoney(plan.target, symbol)} a {plan.unit}. Drag the gold line on the chart to adjust it.
        </p>
      ) : null}
    </CardShell>
  );
}

export function SignalsRail({
  cmp,
  priorLabel,
  signals,
  symbol,
  surface,
  canSolo,
  plan,
  onAction,
  onSolo,
  onEmphasis,
  className,
}: {
  cmp: WindowComparison;
  priorLabel: string | null;
  signals: Signal[];
  symbol: string;
  surface: "light" | "dark";
  canSolo: boolean;
  plan: PlanInput | null;
  onAction: (a: SignalAction) => void;
  onSolo: (name: string) => void;
  onEmphasis: (name: string | null) => void;
  className?: string;
}) {
  const diverging = cmp.movers.length > 0;
  const rows = (diverging ? cmp.movers : cmp.ranked).slice(0, 6);
  const max = diverging
    ? Math.max(...rows.map((m) => Math.abs(m.delta)), 1e-9)
    : Math.max(...rows.map((m) => m.current), 1e-9);

  return (
    <aside className={cn("scrollbar-slim flex min-h-0 flex-col gap-2.5 overflow-y-auto overscroll-contain pb-1", className)} aria-label="Signals">
      <FocusCard />
      {rows.length > 0 ? (
        <CardShell>
          <CardTitle aside={diverging && priorLabel ? `vs ${priorLabel}` : undefined}>
            {diverging ? "What moved" : "Where it went"}
          </CardTitle>
          <div className="-mx-1">
            {rows.map((m) => (
              <MoverRow
                key={m.name}
                m={m}
                max={max}
                symbol={symbol}
                surface={surface}
                diverging={diverging}
                total={cmp.total}
                onClick={canSolo ? () => onSolo(m.name) : undefined}
                onHover={onEmphasis}
              />
            ))}
          </div>
        </CardShell>
      ) : null}

      <AnimatePresence initial={false} mode="popLayout">
        {signals.map((s) => (
          <motion.div
            key={s.id}
            layout
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 320, damping: 30 }}
          >
            <SignalCard signal={s} surface={surface} onAction={onAction} />
          </motion.div>
        ))}
      </AnimatePresence>

      {plan && plan.leverAvg > 0 ? <PlanCard plan={plan} symbol={symbol} /> : null}
    </aside>
  );
}
