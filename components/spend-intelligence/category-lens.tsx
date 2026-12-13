"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Eye, EyeOff, X } from "lucide-react";
import { compactMoney, formatMoneyWhole, formatPct } from "@/lib/analytics/spend-signals";
import { cn } from "@/lib/utils";
import { Sparkline } from "./controls";
import { surfaceColor } from "./morph-chart";

export interface LensItem {
  name: string;
  color: string;
  /** Total over the focus window. */
  total: number;
  share: number;
  /** Change against the prior window. Null without one. */
  pct: number | null;
  /** Per-period values across the visible range. */
  spark: number[];
  /** Average spend per month over the trailing 12 months. */
  avg12: number;
  hidden: boolean;
}

/**
 * The legend, made useful: one chip per layer with its total, share, change
 * and shape over time. Hover to trace it in the chart, click the card to isolate it,
 * the eye to drop it from the totals.
 */
export function CategoryLens({
  items,
  symbol,
  surface,
  emphasis,
  trace,
  drillParent,
  canSolo,
  onSolo,
  onClearSolo,
  onToggleHidden,
  onShowAll,
  onEmphasis,
}: {
  items: LensItem[];
  symbol: string;
  surface: "light" | "dark";
  emphasis: string | null;
  /** Layer under the pointer in the chart, lit here without dimming the rest. */
  trace?: string | null;
  /** Set when the chips are the subcategories of this category. */
  drillParent: string | null;
  canSolo: boolean;
  onSolo: (name: string) => void;
  onClearSolo: () => void;
  onToggleHidden: (name: string) => void;
  onShowAll: () => void;
  onEmphasis: (name: string | null) => void;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const sync = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdges({ left: el.scrollLeft > 2, right: max > 2 && el.scrollLeft < max - 2 });
  }, []);

  useEffect(() => {
    sync();
    const el = stripRef.current;
    if (!el) return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    el.addEventListener("scroll", sync, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", sync);
    };
  }, [sync, items.length]);

  const anyHidden = items.some((i) => i.hidden);
  if (items.length === 0) return null;

  return (
    <div className="flex shrink-0 items-stretch gap-1.5">
      {drillParent ? (
        <button
          type="button"
          onClick={onClearSolo}
          title="Back to all categories"
          className="group flex shrink-0 flex-col justify-center gap-1 rounded-xl border border-[#0BC18D]/40 bg-[#0BC18D]/10 px-3 text-left transition-colors hover:bg-[#0BC18D]/15"
        >
          <span className="si-mono text-[8.5px] font-semibold uppercase tracking-[0.18em] text-[#0BC18D]">Inside</span>
          <span className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
            {drillParent}
            <X className="h-3 w-3 text-muted-foreground transition-colors group-hover:text-foreground" />
          </span>
        </button>
      ) : null}

      <div className="relative min-w-0 flex-1">
        <div
          ref={stripRef}
          className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="list"
          aria-label={drillParent ? `${drillParent} subcategories` : "Categories"}
        >
          {items.map((item) => {
            const c = surfaceColor(item.color, surface);
            const dim = item.hidden || (emphasis != null && emphasis !== item.name);
            const clickable = canSolo && !item.hidden;
            return (
              <div
                key={item.name}
                role="listitem"
                onPointerEnter={() => !item.hidden && onEmphasis(item.name)}
                onPointerLeave={() => onEmphasis(null)}
                className={cn(
                  "group relative flex min-w-[9.75rem] shrink-0 flex-col gap-1.5 overflow-hidden rounded-xl border border-chart-border bg-chart-surface px-2.5 py-2 transition-[opacity,background-color,border-color] duration-200",
                  dim ? "opacity-45" : "opacity-100",
                  (emphasis === item.name || (trace === item.name && !item.hidden)) &&
                    "border-[color:var(--lens)] bg-chart-hover",
                )}
                style={{ ["--lens" as string]: c }}
              >
                <span className="absolute inset-x-0 top-0 h-[2px]" style={{ background: c, opacity: item.hidden ? 0.3 : 1 }} />
                {clickable ? (
                  <button
                    type="button"
                    onClick={() => onSolo(item.name)}
                    title={`Show only ${item.name}, split into its subcategories`}
                    aria-label={`Show only ${item.name}`}
                    className="absolute inset-0 z-[1] cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--lens)]"
                  />
                ) : null}
                <div className="pointer-events-none flex items-center gap-1.5">
                  <span
                    title={item.name}
                    className={cn(
                      "min-w-0 flex-1 truncate text-left text-[11.5px] font-semibold leading-none text-foreground",
                      clickable && "group-hover:underline group-hover:decoration-[color:var(--lens)] group-hover:underline-offset-4",
                      item.hidden && "line-through decoration-muted-foreground/60",
                    )}
                  >
                    {item.name}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleHidden(item.name);
                    }}
                    aria-pressed={!item.hidden}
                    aria-label={item.hidden ? `Show ${item.name}` : `Hide ${item.name}`}
                    title={item.hidden ? "Show on chart" : "Hide from chart and totals"}
                    className={cn(
                      "pointer-events-auto relative z-[2] grid h-4 w-4 shrink-0 place-items-center rounded text-muted-foreground transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none",
                      item.hidden ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                    )}
                  >
                    {item.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  </button>
                </div>
                <div className="pointer-events-none flex items-end justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold leading-none tracking-tight tabular-nums text-foreground">
                      {compactMoney(item.total, symbol)}
                    </p>
                    <p className="mt-1 text-[10px] leading-none tabular-nums text-muted-foreground">
                      Avr 12M <span className="font-semibold text-foreground">{formatMoneyWhole(item.avg12, symbol)}</span>
                    </p>
                    <p className="mt-1 flex items-center gap-1.5 text-[10px] leading-none tabular-nums text-muted-foreground">
                      {formatPct(item.share)}
                      {item.pct != null && Math.abs(item.pct) >= 0.005 ? (
                        <span className={cn("font-semibold", item.pct > 0 ? "text-[#FF6B6B]" : "text-[#0BC18D]")}>
                          {item.pct > 0 ? "▲" : "▼"} {item.pct > 9.99 ? ">999%" : formatPct(item.pct)}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <Sparkline values={item.spark} width={52} height={20} color={c} fill className="shrink-0" />
                </div>
              </div>
            );
          })}
        </div>
        {edges.left ? (
          <button
            type="button"
            aria-label="Scroll categories left"
            onClick={() => stripRef.current?.scrollBy({ left: -320, behavior: "smooth" })}
            className="absolute inset-y-0 left-0 flex w-9 items-center justify-start bg-gradient-to-r from-[var(--app-canvas-via)] to-transparent text-muted-foreground hover:text-foreground"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        ) : null}
        {edges.right ? (
          <button
            type="button"
            aria-label="Scroll categories right"
            onClick={() => stripRef.current?.scrollBy({ left: 320, behavior: "smooth" })}
            className="absolute inset-y-0 right-0 flex w-9 items-center justify-end bg-gradient-to-l from-[var(--app-canvas-via)] to-transparent text-muted-foreground hover:text-foreground"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {anyHidden ? (
        <button
          type="button"
          onClick={onShowAll}
          className="shrink-0 rounded-xl border border-chart-border bg-chart-surface px-3 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
        >
          Show all
        </button>
      ) : null}
    </div>
  );
}
