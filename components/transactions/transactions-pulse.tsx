"use client";

import { useMemo, useState, type CSSProperties } from "react";
import { ArrowDownRight, ArrowUpRight, Scale, X } from "lucide-react";
import { formatCurrency, formatCurrencyInteger } from "@/lib/format";
import { useCategoryPalette } from "@/lib/user-categories-store";
import { cn } from "@/lib/utils";

export interface CategoryBreakdownRow {
  /** Id stored on the transactions: a subcategory id, or a top-level id with no subcategory. */
  categoryId: number | null;
  /** Top-level category id. */
  groupId: number | null;
  categoryName: string | null;
  subcategoryName: string | null;
  currency: string;
  out: number;
  in: number;
  count: number;
  /** Card payments: listed, but left out of every total. */
  excluded?: boolean;
}

export interface PulseTotals {
  out: number;
  in: number;
  currency: string;
}

interface Segment {
  key: string;
  id: number | null;
  label: string;
  color: string;
  value: number;
  count: number;
}

const LEGEND_MAX = 8;

function Metric({
  label,
  value,
  tone,
  icon,
}: {
  label: string;
  value: string;
  tone: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1 text-[9.5px] font-semibold uppercase tracking-[0.13em] text-muted-foreground">
        {icon}
        {label}
      </p>
      <p className={cn("si-mono mt-0.5 whitespace-nowrap text-[17px] font-semibold leading-none tabular-nums", tone)}>{value}</p>
    </div>
  );
}

/**
 * What the current filter adds up to: money out, money in, the net, and where
 * the money went by category color. Click a color to focus the table on it,
 * then click a nuance to narrow to one subcategory.
 */
