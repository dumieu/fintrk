"use client";

import type { ReactNode } from "react";
import { Pencil } from "lucide-react";
import {
  compactMoney,
  formatPct,
  periodLabel,
  type NarrativePart,
  type Projection,
} from "@/lib/analytics/spend-signals";
import { formatCurrencyInteger } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Sparkline } from "./controls";
import { useAnimatedNumber } from "./use-spring";

const UP = "text-[#FF6B6B]";
const DOWN = "text-[#0BC18D]";

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="si-mono truncate text-[9.5px] font-semibold uppercase leading-none tracking-[0.2em] text-muted-foreground">
      {children}
    </p>
  );
}

function Stat({
  label,
  children,
  foot,
  className,
  onClick,
  hint,
  onEdit,
  editActive = false,
}: {
  label: string;
  children: ReactNode;
  foot?: ReactNode;
  className?: string;
  onClick?: () => void;
  hint?: string;
  onEdit?: () => void;
  editActive?: boolean;
}) {
  const inner = (
    <>
      <Eyebrow>
        <span className={cn("inline-block max-w-full truncate align-bottom", onEdit && "pr-4")}>{label}</span>
        {onClick ? <span className="ml-1 text-foreground/70 transition-transform group-hover:translate-x-0.5"> ›</span> : null}
      </Eyebrow>
      <div className="flex items-end gap-2 text-[21px] font-semibold leading-none tracking-tight tabular-nums text-foreground">
        {children}
      </div>
      <div className="min-h-[13px] truncate text-[10.5px] leading-none text-muted-foreground">{foot}</div>
    </>
  );
  const cls = cn("flex min-w-0 flex-col justify-between gap-2 border-l border-chart-border pl-4", className);
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={hint}
        className={cn(cls, "group -my-1.5 rounded-r-lg py-1.5 text-left transition-colors hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground/30")}
      >
        {inner}
      </button>
    );
  }
  return (
    <div className={cn(cls, "relative")}>
      {onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label="Set household income"
          title="Set household income"
          className={cn(
            "absolute top-0 right-0 z-10 grid h-4 w-4 place-items-center rounded text-muted-foreground/80 transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
            editActive && "text-[#34E6B0]",
          )}
        >
          <Pencil className="h-2.5 w-2.5" strokeWidth={2.25} />
        </button>
      ) : null}
      {inner}
    </div>
  );
}

export interface HeroProps {
  label: string;
  subject?: string | null;
  total: number;
  pct: number | null;
  delta: number | null;
  avg: number;
  /** "month", "quarter", "day", "year". */
  unit: string;
  spark: readonly number[];
  /** Null when income cannot be compared with what is on screen. */
  incomeAvg: number | null;
  /** Fixed household income for this period. Replaces the per-period spend figure. */
  householdIncome?: number | null;
  onEditIncome?: () => void;
  projection: Projection | null;
  /** Opens the month in progress. */
  onProjectionClick?: () => void;
  narrative: NarrativePart[];
  currency: string;
  symbol: string;
  loading?: boolean;
}

