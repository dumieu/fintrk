"use client";

import { useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { WindowRange } from "@/lib/analytics/spend-signals";
import { cn } from "@/lib/utils";

type DragMode = "move" | "left" | "right";

/**
 * Minimap of the whole history with a draggable window. Drag the body to pan,
 * the edges to resize, click outside to recenter, double-click to show all.
 */
export function RangeBrush({
  totals,
  range,
  onChange,
  minSpan = 3,
  padLeft = 0,
  padRight = 0,
  className,
}: {
  totals: readonly number[];
  range: WindowRange;
  /** `dragging` is true while the pointer is down. */
  onChange: (next: WindowRange | null, dragging: boolean) => void;
  minSpan?: number;
  padLeft?: number;
  padRight?: number;
  className?: string;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ mode: DragMode; startX: number; start: WindowRange; moved: boolean } | null>(null);
  const n = totals.length;
  const span = Math.min(minSpan, n);

  const path = useMemo(() => {
    if (n === 0) return "";
    const max = Math.max(...totals, 1e-9);
    let d = "M0 100";
    for (let i = 0; i < n; i++) {
      const y = 100 - (Math.max(0, totals[i]) / max) * 92;
      d += `L${(i / n) * 100} ${y.toFixed(2)}L${((i + 1) / n) * 100} ${y.toFixed(2)}`;
    }
    return `${d}L100 100Z`;
  }, [totals, n]);

  if (n === 0) return null;
  const isAll = range.from <= 0 && range.to >= n;
  const leftPct = (range.from / n) * 100;
  const widthPct = ((range.to - range.from) / n) * 100;

  const perPx = () => {
    const w = trackRef.current?.getBoundingClientRect().width ?? 1;
    return n / Math.max(1, w);
  };

  const emit = (next: WindowRange, dragging: boolean) => {
    const from = Math.max(0, Math.min(n - span, Math.round(next.from)));
    const to = Math.max(from + span, Math.min(n, Math.round(next.to)));
    onChange(from <= 0 && to >= n ? null : { from, to }, dragging);
  };

  const begin = (mode: DragMode) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    drag.current = { mode, startX: e.clientX, start: { ...range }, moved: false };
  };

  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const delta = (e.clientX - d.startX) * perPx();
    if (Math.abs(e.clientX - d.startX) > 2) d.moved = true;
    if (!d.moved) return;
    const len = d.start.to - d.start.from;
    if (d.mode === "move") {
      const from = Math.max(0, Math.min(n - len, d.start.from + delta));
      emit({ from, to: from + len }, true);
    } else if (d.mode === "left") {
      emit({ from: Math.min(d.start.to - span, d.start.from + delta), to: d.start.to }, true);
    } else {
      emit({ from: d.start.from, to: Math.max(d.start.from + span, d.start.to + delta) }, true);
    }
  };

  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const el = e.currentTarget as HTMLDivElement;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (d.moved) emit(range, false);
  };

  const recenter = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isAll) return;
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    const at = ((e.clientX - rect.left) / rect.width) * n;
    const len = range.to - range.from;
    const from = Math.max(0, Math.min(n - len, at - len / 2));
    emit({ from, to: from + len }, false);
  };

  return (
    <div className={cn("relative h-9 select-none", className)} style={{ paddingLeft: padLeft, paddingRight: padRight }}>
      <div
        ref={trackRef}
        className="relative h-full w-full touch-none overflow-hidden rounded-md"
        onPointerDown={recenter}
        onDoubleClick={() => onChange(null, false)}
        title="Drag to pick a period. Double-click to show everything."
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full text-muted-foreground" aria-hidden>
          <path d={path} fill="currentColor" fillOpacity={0.22} />
        </svg>
        {isAll ? null : (
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full text-[#0BC18D]"
            style={{ clipPath: `inset(0 ${100 - leftPct - widthPct}% 0 ${leftPct}%)` }}
            aria-hidden
          >
            <path d={path} fill="currentColor" fillOpacity={0.6} />
          </svg>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-chart-border" />
        <div
          role="slider"
          aria-label="Visible period"
          aria-valuemin={0}
          aria-valuemax={n}
          aria-valuenow={range.from}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.metaKey || e.ctrlKey) return;
            const len = range.to - range.from;
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              const from = Math.max(0, range.from - 1);
              emit({ from, to: from + len }, false);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              const from = Math.min(n - len, range.from + 1);
              emit({ from, to: from + len }, false);
            }
          }}
          className={cn(
            "absolute inset-y-0 cursor-grab rounded-md border border-[#0BC18D]/55 bg-[#0BC18D]/[0.09] outline-none active:cursor-grabbing",
            "focus-visible:ring-1 focus-visible:ring-[#0BC18D]",
            isAll && "border-chart-border bg-transparent",
          )}
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          onPointerDown={begin("move")}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          {(["left", "right"] as const).map((side) => (
            <div
              key={side}
              className={cn(
                "group absolute inset-y-0 z-10 flex w-3 cursor-ew-resize items-center justify-center",
                side === "left" ? "-left-1.5" : "-right-1.5",
              )}
              onPointerDown={begin(side)}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
            >
              <span
                className={cn(
                  "h-4 w-[5px] rounded-full border transition-colors",
                  isAll
                    ? "border-chart-border bg-chart-surface group-hover:border-[#0BC18D] group-hover:bg-[#0BC18D]"
                    : "border-[#0BC18D] bg-[#0BC18D]",
                )}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
