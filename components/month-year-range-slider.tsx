"use client";

import { useCallback, useId, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { chartControlClass } from "@/lib/chart-ui";
import { cn } from "@/lib/utils";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatMonthYearTick(key: string): string {
  const y = key.slice(2, 4);
  const m = parseInt(key.slice(5, 7), 10);
  return `${MONTHS[m - 1] ?? key} ${y}`;
}

function indexFromClientX(clientX: number, track: HTMLElement, count: number): number {
  const rect = track.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
  return Math.round(ratio * (count - 1));
}

/** Compact month-year range. Same chrome as the transaction amount slider. */
export function MonthYearRangeSlider({
  months,
  fromIndex,
  toIndex,
  onChange,
  className,
}: {
  months: readonly string[];
  fromIndex: number;
  toIndex: number;
  onChange: (next: { fromIndex: number; toIndex: number }) => void;
  className?: string;
}) {
  const id = useId().replace(/:/g, "");
  const trackRef = useRef<HTMLDivElement>(null);
  const count = months.length;
  const lo = count < 2 ? 0 : Math.max(0, Math.min(fromIndex, count - 1));
  const hi = Math.max(lo, Math.min(toIndex, count - 1));
  const leftPct = (lo / (count - 1)) * 100;
  const rightPct = (hi / (count - 1)) * 100;
  const active = count >= 2 && (lo > 0 || hi < count - 1);
  const fromLabel = count >= 2 ? formatMonthYearTick(months[lo] ?? "") : "";
  const toLabel = count >= 2 ? formatMonthYearTick(months[hi] ?? "") : "";

  const setFromClientX = useCallback(
    (clientX: number, thumb: "min" | "max") => {
      const el = trackRef.current;
      if (!el || count < 2) return;
      const idx = indexFromClientX(clientX, el, count);
      if (thumb === "min") onChange({ fromIndex: Math.min(idx, hi), toIndex: hi });
      else onChange({ fromIndex: lo, toIndex: Math.max(idx, lo) });
    },
    [count, hi, lo, onChange],
  );

  const startDrag = (thumb: "min" | "max") => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const move = (ev: PointerEvent) => setFromClientX(ev.clientX, thumb);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    setFromClientX(e.clientX, thumb);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (count < 2) return null;

  return (
    <div
      className={cn(
        "group/period relative pointer-events-auto inline-flex h-7 items-center gap-2 px-2",
        chartControlClass,
        active && "border-[#0BC18D]/40 ring-[#0BC18D]/15",
        className,
      )}
    >
      <div
        role="tooltip"
        className={cn(
          "pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-50 w-max max-w-[14rem] -translate-x-1/2",
          "rounded-md border border-chart-border bg-chart-tooltip px-2 py-1.5 text-center text-[10px] leading-snug text-muted-foreground shadow-[var(--chart-tooltip-shadow)]",
          "opacity-0 transition-opacity duration-75 group-hover/period:opacity-100",
        )}
      >
        Filter by month. The chart and the side panels use this range.
      </div>
      <span className="shrink-0 text-[9px] font-semibold tracking-wide text-muted-foreground">Period</span>
      <span className="w-11 shrink-0 text-right text-[10px] font-semibold tabular-nums text-[#0BC18D]">
        {fromLabel}
      </span>
      <div
        ref={trackRef}
        className="relative h-2 w-[7.5rem] shrink-0 touch-none sm:w-[9rem]"
        role="group"
        aria-label="Month range"
      >
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-chart-border" />
        <div
          className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-[#0BC18D]/85"
          style={{
            left: `${leftPct}%`,
            width: `${Math.max(0, rightPct - leftPct)}%`,
            boxShadow: "0 0 10px -2px rgba(11,193,141,0.55)",
          }}
        />
        <button
          type="button"
          aria-label={`From ${fromLabel}`}
          aria-valuemin={0}
          aria-valuemax={count - 1}
          aria-valuenow={lo}
          className={cn(
            "absolute top-1/2 z-[2] h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full",
            "border-2 border-[#0BC18D] bg-background dark:bg-[#0a1210] shadow-[0_0_0_3px_rgba(11,193,141,0.18)]",
            "cursor-ew-resize transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0BC18D]/50",
          )}
          style={{ left: `${leftPct}%` }}
          onPointerDown={startDrag("min")}
        />
        <button
          type="button"
          aria-label={`To ${toLabel}`}
          aria-valuemin={0}
          aria-valuemax={count - 1}
          aria-valuenow={hi}
          className={cn(
            "absolute top-1/2 z-[2] h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full",
            "border-2 border-[#0BC18D] bg-[#0BC18D] shadow-[0_0_0_3px_rgba(11,193,141,0.22)]",
            "cursor-ew-resize transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0BC18D]/50",
          )}
          style={{ left: `${rightPct}%` }}
          onPointerDown={startDrag("max")}
        />
        <label className="sr-only" htmlFor={`${id}-from`}>
          From month
        </label>
        <input
          id={`${id}-from`}
          type="range"
          min={0}
          max={count - 1}
          step={1}
          value={lo}
          onChange={(e) => onChange({ fromIndex: Math.min(Number(e.target.value), hi), toIndex: hi })}
          className="sr-only"
        />
        <label className="sr-only" htmlFor={`${id}-to`}>
          To month
        </label>
        <input
          id={`${id}-to`}
          type="range"
          min={0}
          max={count - 1}
          step={1}
          value={hi}
          onChange={(e) => onChange({ fromIndex: lo, toIndex: Math.max(Number(e.target.value), lo) })}
          className="sr-only"
        />
      </div>
      <span className="w-11 shrink-0 text-[10px] font-semibold tabular-nums text-muted-foreground">{toLabel}</span>
    </div>
  );
}