export function Hero({
  label,
  subject,
  total,
  pct,
  delta,
  avg,
  unit,
  spark,
  incomeAvg,
  householdIncome = null,
  onEditIncome,
  projection,
  onProjectionClick,
  narrative,
  currency,
  symbol,
  loading = false,
}: HeroProps) {
  const incomeSet = householdIncome != null && householdIncome > 0;
  const shownTotal = useAnimatedNumber(total);
  const shownAvg = useAnimatedNumber(householdIncome != null && householdIncome > 0 ? householdIncome : avg);
  const net = incomeAvg != null ? incomeAvg - avg : null;
  const shownNet = useAnimatedNumber(net ?? 0);
  const ratio = incomeAvg != null && incomeAvg > 0 ? avg / incomeAvg : null;
  const up = (delta ?? 0) > 0;

  const yearDelta =
    projection?.yearProjected != null && projection.priorYearTotal != null && projection.priorYearTotal > 0
      ? (projection.yearProjected - projection.priorYearTotal) / projection.priorYearTotal
      : null;

  return (
    <div className={cn("grid shrink-0 grid-cols-1 gap-x-6 gap-y-4 transition-opacity lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]", loading && "opacity-60")}>
      <div className="min-w-0">
        <Eyebrow>
          Spent · {label}
          {subject ? <span className="text-foreground"> · {subject}</span> : null}
        </Eyebrow>
        <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-1">
          <p className="text-[40px] font-semibold leading-[0.95] tracking-[-0.035em] tabular-nums text-foreground">
            {formatCurrencyInteger(shownTotal, currency)}
          </p>
          {pct != null && delta != null ? (
            <span
              className={cn(
                "mb-[5px] inline-flex items-center gap-1 rounded-full px-2 py-[3px] text-[11.5px] font-bold leading-none tabular-nums",
                Math.abs(pct) < 0.005
                  ? "bg-chart-muted text-muted-foreground"
                  : up
                    ? "bg-[#FF5A5A]/12 text-[#FF6B6B]"
                    : "bg-[#0BC18D]/12 text-[#0BC18D]",
              )}
              title="Against the window of the same length right before"
            >
              {Math.abs(pct) < 0.005 ? "level" : `${up ? "▲" : "▼"} ${formatPct(pct, 1)}`}
              <span className="font-medium opacity-80">
                {up ? "+" : "-"}
                {compactMoney(Math.abs(delta), symbol)}
              </span>
            </span>
          ) : null}
        </div>
        <p className="mt-2.5 max-w-[64ch] text-[12.5px] leading-[1.5] text-muted-foreground [text-wrap:pretty]">
          {narrative.map((part, i) => (
            <span
              key={i}
              className={cn(
                part.tone === "strong" && "font-semibold text-foreground",
                part.tone === "up" && cn("font-semibold", UP),
                part.tone === "down" && cn("font-semibold", DOWN),
              )}
            >
              {part.text}
            </span>
          ))}
        </p>
      </div>

      <div className="grid min-w-0 grid-cols-3 gap-4 self-stretch">
        <Stat
          label={`Per ${unit}`}
          onEdit={onEditIncome}
          editActive={incomeSet}
          foot={incomeSet ? "household income" : spark.length > 1 ? `across ${spark.length} ${unit}s` : undefined}
        >
          {compactMoney(shownAvg, symbol)}
          <Sparkline
            values={spark}
            flat={incomeSet}
            width={54}
            height={18}
            className={cn("mb-px", incomeSet ? "text-[#34E6B0]" : "text-muted-foreground")}
            fill={!incomeSet}
          />
        </Stat>

        {net != null && ratio != null ? (
          <Stat
            label={`Net per ${unit}`}
            foot={
              <span className="flex items-center gap-1.5">
                <span className="relative h-1 w-12 shrink-0 overflow-hidden rounded-full bg-chart-muted">
                  <span
                    className={cn("absolute inset-y-0 left-0 rounded-full", ratio > 1 ? "bg-[#FF5A5A]" : "bg-[#0BC18D]")}
                    style={{ width: `${Math.min(100, ratio * 100)}%` }}
                  />
                </span>
                <span className="truncate">{formatPct(ratio)} of income</span>
              </span>
            }
          >
            <span className={net < 0 ? UP : DOWN}>
              {net < 0 ? "-" : "+"}
              {compactMoney(Math.abs(shownNet), symbol)}
            </span>
          </Stat>
        ) : (
          <Stat label={`Net per ${unit}`} foot={unit === "day" ? "monthly view and up" : "needs every category"}>
            <span className="text-muted-foreground/50">-</span>
          </Stat>
        )}

        {projection ? (
          <Stat
            label={`${periodLabel(projection.key, "short")} projected`}
            onClick={onProjectionClick}
            hint="See how this month is tracking"
            foot={
              projection.year && projection.yearProjected != null ? (
                <span className="truncate">
                  {projection.year} on pace for{" "}
                  <span className="font-semibold text-foreground">{compactMoney(projection.yearProjected, symbol)}</span>
                  {yearDelta != null && Math.abs(yearDelta) >= 0.005 ? (
                    <span className={cn("ml-1 font-semibold", yearDelta > 0 ? UP : DOWN)}>
                      {yearDelta > 0 ? "▲" : "▼"} {formatPct(yearDelta)}
                    </span>
                  ) : null}
                </span>
              ) : undefined
            }
          >
            {compactMoney(projection.value, symbol)}
            <span className="mb-[2px] text-[10.5px] font-medium tracking-normal text-muted-foreground">
              {compactMoney(projection.low, symbol)} to {compactMoney(projection.high, symbol)}
            </span>
          </Stat>
        ) : (
          <Stat label="Projection" foot="monthly view, every category">
            <span className="text-muted-foreground/50">-</span>
          </Stat>
        )}
      </div>
    </div>
  );
}
