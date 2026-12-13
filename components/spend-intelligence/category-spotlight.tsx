"use client";

import { compactMoney, formatPct } from "@/lib/analytics/spend-signals";
import { surfaceColor } from "./morph-chart";

/**
 * One quiet line in the top-left of the chart while a category is hovered or selected.
 * Figures stay in that category's color.
 */
export function CategorySpotlight({
  name,
  color,
  surface,
  symbol,
  total,
  ofAll,
  avg,
  max,
  months,
  subcategory,
  share,
}: {
  name: string;
  color: string;
  surface: "light" | "dark";
  symbol: string;
  total: number;
  ofAll: number | null;
  avg: number;
  max: number;
  months: number;
  subcategory: string | null;
  share: number | null;
}) {
  const ink = surfaceColor(color, surface);
  const windowLabel = months === 12 ? "12 mo" : `${months} mo`;
  const spendWindow = months === 12 ? "12m" : `${months}m`;

  return (
    <div
      className="pointer-events-none absolute left-[52px] top-1.5 z-[6] flex max-w-[calc(100%-70px)] items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full bg-chart-surface/50 px-2 py-[3px] text-[11px] leading-none backdrop-blur-[2px]"
      style={{ color: ink }}
      aria-live="polite"
    >
      <span className="mr-1.5 shrink-0 font-bold">{name}</span>
      <span className="shrink-0 tabular-nums">
        <span className="font-semibold">{compactMoney(total, symbol)}</span>
        {ofAll != null ? (
          <span className="font-medium opacity-80"> ({formatPct(ofAll)} of all {spendWindow} spend)</span>
        ) : null}
      </span>
      <span className="shrink-0 text-[10px] opacity-60">{windowLabel}</span>
      <Dot />
      <span className="shrink-0 tabular-nums">
        <span className="font-semibold">{compactMoney(avg, symbol)}</span>
        <span className="text-[10px] opacity-60">/mo</span>
      </span>
      <Dot />
      <span className="shrink-0">
        <span className="text-[10px] opacity-60">peak </span>
        <span className="font-semibold tabular-nums">{compactMoney(max, symbol)}</span>
      </span>
      {subcategory && share != null ? (
        <>
          <Dot />
          <span className="min-w-0 truncate">
            <span className="font-semibold">{subcategory}</span>
            <span className="text-[10px] opacity-70"> {formatPct(share)}</span>
          </span>
        </>
      ) : null}
    </div>
  );
}

function Dot() {
  return <span className="shrink-0 opacity-35" aria-hidden>·</span>;
}
