"use client";

import { hasOpenEscapeLayer } from "@/lib/use-escape-layer";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  CategoryTransactionsTable,
  type CategoryTransaction,
  type UserCategory,
} from "@/components/category-transactions-table";
import {
  FINTRK_TRANSACTIONS_CHANGED,
} from "@/lib/notify-transactions-changed";
import { formatPeriodRangeLabel } from "@/lib/month-date-range";
import { peekCached } from "@/lib/data-cache/core";

export type CategoryTransactionsFilter =
  | {
      mode: "category";
      name: string;
      level?: "category" | "subcategory" | "discretionary";
      dateFrom?: string;
      dateTo?: string;
    }
  | { mode: "merchant"; name: string; dateFrom?: string; dateTo?: string }
  | {
      mode: "flow";
      flow: "inflow" | "outflow";
      /** Shown in the modal title. */
      label: string;
      dateFrom: string;
      dateTo: string;
    };

function filterKey(filter: CategoryTransactionsFilter): string {
  const dates = filter.dateFrom && filter.dateTo ? `:${filter.dateFrom}:${filter.dateTo}` : "";
  if (filter.mode === "merchant") return `merchant:${filter.name}${dates}`;
  if (filter.mode === "flow") return `flow:${filter.flow}${dates}`;
  return `category:${filter.level ?? "category"}:${filter.name}${dates}`;
}

/** The read this modal makes. Openers put it in `data-prefetch` so a hover warms it. */
export function categoryTransactionsUrl(
  filter: CategoryTransactionsFilter,
  currency: string,
  minAmount?: number,
  maxAmount?: number,
): string {
  const params = new URLSearchParams({
    scope: "spending-intelligence",
  });
  if (filter.mode === "flow") {
    params.set("flow", filter.flow);
    params.set("selection", "all");
  } else if (filter.mode === "merchant") {
    params.set("flow", "outflow");
    params.set("merchant", filter.name);
  } else {
    params.set("flow", "outflow");
    params.set("category", filter.name);
    params.set("level", filter.level ?? "category");
  }
  if (currency) params.set("currency", currency);
  if (filter.dateFrom) params.set("dateFrom", filter.dateFrom);
  if (filter.dateTo) params.set("dateTo", filter.dateTo);
  if (minAmount != null && minAmount > 0) params.set("minAmount", String(minAmount));
  if (maxAmount != null) params.set("maxAmount", String(maxAmount));
  return `/api/cashflow/category-transactions?${params}`;
}

function filterTitle(filter: CategoryTransactionsFilter): string {
  if (filter.mode === "merchant") return `${filter.name} transactions`;
  if (filter.mode === "flow") return `${filter.label} transactions`;
  return `${filter.name} transactions`;
}

function filterSubtitle(filter: CategoryTransactionsFilter): string {
  const period =
    filter.dateFrom && filter.dateTo
      ? formatPeriodRangeLabel(filter.dateFrom, filter.dateTo)
      : "All-time";
  if (filter.mode === "merchant") {
    return `${period} · spending intelligence · this merchant only`;
  }
  if (filter.mode === "flow") {
    return filter.flow === "inflow"
      ? `${period} · spending intelligence · income only`
      : `${period} · spending intelligence · spending only`;
  }
  if (filter.level === "discretionary") {
    return `${period} · spending intelligence · this type only`;
  }
  if (filter.level === "subcategory") {
    return `${period} · spending intelligence · this subcategory only`;
  }
  return `${period} · spending intelligence · this category only`;
}

function filterEmptyMessage(filter: CategoryTransactionsFilter): string {
  if (filter.mode === "merchant") {
    return `No spending intelligence transactions found for ${filter.name}.`;
  }
  if (filter.mode === "flow") {
    return filter.flow === "inflow"
      ? "No income transactions found in this period."
      : "No spending transactions found in this period.";
  }
  return `No spending intelligence transactions found for ${filter.name}.`;
}

export function CategoryTransactionsModal({
  filter,
  currency,
  minAmount,
  maxAmount,
  onClose,
}: {
  filter: CategoryTransactionsFilter;
  currency: string;
  /** Inclusive ABS amount floor (matches chart size slider). */
  minAmount?: number;
  /** Inclusive ABS amount ceiling (matches chart size slider). */
  maxAmount?: number;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<CategoryTransaction[]>([]);
  const [sumAbs, setSumAbs] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [userCategories, setUserCategories] = useState<UserCategory[]>([]);
  const [allLabels, setAllLabels] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (hasOpenEscapeLayer()) return;
      if (document.querySelector("[data-category-editor-floating], [data-label-editor-floating], [data-note-editor], [data-merchant-editor]")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    fetch("/api/user-categories")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.categories)) setUserCategories(d.categories);
      })
      .catch(() => {});
    fetch("/api/transactions/labels")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.labels)) setAllLabels(d.labels);
      })
      .catch(() => {});
  }, []);

  const loadTransactions = useCallback((mode: "replace" | "background") => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    if (mode === "replace") setLoading(true);
    const url = categoryTransactionsUrl(filter, currency, minAmount, maxAmount);
    const apply = (json: { data?: unknown; sumNet?: unknown; sumAbs?: unknown }) => {
      setRows(Array.isArray(json.data) ? (json.data as CategoryTransaction[]) : []);
      const rawSum = json.sumNet ?? json.sumAbs;
      const serverSum = typeof rawSum === "number" ? rawSum : Number(rawSum);
      setSumAbs(Number.isFinite(serverSum) ? serverSum : null);
    };
    // Open with the last copy of this view on screen; the request below replaces it.
    const cached = mode === "replace" ? peekCached<{ data?: unknown; sumNet?: unknown; sumAbs?: unknown }>(url) : null;
    if (cached) {
      apply(cached.data);
      setLoading(false);
    }
    void fetch(url, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((json) => {
        if (ctrl.signal.aborted) return;
        apply(json);
      })
      .catch((err) => {
        if ((err as Error).name === "AbortError" || ctrl.signal.aborted) return;
        if (mode === "replace") {
          setRows([]);
          setSumAbs(null);
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
  }, [filter, currency, minAmount, maxAmount]);

  useEffect(() => {
    loadTransactions("replace");
    return () => abortRef.current?.abort();
  }, [loadTransactions]);

  useEffect(() => {
    const handler = () => loadTransactions("background");
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, handler);
    return () => window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, handler);
  }, [loadTransactions]);

  if (typeof document === "undefined") return null;

  const title = filterTitle(filter);
  const ariaLabel = title;

  return createPortal(
    <div
      className="fixed inset-0 z-[220] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="relative flex h-[calc(100dvh-2rem)] max-h-[calc(100dvh-2rem)] w-full max-w-6xl min-h-0 flex-col sm:h-[calc(100dvh-3rem)] sm:max-h-[calc(100dvh-3rem)]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-3 z-10 grid h-8 w-8 place-items-center rounded-lg border border-chart-border bg-chart-surface text-muted-foreground backdrop-blur-sm transition-colors hover:bg-chart-hover hover:text-foreground"
          aria-label="Close transactions"
        >
          <X className="h-4 w-4" />
        </button>
        <CategoryTransactionsTable
          title={title}
          subtitle={filterSubtitle(filter)}
          rows={rows}
          amountSum={sumAbs}
          loading={loading}
          userCategories={userCategories}
          allLabels={allLabels}
          onRowsChange={setRows}
          emptyMessage={filterEmptyMessage(filter)}
          fillHeight
        />
      </div>
    </div>,
    document.body,
  );
}

/** Stable key for lifting modal state in parent components. */
export { filterKey };
