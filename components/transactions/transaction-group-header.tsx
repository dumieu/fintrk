"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { ChevronRight, Filter } from "lucide-react";
import { TransactionCategoryIcon } from "@/components/transaction-category-icon";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface GroupHeaderPart {
  label: string;
  color: string;
  value: number;
}

/**
 * Sticky header for a group of transactions: what the group is, how much it
 * adds up to, and what it is made of by category color.
 */
export function TransactionGroupHeader({
  title,
  hint,
  countLabel,
  meta,
  out,
  income,
  currency,
  parts,
  accent,
  categoryName,
  collapsed,
  onToggle,
  selection,
  onSelectAll,
  onFocus,
  sticky = true,
}: {
  title: string;
  hint: string | null;
  countLabel: string;
  /** Extra fact after the count, for example a share of spend. */
  meta?: string | null;
  out: number;
  income: number;
  currency: string;
  parts: GroupHeaderPart[];
  /** Category color for a category group. */
  accent?: string;
  categoryName?: string | null;
  collapsed: boolean;
  onToggle: () => void;
  selection: "none" | "some" | "all";
  /** Omit when the group has no rows on screen to select. */
  onSelectAll?: (select: boolean) => void;
  /** Narrow the whole table to this group. */
  onFocus?: () => void;
  /** Stick under the column header while its rows scroll. */
  sticky?: boolean;
}) {
  const checkboxRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = selection === "some";
  }, [selection]);

  const total = parts.reduce((sum, p) => sum + p.value, 0);

  return (
    <div
      className={cn(
        "tx-group-head flex h-8 items-center gap-2.5 border-y border-chart-border px-2.5 sm:px-4",
        sticky && "sticky top-0 z-[9] sm:top-[26px]",
      )}
      style={accent ? ({ "--cc": accent } as CSSProperties) : undefined}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-label={`${collapsed ? "Expand" : "Collapse"} ${title}`}
        className="-ml-1 flex min-w-0 cursor-pointer items-center gap-2 rounded-md py-1 pl-1 pr-2 text-left transition-colors hover:bg-chart-hover"
      >
        <ChevronRight
          className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150", !collapsed && "rotate-90")}
          aria-hidden
        />
        {accent ? (
          <TransactionCategoryIcon categoryName={categoryName ?? null} subcategoryName={null} size="xs" color={accent} />
        ) : null}
        <span className="truncate text-[12px] font-semibold text-foreground">{title}</span>
        {hint ? (
          <span className="shrink-0 rounded-full bg-[#0BC18D]/15 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wider text-[#0BC18D]">
            {hint}
          </span>
        ) : null}
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
          {countLabel}
          {meta ? ` · ${meta}` : ""}
        </span>
      </button>

      {onFocus ? (
        <button
          type="button"
          onClick={onFocus}
          title={`Show only ${title}`}
          aria-label={`Show only ${title}`}
          className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-chart-hover hover:text-foreground"
        >
          <Filter className="h-3 w-3" aria-hidden />
        </button>
      ) : null}

      {total > 0 && parts.length > 0 ? (
        <div
          className="hidden h-1.5 w-28 shrink-0 gap-px overflow-hidden rounded-full bg-chart-muted md:flex lg:w-44"
          title={parts
            .slice(0, 6)
            .map((p) => `${p.label} ${Math.round((p.value / total) * 100)}%`)
            .join(" · ")}
          aria-hidden
        >
          {parts.map((part, i) => (
            <span key={`${part.label}-${i}`} className="h-full" style={{ flexGrow: part.value, flexBasis: 0, background: part.color }} />
          ))}
        </div>
      ) : null}

      <div className="ml-auto flex shrink-0 items-center gap-3 text-[11.5px] font-semibold tabular-nums">
        {income > 0 ? <span className="text-[#0E9F6E] dark:text-[#6EE7B7]">+{formatCurrency(income, currency)}</span> : null}
        {out > 0 ? <span className="text-[#E5484D] dark:text-[#FCA5A5]">−{formatCurrency(out, currency)}</span> : null}
        {onSelectAll ? (
          <input
            ref={checkboxRef}
            type="checkbox"
            checked={selection === "all"}
            onChange={(e) => onSelectAll(e.target.checked)}
            aria-label={`Select every transaction in ${title}`}
            title="Select this group"
            className="tx-check h-3.5 w-3.5 cursor-pointer"
          />
        ) : (
          <span className="h-3.5 w-3.5" aria-hidden />
        )}
      </div>
    </div>
  );
}