export function TransactionsPulse({
  breakdown,
  totals,
  focusGroupId,
  focusLeafId,
  onFocusGroup,
  onFocusLeaf,
}: {
  breakdown: CategoryBreakdownRow[];
  totals: PulseTotals | null;
  focusGroupId: number | null;
  focusLeafId: number | null;
  onFocusGroup: (id: number | null) => void;
  onFocusLeaf: (id: number | null) => void;
}) {
  const palette = useCategoryPalette();
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const currency = totals?.currency ?? "USD";

  const { segments, basis, total, focusName } = useMemo(() => {
    const rows = breakdown.filter((r) => r.currency === currency && !r.excluded);
    const outTotal = rows.reduce((sum, r) => sum + r.out, 0);
    const basis: "out" | "in" = outTotal > 0 ? "out" : "in";
    const byKey = new Map<string, Segment>();
    const drilled = focusGroupId != null;
    for (const row of rows) {
      const value = row[basis];
      if (!(value > 0)) continue;
      const id = drilled ? row.categoryId : row.groupId;
      const key = String(id ?? "none");
      const label = drilled
        ? (row.subcategoryName ?? row.categoryName ?? "Uncategorized")
        : (row.categoryName ?? "Uncategorized");
      const color = drilled ? palette.sub(row.categoryName, row.subcategoryName) : palette.category(row.categoryName);
      const existing = byKey.get(key);
      if (existing) {
        existing.value += value;
        existing.count += row.count;
      } else {
        byKey.set(key, { key, id, label, color, value, count: row.count });
      }
    }
    const segments = Array.from(byKey.values()).sort((a, b) => b.value - a.value);
    return {
      segments,
      basis,
      total: segments.reduce((sum, s) => sum + s.value, 0),
      focusName: drilled ? (rows.find((r) => r.groupId === focusGroupId)?.categoryName ?? "Category") : null,
    };
  }, [breakdown, currency, focusGroupId, palette]);

  const hovered = segments.find((s) => s.key === hoverKey) ?? null;
  const net = totals ? totals.in - totals.out : 0;
  const drilled = focusGroupId != null;
  const selectSegment = (segment: Segment) => {
    if (segment.id == null) return;
    if (drilled) onFocusLeaf(focusLeafId === segment.id ? null : segment.id);
    else onFocusGroup(segment.id);
  };

  return (
    <div className="mb-3 flex shrink-0 flex-col gap-3 rounded-xl border border-chart-border bg-chart-surface px-3.5 py-3 shadow-chart sm:rounded-2xl lg:flex-row lg:items-center lg:gap-6 lg:px-5">
      <div className="flex shrink-0 items-start gap-5 sm:gap-7">
        <Metric
          label="Out"
          value={totals ? formatCurrencyInteger(totals.out, currency) : "…"}
          tone="text-[#E5484D] dark:text-[#FCA5A5]"
          icon={<ArrowUpRight className="h-3 w-3" aria-hidden />}
        />
        <Metric
          label="In"
          value={totals ? formatCurrencyInteger(totals.in, currency) : "…"}
          tone="text-[#0E9F6E] dark:text-[#6EE7B7]"
          icon={<ArrowDownRight className="h-3 w-3" aria-hidden />}
        />
        <Metric
          label="Net"
          value={totals ? `${net >= 0 ? "+" : "−"}${formatCurrencyInteger(Math.abs(net), currency)}` : "…"}
          tone={net >= 0 ? "text-foreground" : "text-foreground"}
          icon={<Scale className="h-3 w-3" aria-hidden />}
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-h-[18px] items-center gap-2 text-[10px]">
          {drilled ? (
            <button
              type="button"
              onClick={() => onFocusGroup(null)}
              className="cat-chip inline-flex h-[18px] cursor-pointer items-center gap-1 rounded-full pl-2 pr-1 text-[10px] font-semibold text-foreground"
              style={{ "--cc": palette.category(focusName) } as CSSProperties}
              title="Show all categories"
            >
              {focusName}
              <X className="h-3 w-3 opacity-70" aria-hidden />
            </button>
          ) : null}
          <span className="font-semibold uppercase tracking-[0.13em] text-muted-foreground">
            {drilled ? "by subcategory" : basis === "out" ? "Where it went" : "Where it came from"}
          </span>
          <span className="ml-auto min-w-0 truncate text-right tabular-nums text-muted-foreground">
            {hovered ? (
              <>
                <span className="font-semibold text-foreground">{hovered.label}</span>
                {" · "}
                {formatCurrency(hovered.value, currency)}
                {" · "}
                {total > 0 ? `${((hovered.value / total) * 100).toFixed(1)}%` : "0%"}
                {" · "}
                {hovered.count.toLocaleString()} {hovered.count === 1 ? "transaction" : "transactions"}
              </>
            ) : segments.length > 0 ? (
              `${segments.length} ${drilled ? (segments.length === 1 ? "subcategory" : "subcategories") : segments.length === 1 ? "category" : "categories"} · click a color to focus`
            ) : null}
          </span>
        </div>

        <div className="mt-1.5 flex h-3 w-full gap-[2px] overflow-hidden rounded-full bg-chart-muted" role="list">
          {segments.map((segment) => {
            const dim = (hoverKey != null && hoverKey !== segment.key) || (drilled && focusLeafId != null && focusLeafId !== segment.id);
            return (
              <button
                key={segment.key}
                type="button"
                role="listitem"
                aria-label={`${segment.label}: ${formatCurrency(segment.value, currency)}`}
                onMouseEnter={() => setHoverKey(segment.key)}
                onMouseLeave={() => setHoverKey(null)}
                onFocus={() => setHoverKey(segment.key)}
                onBlur={() => setHoverKey(null)}
                onClick={() => selectSegment(segment)}
                className={cn(
                  "h-full min-w-[3px] cursor-pointer outline-none transition-[opacity,filter] duration-150 first:rounded-l-full last:rounded-r-full focus-visible:brightness-125",
                  dim ? "opacity-30" : "opacity-100 hover:brightness-110",
                )}
                style={{ flexGrow: segment.value, flexBasis: 0, background: segment.color }}
              />
            );
          })}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {segments.slice(0, LEGEND_MAX).map((segment) => {
            const active = drilled && focusLeafId === segment.id;
            return (
              <button
                key={segment.key}
                type="button"
                onMouseEnter={() => setHoverKey(segment.key)}
                onMouseLeave={() => setHoverKey(null)}
                onClick={() => selectSegment(segment)}
                data-open={active}
                className="cat-chip inline-flex h-[20px] max-w-[11rem] cursor-pointer items-center gap-1.5 rounded-full px-2 text-[10.5px] text-foreground"
                style={{ "--cc": segment.color } as CSSProperties}
              >
                <span className="cat-swatch h-2 w-2 shrink-0 rounded-full" />
                <span className="truncate">{segment.label}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {total > 0 ? `${Math.round((segment.value / total) * 100)}%` : ""}
                </span>
              </button>
            );
          })}
          {segments.length > LEGEND_MAX ? (
            <span className="text-[10.5px] text-muted-foreground">+{segments.length - LEGEND_MAX} more</span>
          ) : null}
          {segments.length === 0 && totals ? (
            <span className="text-[10.5px] text-muted-foreground">Nothing to break down for this filter.</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
