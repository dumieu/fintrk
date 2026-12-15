"use client";

import { memo, Suspense, useEffect, useState, useCallback, useRef, useMemo, type CSSProperties, type MouseEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEdition } from "@/components/edition/provider";
import { readSearchScope, scopePreview, type SearchScope } from "@/lib/edition/search";
import { countryDisplayName } from "@/lib/transaction-flags";
import { motion } from "framer-motion";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Search,
  ArrowUpDown,
  Upload,
  ArrowLeftRight,
  Loader2,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  SlidersHorizontal,
  AlertTriangle,
  CalendarDays,
  CalendarRange,
  Shapes,
  Store,
  Rows3,
  X,
} from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useAppHref } from "@/lib/app-base-path";
import { TransactionTableRow } from "@/components/transaction-table-row";
import {
  TRANSACTION_TABLE_ROW_GRID,
  type TransactionRowData,
  type TransactionTableUserCategory,
} from "@/components/transaction-table-cells";
import {
  CategorySlicer,
  FlowThemeSlicer,
  SubcategoryTypeSlicer,
  type CategorySlicerOption,
} from "@/components/category-slicer";
import { ResetFiltersButton } from "@/components/reset-filters-button";
import { TimeSlicer } from "@/components/time-slicer";
import { TransactionPeriodFilter } from "@/components/transaction-period-filter";
import { detectTimePreset, rollingRange, type TimePresetId } from "@/lib/time-range-presets";
import {
  dispatchTransactionsChanged,
  FINTRK_SHOW_WARNINGS,
  FINTRK_TRANSACTIONS_CHANGED,
} from "@/lib/notify-transactions-changed";
import { transactionMatchesMerchantKey, transactionMerchantKey } from "@/lib/transaction-merchant-key";
import { BulkActionBar } from "@/components/transactions/bulk-action-bar";
import { RowFilterMenu, type RowFilterKind, type RowFilterScope } from "@/components/transactions/row-filter-menu";
import { TransactionGroupHeader } from "@/components/transactions/transaction-group-header";
import {
  TransactionsPulse,
  type CategoryBreakdownRow,
  type PulseTotals,
} from "@/components/transactions/transactions-pulse";
import { amountScaleFor, buildGroups, categoryKey, rangeBetween, type GroupMode } from "@/lib/transactions/grouping";
import { monthKeyToDateRange, yearKeyToDateRange } from "@/lib/month-date-range";
import { formatCurrency, formatCurrencyInteger } from "@/lib/format";
import {
  applyCategoryChangeToRows,
  FINTRK_CATEGORIES_CHANGED,
  useUserCategories,
  type CategoriesChangedDetail,
} from "@/lib/user-categories-store";
import { hasOpenEscapeLayer } from "@/lib/use-escape-layer";
import { FINTRK_DATA_REFRESHED, peekCached } from "@/lib/data-cache/core";

interface Transaction extends TransactionRowData {}

interface Filters {
  search: string;
  dateFrom: string;
  dateTo: string;
  isRecurring: string;
  warningOnly: boolean;
  accountId: string;
  categoryId: string;
  /** Top-level category focus (the category and all its subcategories); empty = all. */
  categoryGroupId: string;
  /** Mind-map parent flow filter; empty = all. */
  flowTheme: string;
  /** Expense type (subcategory); empty = all. */
  subcategoryType: string;
  accountKind: string;
  accountNumber: string;
  amountMin: number;
  amountMax: number;
  /** Exact search bounds can fall outside the slider's range or between its steps. */
  editionAmount?: Pick<SearchScope, "amountMin" | "amountMax">;
  countryIso: string;
  /** Exact merchant key. Empty means no merchant filter. */
  merchant: string;
  /** Exact label. Empty means no label filter. */
  label: string;
  sortBy: string;
  sortDir: string;
}

const AMOUNT_RANGE_MIN = -50_000;
const AMOUNT_RANGE_MAX = 50_000;
const AMOUNT_STEP = 50;

const DEFAULT_TXN_FILTERS: Filters = {
  search: "",
  dateFrom: "",
  dateTo: "",
  isRecurring: "",
  warningOnly: false,
  accountId: "",
  categoryId: "",
  categoryGroupId: "",
  flowTheme: "",
  subcategoryType: "",
  accountKind: "",
  accountNumber: "",
  amountMin: AMOUNT_RANGE_MIN,
  amountMax: AMOUNT_RANGE_MAX,
  countryIso: "",
  merchant: "",
  label: "",
  sortBy: "posted_date",
  sortDir: "desc",
};

function txnFiltersDirty(f: Filters): boolean {
  const d = DEFAULT_TXN_FILTERS;
  return (
    f.search !== d.search ||
    f.dateFrom !== d.dateFrom ||
    f.dateTo !== d.dateTo ||
    f.isRecurring !== d.isRecurring ||
    f.warningOnly !== d.warningOnly ||
    f.accountId !== d.accountId ||
    f.categoryId !== d.categoryId ||
    f.categoryGroupId !== d.categoryGroupId ||
    f.flowTheme !== d.flowTheme ||
    f.subcategoryType !== d.subcategoryType ||
    f.accountKind !== d.accountKind ||
    f.accountNumber !== d.accountNumber ||
    f.amountMin !== d.amountMin ||
    f.amountMax !== d.amountMax ||
    f.editionAmount !== undefined ||
    f.countryIso !== d.countryIso ||
    f.merchant !== d.merchant ||
    f.label !== d.label ||
    f.sortBy !== d.sortBy ||
    f.sortDir !== d.sortDir
  );
}
/** Page size for API + infinite scroll (under API max of 100). */
const TRANSACTION_PAGE_SIZE = 50;

const GROUP_MODE_KEY = "fintrk:txn-group-mode";

const GROUP_OPTIONS: { id: GroupMode; label: string; Icon: typeof CalendarDays; title: string }[] = [
  { id: "day", label: "Day", Icon: CalendarDays, title: "Group by day" },
  { id: "month", label: "Month", Icon: CalendarRange, title: "Group by month" },
  { id: "category", label: "Category", Icon: Shapes, title: "Group by category, then subcategory" },
  { id: "merchant", label: "Merchant", Icon: Store, title: "Group by merchant" },
  { id: "none", label: "List", Icon: Rows3, title: "Plain list, no groups" },
];

function isGroupMode(value: unknown): value is GroupMode {
  return GROUP_OPTIONS.some((o) => o.id === value);
}

/** Totals for the currency that carries the most money in the current filter. */
function pickTotals(rows: unknown): PulseTotals | null {
  if (!Array.isArray(rows)) return null;
  let best: PulseTotals | null = null;
  for (const raw of rows) {
    const row = raw as { currency?: string; creditSum?: string; debitSum?: string };
    const out = Math.abs(parseFloat(row.creditSum ?? "0")) || 0;
    const income = Math.abs(parseFloat(row.debitSum ?? "0")) || 0;
    if (!row.currency) continue;
    if (!best || out + income > best.out + best.in) best = { out, in: income, currency: row.currency };
  }
  return best;
}

interface CategorySummary {
  key: string;
  /** Top-level category id, 0 for uncategorized. */
  id: number;
  name: string | null;
  out: number;
  in: number;
  count: number;
  /** False when every row is a card payment, which no total counts. */
  counted: boolean;
  subs: { id: number | null; name: string | null; out: number; in: number; count: number; counted: boolean }[];
}

type RowHandlers = Pick<
  Parameters<typeof TransactionTableRow>[0],
  "onSavedMerchantName" | "onSavedLabel" | "onSavedCategory" | "onSavedNote" | "onIgnored"
>;

/** One table row. Memoized so an edit or a selection redraws only the rows it touches. */
const TxnRow = memo(function TxnRow({
  txn,
  rowIndex,
  selected,
  amountScale,
  userCategories,
  allLabels,
  onSelect,
  onWarning,
  onContextMenu,
  ...handlers
}: {
  txn: Transaction;
  rowIndex: number;
  selected: boolean;
  amountScale: number;
  userCategories: TransactionTableUserCategory[];
  allLabels: string[];
  onSelect: (id: string, shiftKey: boolean) => void;
  onWarning: (id: string, next: boolean) => void;
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
} & RowHandlers) {
  const { id, warningFlag } = txn;
  const onToggleSelect = useCallback((shiftKey: boolean) => onSelect(id, shiftKey), [onSelect, id]);
  const onToggleWarning = useCallback(() => onWarning(id, !warningFlag), [onWarning, id, warningFlag]);
  return (
    <TransactionTableRow
      txn={txn}
      rowIndex={rowIndex}
      userCategories={userCategories}
      allLabels={allLabels}
      selected={selected}
      amountScale={amountScale}
      onToggleSelect={onToggleSelect}
      onToggleWarning={onToggleWarning}
      onContextMenu={onContextMenu}
      {...handlers}
    />
  );
});

/** Keeps first occurrence; avoids duplicate keys when API pages overlap on sort ties. */
function dedupeTransactionsById(rows: Transaction[]): Transaction[] {
  const seen = new Set<string>();
  const out: Transaction[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}

function warningMerchantKey(value: string | null): string {
  return value?.trim().toLowerCase() ?? "";
}

function categoryChip(categories: { id: number; name: string; subcategories: { id: number; name: string }[] }[], id: string): { label: string; value: string } {
  const numeric = Number(id);
  for (const category of categories) {
    if (category.id === numeric) return { label: "Category", value: category.name };
    const sub = category.subcategories.find((item) => item.id === numeric);
    if (sub) return { label: "Subcategory", value: sub.name };
  }
  return { label: "Category", value: "Selected" };
}

function FilterChip({ label, value, onClear }: { label: string; value: string; onClear: () => void }) {
  return (
    <button
      type="button"
      onClick={onClear}
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#0BC18D]/35 bg-[#0BC18D]/10 py-1 pl-2.5 pr-1.5 text-[11px] text-foreground transition-colors hover:bg-[#0BC18D]/16"
      title="Remove this filter"
    >
      <span className="shrink-0 font-semibold uppercase tracking-[0.08em] text-[#0BC18D]">{label}</span>
      <span className="min-w-0 truncate">{value}</span>
      <X className="h-3 w-3 shrink-0 text-muted-foreground" />
    </button>
  );
}

function buildTransactionQueryParams(f: Filters, page: number, listGroupId?: number): URLSearchParams {
  const params = new URLSearchParams();
  if (listGroupId !== undefined) params.set("listGroupId", String(listGroupId));
  if (f.search) params.set("search", f.search);
  if (f.dateFrom) params.set("dateFrom", f.dateFrom);
  if (f.dateTo) params.set("dateTo", f.dateTo);
  if (f.isRecurring) params.set("isRecurring", f.isRecurring);
  if (f.warningOnly) params.set("warningOnly", "true");
  if (f.accountId) params.set("accountId", f.accountId);
  if (f.categoryId) params.set("categoryId", f.categoryId);
  if (f.categoryGroupId) params.set("categoryGroupId", f.categoryGroupId);
  if (f.flowTheme) params.set("flowTheme", f.flowTheme);
  if (f.subcategoryType) params.set("subcategoryType", f.subcategoryType);
  if (f.accountKind) params.set("accountKind", f.accountKind);
  if (f.accountNumber.trim()) params.set("accountNumber", f.accountNumber.trim());
  if (f.amountMin > AMOUNT_RANGE_MIN) params.set("amountMin", f.amountMin.toString());
  if (f.amountMax < AMOUNT_RANGE_MAX) params.set("amountMax", f.amountMax.toString());
  if (f.editionAmount?.amountMin != null) params.set("amountMin", String(f.editionAmount.amountMin));
  if (f.editionAmount?.amountMax != null) params.set("amountMax", String(f.editionAmount.amountMax));
  if (f.countryIso) params.set("countryIso", f.countryIso);
  if (f.merchant) params.set("merchant", f.merchant);
  if (f.label) params.set("label", f.label);
  params.set("sortBy", f.sortBy);
  params.set("sortDir", f.sortDir);
  params.set("page", String(page));
  params.set("limit", String(TRANSACTION_PAGE_SIZE));
  return params;
}

function formatCompact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs % 1_000 === 0 ? 0 : 1)}K`;
  return `${sign}${abs}`;
}

function AmountRangeSlider({
  min,
  max,
  step,
  valueMin,
  valueMax,
  onChange,
}: {
  min: number;
  max: number;
  step: number;
  valueMin: number;
  valueMax: number;
  onChange: (lo: number, hi: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const pctMin = ((valueMin - min) / (max - min)) * 100;
  const pctMax = ((valueMax - min) / (max - min)) * 100;
  const isDefault = valueMin === min && valueMax === max;

  return (
    <div className="relative min-w-0 w-full">
      {/* Title + reset — positioned above the track so they don't affect flex alignment height */}
      <div className="absolute inset-x-0 -top-4 flex items-center justify-between px-0.5">
        <span className="text-[8px] font-medium uppercase tracking-wider text-muted-foreground sm:text-[9px]">
          Amount range
        </span>
        {!isDefault && (
          <button
            type="button"
            onClick={() => onChange(min, max)}
            className="text-[9px] font-medium uppercase tracking-wider text-[#0BC18D]/80 transition-colors hover:text-[#0BC18D]"
          >
            Reset
          </button>
        )}
      </div>

      {/* Track fills the same 40px row as Search, Period, and Filters. */}
      <div className="relative flex h-10 items-center">
        <div
          ref={trackRef}
          className="absolute inset-x-0 top-1/2 h-[5px] -translate-y-1/2 rounded-full"
          style={{
            background:
              "linear-gradient(90deg, rgba(252,165,165,.15) 0%, rgba(255,255,255,.06) 50%, rgba(167,243,208,.15) 100%)",
          }}
        />
        {/* Full-width gradient so $0 stays at the visual center (50%); clip to selected span */}
        <div
          className="absolute inset-x-0 top-1/2 h-[5px] -translate-y-1/2 rounded-full"
          style={{
            background: "linear-gradient(90deg, #FCA5A5 0%, #7E57C2 50%, #A7F3D0 100%)",
            boxShadow: "0 0 8px rgba(126,87,194,.35)",
            clipPath: `inset(0 ${100 - pctMax}% 0 ${pctMin}% round 2.5px)`,
          }}
        />

        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={valueMin}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (v <= valueMax) onChange(v, valueMax);
          }}
          className="amount-range-thumb pointer-events-none absolute inset-x-0 top-0 h-full w-full appearance-none bg-transparent"
          style={{ zIndex: pctMin > 50 ? 5 : 3 }}
          aria-label="Minimum amount"
        />

        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={valueMax}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (v >= valueMin) onChange(valueMin, v);
          }}
          className="amount-range-thumb pointer-events-none absolute inset-x-0 top-0 h-full w-full appearance-none bg-transparent"
          style={{ zIndex: pctMax < 50 ? 5 : 4 }}
          aria-label="Maximum amount"
        />
      </div>

      {/* Value labels — positioned below the track */}
      <div className="absolute inset-x-0 -bottom-3.5 flex items-center justify-between px-0.5">
        <span
          className={cn(
            "text-[10px] font-semibold tabular-nums transition-colors",
            valueMin === min
              ? "text-muted-foreground/70"
              : valueMin >= 0
                ? "text-[#A7F3D0]"
                : "text-[#FCA5A5]",
          )}
        >
          ${formatCompact(valueMin)}
        </span>
        <span
          className={cn(
            "text-[10px] font-semibold tabular-nums transition-colors",
            valueMax === max
              ? "text-muted-foreground/70"
              : valueMax >= 0
                ? "text-[#A7F3D0]"
                : "text-[#FCA5A5]",
          )}
        >
          ${formatCompact(valueMax)}
        </span>
      </div>
    </div>
  );
}

export default function TransactionsPage() {
  return <Suspense><EditionTransactions /></Suspense>;
}

function EditionTransactions() {
  const { eligible } = useEdition();
  const params = useSearchParams();
  const router = useRouter();
  const href = useAppHref("/transactions");
  const scope = eligible ? readSearchScope(params) : null;
  if (!scope || scope.compare || scope.excludeId) return <Ledger />;
  return <Ledger key={params.toString()} scope={scope} clearScope={() => router.replace(href)} />;
}

function initialFilters(scope?: SearchScope): Filters {
  if (!scope) return { ...DEFAULT_TXN_FILTERS };
  const { categoryGroupId, categoryId, warningOnly, amountMin, amountMax } = scope;
  return {
    ...DEFAULT_TXN_FILTERS,
    search: scope.search ?? "",
    dateFrom: scope.dateFrom ?? "",
    dateTo: scope.dateTo ?? "",
    categoryGroupId: categoryGroupId == null ? "" : String(categoryGroupId),
    categoryId: categoryId == null ? "" : String(categoryId),
    countryIso: scope.countryIso ?? "",
    flowTheme: scope.flowTheme ?? "",
    subcategoryType: scope.subcategoryType ?? "",
    warningOnly: warningOnly === "true",
    isRecurring: scope.isRecurring ?? "",
    editionAmount: amountMin != null || amountMax != null ? { amountMin, amountMax } : undefined,
  };
}

function Ledger({ scope, clearScope }: { scope?: SearchScope; clearScope?: () => void }) {
  const uploadHref = useAppHref("/upload");
  const [txns, setTxns] = useState<Transaction[]>([]);
  const [total, setTotal] = useState(0);
  const [statementCount, setStatementCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [filtersSheetOpen, setFiltersSheetOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [listRefreshKey, setListRefreshKey] = useState(0);
  const [deleteInProgress, setDeleteInProgress] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(() => initialFilters(scope));
  const resetFilters = useCallback(() => {
    if (clearScope) clearScope();
    else setFilters({ ...DEFAULT_TXN_FILTERS });
  }, [clearScope]);
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; txn: Transaction } | null>(null);
  useEffect(() => {
    const openWarnings = () => setFilters((f) => (f.warningOnly ? f : { ...f, warningOnly: true }));
    if (new URLSearchParams(window.location.search).get("warnings") === "1") openWarnings();
    window.addEventListener(FINTRK_SHOW_WARNINGS, openWarnings);
    return () => window.removeEventListener(FINTRK_SHOW_WARNINGS, openWarnings);
  }, []);
  const loadMoreGuardRef = useRef(false);
  const scrollSentinelRef = useRef<HTMLDivElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const txnsRef = useRef<Transaction[]>([]);
  const filtersRef = useRef(filters);
  const selectedIdsRef = useRef(selectedIds);
  /** Row ids in the order they are shown, for shift-click ranges. */
  const visibleIdsRef = useRef<string[]>([]);
  const lastSelectedRef = useRef<string | null>(null);
  const lastRowIdRef = useRef<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [totals, setTotals] = useState<PulseTotals | null>(null);
  const [breakdown, setBreakdown] = useState<CategoryBreakdownRow[]>([]);
  const [groupMode, setGroupMode] = useState<GroupMode>("day");
  /** Groups whose open/closed state differs from the "collapse all" default. */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [collapseAll, setCollapseAll] = useState(false);
  /** Category overview: the one category whose rows are listed (0 = uncategorized). */
  const [openGroup, setOpenGroup] = useState<number | null>(null);
  /** Rows in the listed set (one category in the overview, else the whole filter). */
  const [listTotal, setListTotal] = useState(0);
  const listGroupIdRef = useRef<number | undefined>(undefined);
  const { categories: userCats, palette } = useUserCategories();
  useEffect(() => {
    txnsRef.current = txns;
    filtersRef.current = filters;
    selectedIdsRef.current = selectedIds;
  });
  /** Bumps when filters/sort change so in-flight load-more responses are ignored. */
  const listVersionRef = useRef(0);
  const [categoryOptions, setCategoryOptions] = useState<CategorySlicerOption[]>([]);
  const [periodMonths, setPeriodMonths] = useState<string[]>([]);
  const [distinctLabels, setDistinctLabels] = useState<string[]>([]);

  const loadDistinctLabels = useCallback(() => {
    fetch("/api/transactions/labels")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.labels)) setDistinctLabels(d.labels);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadDistinctLabels();
  }, [loadDistinctLabels]);

  useEffect(() => {
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, loadDistinctLabels);
    return () => window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, loadDistinctLabels);
  }, [loadDistinctLabels]);

  const categoryOptionsForSlicer = useMemo(() => {
    if (!filters.flowTheme) return categoryOptions;
    return categoryOptions.filter((o) => o.flowTheme === filters.flowTheme);
  }, [categoryOptions, filters.flowTheme]);

  const onFlowThemeSelect = useCallback(
    (ft: string) => {
      setFilters((f) => {
        let categoryId = f.categoryId;
        if (ft && f.categoryId) {
          const opt = categoryOptions.find((o) => o.value === f.categoryId);
          if (opt && opt.flowTheme !== ft) categoryId = "";
        }
        let subcategoryType = f.subcategoryType;
        if (ft && ft !== "outflow") {
          subcategoryType = "";
        }
        return { ...f, flowTheme: ft, categoryId, subcategoryType };
      });
    },
    [categoryOptions],
  );

  useEffect(() => {
    fetch("/api/transactions/filter-options")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.categories)) setCategoryOptions(d.categories);
        if (Array.isArray(d.months)) setPeriodMonths(d.months);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const reloadFilterOptions = () => {
      fetch("/api/transactions/filter-options")
        .then((r) => r.json())
        .then((d) => {
          if (Array.isArray(d.categories)) setCategoryOptions(d.categories);
          if (Array.isArray(d.months)) setPeriodMonths(d.months);
        })
        .catch(() => {});
    };
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, reloadFilterOptions);
    return () => window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, reloadFilterOptions);
  }, []);

  /** Drop category filter if missing, or if it does not match the selected parent flow. */
  useEffect(() => {
    if (!filters.categoryId) return;
    // The options endpoint omits unused categories. A search for one should stay empty.
    if (filters.categoryId === String(scope?.categoryId)) return;
    if (categoryOptions.length === 0) return;
    const opt = categoryOptions.find((o) => o.value === filters.categoryId);
    if (!opt) {
      setFilters((f) => ({ ...f, categoryId: "" }));
      return;
    }
    if (filters.flowTheme && opt.flowTheme !== filters.flowTheme) {
      setFilters((f) => ({ ...f, categoryId: "" }));
    }
  }, [categoryOptions, filters.categoryId, filters.flowTheme, scope?.categoryId]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [
    filters.search,
    filters.accountId,
    filters.categoryId,
    filters.categoryGroupId,
    filters.flowTheme,
    filters.subcategoryType,
    filters.dateFrom,
    filters.dateTo,
    filters.isRecurring,
    filters.warningOnly,
    filters.accountKind,
    filters.accountNumber,
    filters.amountMin,
    filters.amountMax,
    filters.editionAmount,
    filters.countryIso,
    filters.merchant,
    filters.label,
    filters.sortBy,
    filters.sortDir,
  ]);

  /** Click toggles one row. Shift-click extends from the last row touched. */
  const handleSelect = useCallback((id: string, shiftKey: boolean) => {
    const anchor = lastSelectedRef.current;
    lastSelectedRef.current = id;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && anchor && anchor !== id) {
        const select = !prev.has(id);
        for (const rowId of rangeBetween(visibleIdsRef.current, anchor, id)) {
          if (select) next.add(rowId);
          else next.delete(rowId);
        }
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectMany = useCallback((ids: string[], select: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (select) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const saveTransactionNote = useCallback((id: string, note: string | null, scope: "this" | "merchant", mName: string | null) => {
    if (scope === "merchant" && mName) {
      setTxns((prev) => prev.map((t) =>
        transactionMatchesMerchantKey(t.merchantName, t.rawDescription, mName) ? { ...t, note } : t,
      ));
    } else {
      setTxns((prev) => prev.map((t) => (t.id === id ? { ...t, note } : t)));
    }
  }, []);

  const saveTransactionLabel = useCallback((id: string, label: string | null, scope: "this" | "merchant", mName: string | null) => {
    if (scope === "merchant" && mName) {
      setTxns((prev) => prev.map((t) =>
        transactionMatchesMerchantKey(t.merchantName, t.rawDescription, mName) ? { ...t, label } : t,
      ));
    } else {
      setTxns((prev) => prev.map((t) => (t.id === id ? { ...t, label } : t)));
    }
  }, []);

  const saveMerchantName = useCallback(async (
    id: string,
    newName: string | null,
    applyAll: boolean,
    oldName: string | null,
  ) => {
    if (!newName) return;
    try {
      const res = await fetch("/api/transactions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionId: id,
          merchantName: newName,
          applyToAllMerchants: applyAll,
          oldMerchantName: oldName,
        }),
      });
      if (res.ok) {
        if (applyAll && oldName) {
          const oldLower = oldName.trim().toLowerCase();
          setTxns((prev) => prev.map((t) =>
            t.merchantName?.trim().toLowerCase() === oldLower
              ? { ...t, merchantName: newName }
              : t,
          ));
        } else {
          setTxns((prev) => prev.map((t) => (t.id === id ? { ...t, merchantName: newName } : t)));
        }
        dispatchTransactionsChanged();
      }
    } catch { /* keep existing */ }
  }, []);

  const saveCategory = useCallback(async (
    txnId: string,
    categoryId: number,
    scope: "this" | "merchant" | "label",
    merchantName: string | null,
    label: string | null,
    resolvedCategoryName: string | null,
    resolvedSubcategoryName: string | null,
  ) => {
    try {
      const res = await fetch("/api/transactions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionId: txnId,
          categoryId,
          categoryApplyScope: scope,
          categoryMerchantName: scope === "merchant" && merchantName ? merchantName : undefined,
          categoryLabel: scope === "label" ? label : undefined,
        }),
      });
      if (res.ok) {
        const patch = {
          categoryId,
          categoryName: resolvedCategoryName,
          subcategoryName: resolvedSubcategoryName,
        };
        if (scope === "merchant" && merchantName) {
          setTxns((prev) => prev.map((t) =>
            transactionMatchesMerchantKey(t.merchantName, t.rawDescription, merchantName) ? { ...t, ...patch } : t,
          ));
        } else if (scope === "label" && label) {
          setTxns((prev) => prev.map((t) =>
            t.label?.trim() === label.trim() ? { ...t, ...patch } : t,
          ));
        } else {
          setTxns((prev) => prev.map((t) => (t.id === txnId ? { ...t, ...patch } : t)));
        }
        dispatchTransactionsChanged();
      }
    } catch { /* keep existing */ }
  }, []);

  const toggleWarningFlag = useCallback(async (id: string, nextWarningFlag: boolean) => {
    const txns = txnsRef.current;
    const target = txns.find((t) => t.id === id);
    const targetMerchantKey = warningMerchantKey(target?.merchantName ?? null);
    const matchesTarget = (txn: Transaction) =>
      targetMerchantKey ? warningMerchantKey(txn.merchantName) === targetMerchantKey : txn.id === id;

    setTxns((prev) => prev.map((t) => (matchesTarget(t) ? { ...t, warningFlag: nextWarningFlag } : t)));
    try {
      const res = await fetch("/api/transactions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionId: id,
          warningFlag: nextWarningFlag,
        }),
      });
      if (!res.ok) {
        setTxns((prev) => prev.map((t) => (matchesTarget(t) ? { ...t, warningFlag: !nextWarningFlag } : t)));
        return;
      }
      if (filtersRef.current.warningOnly && !nextWarningFlag) {
        const visibleRemovedCount = txns.filter(matchesTarget).length;
        setTxns((prev) => prev.filter((t) => !matchesTarget(t)));
        setTotal((prev) => Math.max(0, prev - visibleRemovedCount));
        setListTotal((prev) => Math.max(0, prev - visibleRemovedCount));
      }
      dispatchTransactionsChanged({ quietWarnings: true });
    } catch {
      setTxns((prev) => prev.map((t) => (matchesTarget(t) ? { ...t, warningFlag: !nextWarningFlag } : t)));
    }
  }, []);

  const handleIgnored = useCallback((info: { scope: "item" | "name"; transactionId: string; nameKey: string }) => {
    setTxns((prev) =>
      prev.filter((t) =>
        info.scope === "item"
          ? t.id !== info.transactionId
          : !transactionMatchesMerchantKey(t.merchantName, t.rawDescription, info.nameKey),
      ),
    );
    setListRefreshKey((k) => k + 1);
  }, []);

  /** Recategorize every selected row at once. */
  const bulkCategorize = useCallback(
    async (categoryId: number, categoryName: string, subcategoryName: string | null) => {
      const ids = Array.from(selectedIdsRef.current);
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      setTxns((prev) =>
        prev.map((t) => (idSet.has(t.id) ? { ...t, categoryId, categoryName, subcategoryName } : t)),
      );
      setSelectedIds(new Set());
      try {
        const res = await fetch("/api/transactions", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transactionIds: ids, categoryId }),
        });
        if (!res.ok) throw new Error("Update failed");
        dispatchTransactionsChanged();
      } catch {
        setListRefreshKey((k) => k + 1);
      }
    },
    [],
  );

  const changeGroupMode = useCallback((mode: GroupMode) => {
    setGroupMode(mode);
    setCollapsed(new Set());
    setCollapseAll(false);
    setOpenGroup(null);
    try {
      window.localStorage.setItem(GROUP_MODE_KEY, mode);
    } catch {
      /* storage can be unavailable */
    }
    setFilters((f) => {
      if (mode === "category") return { ...f, sortBy: "category", sortDir: "asc" };
      if (mode === "merchant") return { ...f, sortBy: "merchant_name", sortDir: "asc" };
      if (mode === "none") return f;
      return f.sortBy === "posted_date" ? f : { ...f, sortBy: "posted_date", sortDir: "desc" };
    });
  }, []);

  /** Come back to the grouping used last time on this device. */
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const saved = window.localStorage.getItem(GROUP_MODE_KEY);
        if (isGroupMode(saved) && saved !== "day") changeGroupMode(saved);
      } catch {
        /* storage can be unavailable */
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [changeGroupMode]);

  /** A rename or delete in the category menu shows on the rows right away. */
  useEffect(() => {
    const onCategories = (e: Event) => {
      const detail = (e as CustomEvent<CategoriesChangedDetail>).detail;
      if (!detail) return;
      if (detail.kind === "sync") {
        setListRefreshKey((k) => k + 1);
        return;
      }
      setTxns((prev) => applyCategoryChangeToRows(prev, detail));
      setBreakdown((prev) => applyCategoryChangeToRows(prev, detail));
    };
    window.addEventListener(FINTRK_CATEGORIES_CHANGED, onCategories);
    return () => window.removeEventListener(FINTRK_CATEGORIES_CHANGED, onCategories);
  }, []);

  /** After an edit, refresh the totals and the color breakdown without reloading the list. */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onChanged = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const version = listVersionRef.current;
        const params = buildTransactionQueryParams(filtersRef.current, 1, -1);
        params.set("limit", "1");
        fetch(`/api/transactions?${params}`)
          .then((r) => r.json())
          .then((data) => {
            if (version !== listVersionRef.current) return;
            const nextTotals = pickTotals(data.amountTotals);
            if (nextTotals) setTotals(nextTotals);
            if (Array.isArray(data.categoryBreakdown)) setBreakdown(data.categoryBreakdown);
          })
          .catch(() => {});
      }, 600);
    };
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
    };
  }, []);

  const handleTimePreset = useCallback((preset: TimePresetId) => {
    setFilters((f) => {
      if (preset === "all") {
        return { ...f, dateFrom: "", dateTo: "" };
      }
      const { from, to } = rollingRange(preset);
      return { ...f, dateFrom: from, dateTo: to };
    });
  }, []);

  const toggleWarningOnlyFilter = useCallback(() => {
    setFilters((f) => ({ ...f, warningOnly: !f.warningOnly }));
  }, []);

  const currency = totals?.currency ?? txns[0]?.baseCurrency ?? "USD";

  /** Every category in the current filter with its real totals, largest spend first. */
  const categoryList = useMemo(() => {
    const byKey = new Map<string, CategorySummary>();
    for (const row of breakdown) {
      if (row.currency !== currency) continue;
      const key = categoryKey(row.categoryName);
      let item = byKey.get(key);
      if (!item) {
        item = {
          key,
          id: row.groupId ?? 0,
          name: row.categoryName?.trim() || null,
          out: 0,
          in: 0,
          count: 0,
          counted: false,
          subs: [],
        };
        byKey.set(key, item);
      }
      item.count += row.count;
      if (!row.excluded) {
        item.out += row.out;
        item.in += row.in;
        item.counted = true;
      }
      item.subs.push({
        id: row.subcategoryName ? row.categoryId : null,
        name: row.subcategoryName?.trim() || null,
        out: row.out,
        in: row.in,
        count: row.count,
        counted: !row.excluded,
      });
    }
    const list = Array.from(byKey.values());
    for (const item of list) item.subs.sort((a, b) => b.out - a.out || b.in - a.in);
    return list.sort(
      (a, b) => b.out - a.out || b.in - a.in || (a.name ?? "~").localeCompare(b.name ?? "~"),
    );
  }, [breakdown, currency]);

  const focusedGroupId = filters.categoryGroupId ? Number(filters.categoryGroupId) : null;
  const openCategoryId =
    groupMode !== "category"
      ? null
      : (focusedGroupId ?? openGroup ?? (categoryList.length === 1 ? categoryList[0].id : null));
  /** In the category overview only the open category is listed; totals stay whole. */
  const listGroupId = groupMode === "category" ? (openCategoryId ?? -1) : undefined;
  useEffect(() => {
    listGroupIdRef.current = listGroupId;
  });

  /** Data changed on another device or tab: reload the rows on screen. */
  useEffect(() => {
    const reload = () => setListRefreshKey((k) => k + 1);
    window.addEventListener(FINTRK_DATA_REFRESHED, reload);
    return () => window.removeEventListener(FINTRK_DATA_REFRESHED, reload);
  }, []);

  /** Initial / filter change: replace list from page 1. */
  useEffect(() => {
    let cancelled = false;
    listVersionRef.current += 1;
    setLoading(true);
    loadMoreGuardRef.current = false;
    const params = buildTransactionQueryParams(filters, 1, listGroupId);
    const url = `/api/transactions?${params}`;
    // Paint the last copy of this exact view at once; the request below replaces it.
    const cached = peekCached<{ data?: Transaction[]; total?: number; listTotal?: number }>(url);
    if (cached?.data.data) {
      setTxns(dedupeTransactionsById(cached.data.data));
      if (typeof cached.data.total === "number") setTotal(cached.data.total);
      if (typeof cached.data.listTotal === "number") setListTotal(cached.data.listTotal);
    }
    void (async () => {
      try {
        const res = await fetch(url);
        const data = await res.json();
        if (cancelled) return;
        if (data.data) {
          setTxns(dedupeTransactionsById(data.data));
          setTotal(typeof data.total === "number" ? data.total : 0);
          setListTotal(
            typeof data.listTotal === "number" ? data.listTotal : typeof data.total === "number" ? data.total : 0,
          );
          setStatementCount(typeof data.statementCount === "number" ? data.statementCount : 0);
          setTotals(pickTotals(data.amountTotals));
          setBreakdown(Array.isArray(data.categoryBreakdown) ? data.categoryBreakdown : []);
        } else {
          setTxns([]);
          setTotal(0);
          setListTotal(0);
          setStatementCount(0);
        }
      } catch {
        if (!cancelled) {
          setTxns([]);
          setTotal(0);
          setListTotal(0);
          setStatementCount(0);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [filters, listRefreshKey, listGroupId]);

  const loadMore = useCallback(async () => {
    if (loading || loadMoreGuardRef.current) return;
    const len = txnsRef.current.length;
    if (len >= listTotal || listTotal === 0) return;
    const version = listVersionRef.current;
    loadMoreGuardRef.current = true;
    setLoadingMore(true);
    const nextPage = Math.floor(len / TRANSACTION_PAGE_SIZE) + 1;
    try {
      const params = buildTransactionQueryParams(filters, nextPage, listGroupId);
      params.set("rowsOnly", "1");
      const res = await fetch(`/api/transactions?${params}`);
      const data = await res.json();
      if (version !== listVersionRef.current) return;
      if (data.data?.length) {
        setTxns((prev) => {
          const seen = new Set(prev.map((t) => t.id));
          const merged = [...prev];
          for (const row of data.data) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            merged.push(row);
          }
          return merged;
        });
      }
      if (typeof data.total === "number") setTotal(data.total);
      if (typeof data.listTotal === "number") setListTotal(data.listTotal);
      if (typeof data.statementCount === "number") setStatementCount(data.statementCount);
    } catch {
      /* keep existing rows */
    } finally {
      loadMoreGuardRef.current = false;
      setLoadingMore(false);
    }
  }, [filters, loading, listTotal, listGroupId]);

  const hasMore = listTotal > 0 && txns.length < listTotal;

  useEffect(() => {
    const root = tableScrollRef.current;
    const el = scrollSentinelRef.current;
    if (!root || !el || !hasMore || loading || collapseAll) return;
    const obs = new IntersectionObserver(
      (entries) => {
        const hit = entries.some((e) => e.isIntersecting);
        if (hit) void loadMore();
      },
      // Ask for the next page about two screens before the reader gets there.
      { root, rootMargin: "120px 0px 1600px 0px", threshold: 0 },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loadMore, loading, txns.length, collapseAll, openCategoryId]);

  const toggleSort = (col: string) => {
    // Groups follow the sort: by amount there are no groups, by date they are days.
    const nextMode: GroupMode | null =
      col === "base_amount" && groupMode !== "none"
        ? "none"
        : col === "posted_date" && (groupMode === "category" || groupMode === "merchant" || groupMode === "none")
          ? "day"
          : null;
    if (nextMode) {
      setGroupMode(nextMode);
      setCollapsed(new Set());
      setCollapseAll(false);
      try {
        window.localStorage.setItem(GROUP_MODE_KEY, nextMode);
      } catch {
        /* storage can be unavailable */
      }
    }
    setFilters((f) => ({
      ...f,
      sortBy: col,
      sortDir: f.sortBy === col && f.sortDir === "desc" ? "asc" : "desc",
    }));
  };

  const confirmDeleteSelected = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setDeleteInProgress(true);
    setDeleteError(null);
    try {
      const res = await fetch("/api/transactions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionIds: ids }),
      });
      const deleteJson = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof deleteJson.error === "string" ? deleteJson.error : "Delete failed");
      setSelectedIds(new Set());
      setDeleteConfirmOpen(false);
      setListRefreshKey((k) => k + 1);
      dispatchTransactionsChanged();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setDeleteInProgress(false);
    }
  }, [selectedIds]);

  const selectedCount = selectedIds.size;

  const openCategory = openCategoryId == null ? null : (categoryList.find((c) => c.id === openCategoryId) ?? null);
  /** Rows that belong under the open category (older rows stay out while the new ones load). */
  const openRows = useMemo(
    () => (openCategory ? txns.filter((t) => categoryKey(t.categoryName) === openCategory.key) : []),
    [txns, openCategory],
  );
  const groups = useMemo(
    () => (groupMode === "category" ? buildGroups(openRows, "subcategory") : buildGroups(txns, groupMode)),
    [txns, openRows, groupMode],
  );
  const amountScale = useMemo(() => amountScaleFor(txns), [txns]);
  const isCollapsed = useCallback(
    (key: string) => (groupMode === "category" ? false : collapseAll !== collapsed.has(key)),
    [groupMode, collapseAll, collapsed],
  );

  const selectedNet = useMemo(() => {
    if (selectedIds.size === 0) return 0;
    let sum = 0;
    for (const t of txns) {
      if (selectedIds.has(t.id)) sum += parseFloat(t.baseAmount) || 0;
    }
    return sum;
  }, [selectedIds, txns]);

  useEffect(() => {
    visibleIdsRef.current = groups.flatMap((g) => (isCollapsed(g.key) ? [] : g.rows.map((r) => r.id)));
  }, [groups, isCollapsed]);

  const listedRows = groupMode === "category" ? openRows : txns;
  const allLoadedSelected = listedRows.length > 0 && listedRows.every((t) => selectedIds.has(t.id));
  const allCollapsed = groups.length > 0 && groups.every((g) => isCollapsed(g.key));

  /** Open one category in the overview and bring its header to the top of the list. */
  const toggleCategory = useCallback((id: number) => {
    setOpenGroup((prev) => (prev === id ? null : id));
    requestAnimationFrame(() => {
      const root = tableScrollRef.current;
      const head = root?.querySelector<HTMLElement>(`[data-category-group="${id}"]`);
      if (!root || !head) return;
      const columnHead = root.querySelector<HTMLElement>("[data-column-head]");
      const offset = columnHead && columnHead.offsetHeight > 0 ? columnHead.offsetHeight : 0;
      root.scrollTop += head.getBoundingClientRect().top - root.getBoundingClientRect().top - offset;
    });
  }, []);

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const focusCategoryGroup = useCallback((id: number | null) => {
    setFilters((f) => ({ ...f, categoryGroupId: id == null ? "" : String(id), categoryId: "" }));
    setOpenGroup(null);
  }, []);

  const focusCategoryLeaf = useCallback((id: number | null) => {
    setFilters((f) => ({ ...f, categoryId: id == null ? "" : String(id) }));
  }, []);

  const applyRowFilter = useCallback((txn: Transaction, kind: RowFilterKind, scope: RowFilterScope) => {
    const posted = txn.postedDate;
    const range =
      scope === "month"
        ? monthKeyToDateRange(posted.slice(0, 7))
        : scope === "year"
          ? yearKeyToDateRange(posted.slice(0, 4))
          : { dateFrom: "", dateTo: "" };
    let categoryGroupId = "";
    let categoryId = "";
    if (kind === "category" || kind === "subcategory") {
      for (const category of userCats) {
        if (category.id === txn.categoryId) {
          categoryGroupId = String(category.id);
          break;
        }
        const sub = category.subcategories.find((item) => item.id === txn.categoryId);
        if (sub) {
          if (kind === "category") categoryGroupId = String(category.id);
          else categoryId = String(sub.id);
          break;
        }
      }
      if (kind === "subcategory" && !categoryId && txn.categoryId != null && txn.subcategoryName) {
        categoryId = String(txn.categoryId);
      }
      if (kind === "category" && !categoryGroupId && txn.categoryId != null && !txn.subcategoryName) {
        categoryGroupId = String(txn.categoryId);
      }
    }
    setFilters((current) => ({
      ...DEFAULT_TXN_FILTERS,
      sortBy: current.sortBy,
      sortDir: current.sortDir,
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
      merchant: kind === "merchant" ? transactionMerchantKey(txn.merchantName, txn.rawDescription) : "",
      label: kind === "label" ? (txn.label?.trim() ?? "") : "",
      categoryGroupId,
      categoryId,
    }));
    setRowMenu(null);
  }, [userCats]);

  /** Keyboard: arrows or J/K move, X selects, C / L / N open the category, label and note editors. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || hasOpenEscapeLayer()) return;
      if (e.key === "Escape" && txnFiltersDirty(filtersRef.current)) {
        e.preventDefault();
        resetFilters();
        return;
      }
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target) {
        const tag = target.tagName;
        const typing =
          (tag === "INPUT" && (target as HTMLInputElement).type !== "checkbox") ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable;
        if (typing) return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const root = tableScrollRef.current;
      if (!root) return;

      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (e.key === "Escape") {
        if (selectedIdsRef.current.size > 0) setSelectedIds(new Set());
        return;
      }

      const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-txn-row]"));
      if (rows.length === 0) return;
      const focused =
        document.activeElement instanceof HTMLElement
          ? document.activeElement.closest<HTMLElement>("[data-txn-row]")
          : null;
      const current =
        focused ?? rows.find((r) => r.dataset.txnId === lastRowIdRef.current) ?? null;

      const down = e.key === "ArrowDown" || e.key === "j";
      const up = e.key === "ArrowUp" || e.key === "k";
      if (down || up) {
        e.preventDefault();
        const i = current ? rows.indexOf(current) : -1;
        const next = rows[down ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1)];
        if (next) {
          next.focus({ preventScroll: true });
          next.scrollIntoView({ block: "nearest" });
          lastRowIdRef.current = next.dataset.txnId ?? null;
        }
        return;
      }
      if (!current) return;
      const id = current.dataset.txnId;
      if (!id) return;
      const rowItselfFocused = document.activeElement === current || document.activeElement === document.body;
      if (e.key === "x" || (e.key === " " && rowItselfFocused)) {
        e.preventDefault();
        handleSelect(id, e.shiftKey);
        return;
      }
      const trigger = e.key === "c" ? "category" : e.key === "l" ? "label" : e.key === "n" ? "note" : null;
      if (trigger) {
        e.preventDefault();
        lastRowIdRef.current = id;
        current.querySelector<HTMLElement>(`[data-cell-trigger="${trigger}"]`)?.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSelect, resetFilters]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-app-canvas">
      <div className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col px-2.5 py-3 sm:px-4 sm:py-4">
        {deleteConfirmOpen && (
          <div
            className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="txn-delete-title"
            onClick={() => {
              if (!deleteInProgress) {
                setDeleteConfirmOpen(false);
                setDeleteError(null);
              }
            }}
          >
            <div
              className="w-full max-w-md rounded-xl border border-chart-border bg-popover p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h2 id="txn-delete-title" className="text-lg font-semibold text-white">
                Delete {selectedCount} transaction{selectedCount === 1 ? "" : "s"}?
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                This will permanently remove the selected transaction{selectedCount === 1 ? "" : "s"} from your
                database. This action cannot be undone.
              </p>
              {deleteError && (
                <p className="mt-3 text-sm text-red-400" role="alert">
                  {deleteError}
                </p>
              )}
              <div className="mt-6 flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={deleteInProgress}
                  onClick={() => {
                    setDeleteConfirmOpen(false);
                    setDeleteError(null);
                  }}
                  className="text-foreground"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={deleteInProgress}
                  className="bg-red-600 text-white hover:bg-red-600/90"
                  onClick={() => void confirmDeleteSelected()}
                >
                  {deleteInProgress ? "Deleting…" : "Delete permanently"}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Search + Amount range + Filters; extra filters slide open below */}
        <div className="mb-3 min-w-0 shrink-0 sm:mb-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.1 }}
            className="flex min-w-0 flex-col gap-6 pt-5 pb-4 sm:flex-row sm:flex-nowrap sm:items-center sm:gap-3"
          >
            <ResetFiltersButton
              onClick={resetFilters}
              disabled={!txnFiltersDirty(filters)}
            />
            <div className="relative w-full min-w-0 shrink-0 sm:w-[16.666%]">
              <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground sm:left-3" />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Search…"
                value={filters.search}
                onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
                className="h-10 w-full rounded-xl border border-chart-border bg-background py-0 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-[#0BC18D]/40 focus:outline-none focus:ring-1 focus:ring-[#0BC18D]/20 sm:pl-10"
              />
            </div>
            <div className="min-w-0 w-full sm:max-w-[22%] sm:flex-none">
              {scope && filters.editionAmount ? (
                <FilterChip label="Amount" value={scopePreview(filters.editionAmount, [])[0]}
                  onClear={() => setFilters((f) => ({ ...f, editionAmount: undefined }))} />
              ) : <AmountRangeSlider
                min={AMOUNT_RANGE_MIN}
                max={AMOUNT_RANGE_MAX}
                step={AMOUNT_STEP}
                valueMin={filters.amountMin}
                valueMax={filters.amountMax}
                onChange={(lo, hi) => setFilters((f) => ({ ...f, amountMin: lo, amountMax: hi }))}
              />}
            </div>
            <div className="min-w-0 w-full sm:max-w-[11.5rem] sm:flex-none">
              <TransactionPeriodFilter
                months={periodMonths}
                dateFrom={filters.dateFrom}
                dateTo={filters.dateTo}
                onChange={(dateFrom, dateTo) =>
                  setFilters((f) => ({ ...f, dateFrom, dateTo }))
                }
              />
            </div>
            <div className="flex w-full shrink-0 justify-stretch gap-2 sm:w-auto sm:justify-start">
              <button
                type="button"
                onClick={toggleWarningOnlyFilter}
                aria-pressed={filters.warningOnly}
                aria-label={
                  filters.warningOnly
                    ? "Highlighted transactions filter on. Click to show all transactions."
                    : "Show highlighted transactions only"
                }
                title={
                  filters.warningOnly
                    ? "Highlighted only — click again to show all transactions"
                    : "Show highlighted transactions only"
                }
                className={cn(
                  "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border px-0 transition-all",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ECAA0B]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0a]",
                  filters.warningOnly
                    ? "border-[#ECAA0B]/80 bg-[#ECAA0B]/15 text-[#ECAA0B] shadow-[0_0_24px_-8px_rgba(236,170,11,0.75)]"
                    : "border-chart-border bg-white/[0.045] text-muted-foreground/60 hover:border-[#ECAA0B]/45 hover:bg-[#ECAA0B]/10 hover:text-[#ECAA0B]/75",
                )}
              >
                <AlertTriangle
                  className={cn(
                    "h-4 w-4",
                    filters.warningOnly && "drop-shadow-[0_0_7px_rgba(236,170,11,0.95)]",
                  )}
                  fill={filters.warningOnly ? "currentColor" : "none"}
                  fillOpacity={filters.warningOnly ? 0.22 : undefined}
                  strokeWidth={2.4}
                  aria-hidden
                />
                <span className="sr-only">Highlighted only</span>
              </button>
              <button
                type="button"
                onClick={() => setFiltersSheetOpen((o) => !o)}
                className={cn(
                  "group relative flex h-10 w-full min-w-0 items-center justify-center gap-2 overflow-hidden rounded-xl border border-[#0BC18D]/45 bg-gradient-to-br from-[#0BC18D]/18 via-[#6D28D9]/12 to-[#2CA2FF]/15 px-4 text-sm font-semibold text-white shadow-[0_0_28px_-10px_rgba(11,193,141,0.55)] transition-[border-color,box-shadow,transform] sm:w-auto sm:min-w-[8.5rem]",
                  "hover:border-[#0BC18D]/80 hover:shadow-[0_0_36px_-8px_rgba(11,193,141,0.65)] active:scale-[0.98]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0BC18D]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0a0a]",
                )}
                aria-expanded={filtersSheetOpen}
                aria-controls="txn-filters-panel"
              >
                <span
                  className="pointer-events-none absolute inset-0 opacity-70 transition-opacity group-hover:opacity-100"
                  aria-hidden
                  style={{
                    background:
                      "radial-gradient(120% 80% at 0% 0%, rgba(11,193,141,0.22), transparent 55%), radial-gradient(100% 100% at 100% 100%, rgba(44,162,255,0.18), transparent 50%)",
                  }}
                />
                <SlidersHorizontal className="relative h-4 w-4 shrink-0 text-[#AD74FF]" aria-hidden />
                <span className="relative">Filters</span>
                <ChevronDown
                  className={cn(
                    "relative h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
                    filtersSheetOpen && "rotate-180",
                  )}
                  aria-hidden
                />
              </button>
            </div>
            <p className="flex h-10 shrink-0 items-center text-xs leading-none text-muted-foreground sm:ml-auto sm:text-right sm:text-sm">
              {total > 0 ? (
                <>
                  {total.toLocaleString()} transactions
                  {statementCount > 0 ? (
                    <>
                      <span className="text-muted-foreground/80 select-none" aria-hidden>
                        {"\u00A0\u00A0·\u00A0\u00A0"}
                      </span>
                      {statementCount.toLocaleString()}{" "}
                      {statementCount === 1 ? "statement" : "statements"}
                    </>
                  ) : null}
                </>
              ) : (
                "No transactions yet"
              )}
            </p>
          </motion.div>

          <div
            className={cn(
              "grid transition-[grid-template-rows] duration-300 ease-out",
              filtersSheetOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
            )}
          >
            <div className="min-h-0 overflow-hidden">
              <div
                id="txn-filters-panel"
                className="mt-3 rounded-xl border border-white/[0.10] bg-chart-muted px-3 py-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] sm:px-4"
              >
                <div className="flex max-h-[min(70vh,560px)] flex-col gap-3 overflow-y-auto overscroll-y-contain pr-0.5 [scrollbar-gutter:stable]">
                  {/* Period + Flow + expense type: stacked on small screens, one row from lg */}
                  <div className="flex flex-col gap-3 lg:flex-row lg:flex-nowrap lg:items-stretch lg:gap-2">
                    <div className="min-w-0 max-w-full shrink-0 self-start lg:flex-none">
                      <TimeSlicer
                        showLabel={false}
                        activePreset={detectTimePreset(filters.dateFrom, filters.dateTo)}
                        onSelect={handleTimePreset}
                      />
                    </div>
                    <div className="min-w-0 w-full lg:min-w-0 lg:flex-1 [&>div]:w-full [&>div]:max-w-none">
                      <FlowThemeSlicer
                        compact
                        selectedFlowTheme={filters.flowTheme}
                        onSelect={onFlowThemeSelect}
                      />
                    </div>
                    {(!filters.flowTheme || filters.flowTheme === "outflow") && (
                      <div className="min-w-0 w-full lg:min-w-0 lg:flex-1 [&>div]:w-full [&>div]:max-w-none">
                        <SubcategoryTypeSlicer
                          showLabel={false}
                          compact
                          selectedType={filters.subcategoryType}
                          onSelect={(t) =>
                            setFilters((f) => ({ ...f, subcategoryType: t }))
                          }
                        />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <CategorySlicer
                      showLabel={false}
                      options={categoryOptionsForSlicer}
                      selectedId={filters.categoryId}
                      onSelect={(categoryId) => setFilters((f) => ({ ...f, categoryId, categoryGroupId: "" }))}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {(filters.merchant || filters.label || filters.categoryGroupId || filters.categoryId ||
          (scope && (filters.countryIso || filters.flowTheme || filters.subcategoryType || filters.isRecurring))) && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {scope && filters.countryIso && (
              <FilterChip label="Country" value={countryDisplayName(filters.countryIso)}
                onClear={() => setFilters((f) => ({ ...f, countryIso: "" }))} />
            )}
            {scope && filters.flowTheme && (
              <FilterChip label="Flow" value={filters.flowTheme} onClear={() => onFlowThemeSelect("")} />
            )}
            {scope && filters.subcategoryType && (
              <FilterChip label="Type" value={filters.subcategoryType}
                onClear={() => setFilters((f) => ({ ...f, subcategoryType: "" }))} />
            )}
            {scope && filters.isRecurring && (
              <FilterChip label="Recurring" value={filters.isRecurring === "true" ? "Yes" : "No"}
                onClear={() => setFilters((f) => ({ ...f, isRecurring: "" }))} />
            )}
            {filters.merchant ? (
              <FilterChip
                label="Merchant"
                value={filters.merchant}
                onClear={() => setFilters((f) => ({ ...f, merchant: "" }))}
              />
            ) : null}
            {filters.label ? (
              <FilterChip
                label="Label"
                value={filters.label}
                onClear={() => setFilters((f) => ({ ...f, label: "" }))}
              />
            ) : null}
            {filters.categoryGroupId ? (
              <FilterChip
                label="Category"
                value={categoryChip(userCats, filters.categoryGroupId).value}
                onClear={() => setFilters((f) => ({ ...f, categoryGroupId: "" }))}
              />
            ) : null}
            {filters.categoryId ? (
              <FilterChip
                label={categoryChip(userCats, filters.categoryId).label}
                value={categoryChip(userCats, filters.categoryId).value}
                onClear={() => setFilters((f) => ({ ...f, categoryId: "" }))}
              />
            ) : null}
          </div>
        )}

        <TransactionsPulse
          breakdown={breakdown}
          totals={totals}
          focusGroupId={filters.categoryGroupId ? Number(filters.categoryGroupId) : null}
          focusLeafId={filters.categoryId ? Number(filters.categoryId) : null}
          onFocusGroup={focusCategoryGroup}
          onFocusLeaf={focusCategoryLeaf}
        />

        {/* Transaction Table — fills remaining viewport; list scrolls inside */}
        <Card className="flex min-h-0 flex-1 flex-col overflow-hidden border-chart-border bg-chart-surface py-0 text-card-foreground shadow-chart rounded-xl sm:rounded-2xl">
          <CardContent className="flex min-h-0 flex-1 flex-col p-0">
            {loading && txns.length === 0 && !(groupMode === "category" && categoryList.length > 0) ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-8">
                <Loader2 className="h-8 w-8 animate-spin text-[#0BC18D]/90" aria-hidden />
                <p className="text-xs text-muted-foreground">Loading transactions…</p>
              </div>
            ) : txns.length > 0 || (groupMode === "category" && categoryList.length > 0) ? (
              <>
                {/* Grouping and shortcuts */}
                <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-chart-border px-2.5 py-1.5 sm:px-4">
                  <span className="text-[9.5px] font-semibold uppercase tracking-[0.13em] text-muted-foreground">Group</span>
                  <div className="inline-flex rounded-lg border border-chart-border bg-chart-muted p-0.5" role="radiogroup" aria-label="Group transactions by">
                    {GROUP_OPTIONS.map(({ id, label, Icon, title }) => {
                      const active = groupMode === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          title={title}
                          onClick={() => changeGroupMode(id)}
                          className={cn(
                            "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors",
                            active
                              ? "bg-[#0BC18D]/18 text-[#0BC18D] shadow-[inset_0_0_0_1px_rgba(11,193,141,0.35)]"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <Icon className="h-3.5 w-3.5" aria-hidden />
                          <span className="hidden sm:inline">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                  {groupMode !== "none" && groupMode !== "category" ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCollapseAll(!allCollapsed);
                        setCollapsed(new Set());
                      }}
                      className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
                    >
                      {allCollapsed ? (
                        <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden />
                      )}
                      {allCollapsed ? "Expand all" : "Collapse all"}
                    </button>
                  ) : null}
                  <span className="ml-auto hidden items-center gap-1 text-[10px] text-muted-foreground/80 xl:inline-flex">
                    <span className="tx-kbd">↑</span>
                    <span className="tx-kbd">↓</span>
                    move
                    <span className="tx-kbd ml-2">C</span>
                    category
                    <span className="tx-kbd ml-2">L</span>
                    label
                    <span className="tx-kbd ml-2">N</span>
                    note
                    <span className="tx-kbd ml-2">X</span>
                    select
                    <span className="tx-kbd ml-2">/</span>
                    search
                  </span>
                </div>
                <div
                  ref={tableScrollRef}
                  onFocusCapture={(e) => {
                    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-txn-row]");
                    if (row?.dataset.txnId) lastRowIdRef.current = row.dataset.txnId;
                  }}
                  className={cn(
                    "flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-auto overscroll-y-contain [scrollbar-gutter:stable] transition-opacity",
                    loading && "opacity-60",
                  )}
                >
                  {/* Desktop header — sticky within scroll area */}
                  <div data-column-head className={cn("sticky top-0 z-10 hidden h-[26px] shrink-0 sm:grid sm:items-center sm:justify-items-stretch gap-1 border-b border-chart-border bg-popover px-3 sm:px-4", TRANSACTION_TABLE_ROW_GRID)}>
                    <div className="flex min-w-0 items-center justify-center gap-1">
                      <span className="inline-flex w-7 shrink-0" aria-hidden />
                      <button
                        type="button"
                        onClick={() => toggleSort("posted_date")}
                        className={cn(
                          "flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 whitespace-nowrap text-center text-[10px] font-medium leading-none tracking-wide hover:text-foreground",
                          filters.sortBy === "posted_date" ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        Date <ArrowUpDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
                      </button>
                    </div>
                    <span className="block w-full min-w-0 text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Description</span>
                    <span className="block w-full min-w-0 truncate text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Label</span>
                    <div className="flex min-w-0 w-full justify-center px-0.5 text-center">
                      <span className="truncate max-w-full text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Category / Subcategory</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleSort("base_amount")}
                      className={cn(
                        "flex w-full min-w-0 cursor-pointer items-center justify-center gap-1 text-center text-[10px] font-medium leading-none tracking-wide hover:text-foreground",
                        filters.sortBy === "base_amount" ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      Amount <ArrowUpDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
                    </button>
                    <span className="block w-full text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Flags</span>
                    <span className="block w-full min-w-0 text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Note</span>
                    <div className="flex items-center justify-start pl-[3px]">
                      <input
                        type="checkbox"
                        checked={allLoadedSelected}
                        onChange={(e) => selectMany(visibleIdsRef.current, e.target.checked)}
                        aria-label="Select every loaded transaction"
                        title="Select every loaded transaction"
                        className="tx-check h-3.5 w-3.5 cursor-pointer"
                      />
                    </div>
                  </div>

                  {(() => {
                    const rowsOf = (rows: Transaction[], startIndex: number) => (
                      <div className="min-w-0 divide-y divide-chart-border/60">
                        {rows.map((txn, i) => (
                          <TxnRow
                            key={txn.id}
                            txn={txn}
                            rowIndex={startIndex + i}
                            userCategories={userCats}
                            allLabels={distinctLabels}
                            selected={selectedIds.has(txn.id)}
                            amountScale={amountScale}
                            onSelect={handleSelect}
                            onWarning={toggleWarningFlag}
                            onContextMenu={(event) => setRowMenu({ x: event.clientX, y: event.clientY, txn })}
                            onSavedMerchantName={saveMerchantName}
                            onSavedLabel={saveTransactionLabel}
                            onSavedCategory={saveCategory}
                            onSavedNote={saveTransactionNote}
                            onIgnored={handleIgnored}
                          />
                        ))}
                      </div>
                    );
                    const selectionOf = (rows: Transaction[]): "none" | "some" | "all" => {
                      const n = rows.reduce((sum, r) => sum + (selectedIds.has(r.id) ? 1 : 0), 0);
                      return n === 0 ? "none" : n === rows.length ? "all" : "some";
                    };
                    const sentinel = hasMore ? (
                      <div
                        ref={scrollSentinelRef}
                        className="flex min-h-[44px] shrink-0 items-center justify-center gap-2 border-t border-chart-border px-4 py-2"
                      >
                        {loadingMore ? (
                          <>
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0BC18D]/85" aria-hidden />
                            <span className="text-[10px] text-muted-foreground">Loading more…</span>
                          </>
                        ) : collapseAll ? (
                          <button
                            type="button"
                            onClick={() => void loadMore()}
                            className="cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
                          >
                            Load earlier transactions
                          </button>
                        ) : null}
                      </div>
                    ) : null;

                    if (groupMode === "category") {
                      const spendTotal = totals?.out ?? 0;
                      return (
                        <>
                          {categoryList.map((cat) => {
                            const open = openCategory?.key === cat.key;
                            const share =
                              cat.counted && spendTotal > 0 && cat.out > 0
                                ? `${((cat.out / spendTotal) * 100).toFixed(cat.out / spendTotal < 0.1 ? 1 : 0)}% of spend`
                                : !cat.counted
                                  ? "not counted in totals"
                                  : null;
                            const loadedAll = open && !hasMore && !loading;
                            return (
                              <section key={cat.key} className="min-w-0" aria-label={cat.name ?? "Uncategorized"} data-category-group={cat.id}>
                                <TransactionGroupHeader
                                  title={cat.name ?? "Uncategorized"}
                                  hint={null}
                                  countLabel={`${cat.count.toLocaleString()} ${cat.count === 1 ? "transaction" : "transactions"}`}
                                  meta={share}
                                  out={cat.out}
                                  income={cat.in}
                                  currency={currency}
                                  parts={cat.subs
                                    .filter((sub) => sub.counted && sub.out > 0)
                                    .map((sub) => ({
                                      label: sub.name ?? cat.name ?? "Uncategorized",
                                      color: palette.sub(cat.name, sub.name),
                                      value: sub.out,
                                    }))}
                                  accent={palette.category(cat.name)}
                                  categoryName={cat.name}
                                  collapsed={!open}
                                  onToggle={() => toggleCategory(cat.id)}
                                  selection={open ? selectionOf(openRows) : "none"}
                                  onSelectAll={
                                    open && openRows.length > 0
                                      ? (select) => selectMany(openRows.map((r) => r.id), select)
                                      : undefined
                                  }
                                  onFocus={cat.id !== 0 && focusedGroupId == null ? () => focusCategoryGroup(cat.id) : undefined}
                                />
                                {open ? (
                                  <div className="tx-group-body">
                                    {cat.subs.some((sub) => sub.id != null) ? (
                                      <div className="flex flex-wrap items-center gap-1.5 border-b border-chart-border/60 px-2.5 py-1.5 sm:pl-3 sm:pr-4">
                                        {cat.subs.map((sub) => {
                                          const active = sub.id != null && filters.categoryId === String(sub.id);
                                          const money = sub.out > 0 ? sub.out : sub.in;
                                          return (
                                            <button
                                              key={sub.name ?? "~none"}
                                              type="button"
                                              disabled={sub.id == null}
                                              aria-pressed={active}
                                              title={active ? "Show the whole category" : `Show only ${sub.name ?? cat.name}`}
                                              onClick={() =>
                                                setFilters((f) => ({
                                                  ...f,
                                                  categoryGroupId: active ? f.categoryGroupId : String(cat.id),
                                                  categoryId: active ? "" : String(sub.id),
                                                }))
                                              }
                                              className="cat-chip inline-flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2 text-[10.5px] font-medium disabled:cursor-default"
                                              data-open={active ? "true" : undefined}
                                              style={{ "--cc": palette.sub(cat.name, sub.name) } as CSSProperties}
                                            >
                                              <span className="cat-swatch h-2 w-2 shrink-0 rounded-full" aria-hidden />
                                              <span className="truncate text-foreground/90">{sub.name ?? "No subcategory"}</span>
                                              <span className="shrink-0 tabular-nums text-muted-foreground">
                                                {formatCurrencyInteger(money, currency)}
                                              </span>
                                            </button>
                                          );
                                        })}
                                      </div>
                                    ) : null}
                                    {openRows.length === 0 && loading ? (
                                      <div className="flex items-center justify-center gap-2 py-6 text-[11px] text-muted-foreground">
                                        <Loader2 className="h-4 w-4 animate-spin text-[#0BC18D]/85" aria-hidden />
                                        Loading {cat.name ?? "uncategorized"}…
                                      </div>
                                    ) : null}
                                    {(() => {
                                      let cursor = 0;
                                      return groups.map((group, gi) => {
                                        const start = cursor;
                                        cursor += group.rows.length;
                                        const subName = group.rows[0]?.subcategoryName?.trim() || null;
                                        const fact = cat.subs.find(
                                          (sub) => (sub.name ?? "").toLowerCase() === (subName ?? "").toLowerCase(),
                                        );
                                        const subCount = fact?.count ?? group.rows.length;
                                        const partial = !loadedAll && gi === groups.length - 1 && !fact;
                                        return (
                                          <div
                                            key={group.key}
                                            className="min-w-0"
                                            style={{ "--cc": palette.sub(cat.name, subName) } as CSSProperties}
                                          >
                                            <div className="tx-subgroup-head sticky top-8 z-[8] flex h-7 items-center gap-2 border-b border-chart-border/60 pl-2 pr-2.5 sm:top-[58px] sm:pl-3 sm:pr-4">
                                              <span className="cat-swatch h-2 w-2 shrink-0 rounded-full" aria-hidden />
                                              <span className="cat-ink truncate text-[11.5px] font-semibold">{group.title}</span>
                                              <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                                                {subCount.toLocaleString()}
                                                {partial ? "+" : ""}
                                                {fact && !fact.counted ? " · not counted in totals" : ""}
                                              </span>
                                              <span className="ml-auto flex shrink-0 items-center gap-3 pr-[26px] text-[11px] font-semibold tabular-nums">
                                                {(fact?.in ?? group.in) > 0 ? (
                                                  <span className="text-[#0E9F6E] dark:text-[#6EE7B7]">
                                                    +{formatCurrency(fact?.in ?? group.in, currency)}
                                                  </span>
                                                ) : null}
                                                {(fact?.out ?? group.out) > 0 ? (
                                                  <span className="text-muted-foreground">
                                                    −{formatCurrency(fact?.out ?? group.out, currency)}
                                                  </span>
                                                ) : null}
                                              </span>
                                            </div>
                                            <div className="tx-nested-rows">{rowsOf(group.rows, start)}</div>
                                          </div>
                                        );
                                      });
                                    })()}
                                    {sentinel}
                                  </div>
                                ) : null}
                              </section>
                            );
                          })}
                          <div className="h-16 shrink-0" aria-hidden />
                        </>
                      );
                    }

                    let rowCursor = 0;
                    return (
                      <>
                        {groups.map((group, gi) => {
                          const closed = isCollapsed(group.key);
                          const startIndex = rowCursor;
                          rowCursor += group.rows.length;
                          const partial = hasMore && gi === groups.length - 1;
                          const count = group.rows.length;
                          return (
                            <section key={group.key} className="min-w-0" aria-label={group.title}>
                              {groupMode !== "none" ? (
                                <TransactionGroupHeader
                                  title={group.title}
                                  hint={group.hint}
                                  countLabel={`${count.toLocaleString()}${partial ? "+" : ""} ${count === 1 ? "transaction" : "transactions"}`}
                                  out={group.out}
                                  income={group.in}
                                  currency={currency}
                                  parts={group.parts.map((part) => ({
                                    label: part.category ?? "Uncategorized",
                                    color: palette.category(part.category),
                                    value: part.value,
                                  }))}
                                  collapsed={closed}
                                  onToggle={() => toggleCollapsed(group.key)}
                                  selection={selectionOf(group.rows)}
                                  onSelectAll={(select) => selectMany(group.rows.map((r) => r.id), select)}
                                />
                              ) : null}
                              {closed || groupMode === "none" ? (
                                closed ? null : rowsOf(group.rows, startIndex)
                              ) : (
                                <div className="tx-group-body">{rowsOf(group.rows, startIndex)}</div>
                              )}
                            </section>
                          );
                        })}
                        {sentinel ?? <div className="h-16 shrink-0" aria-hidden />}
                      </>
                    );
                  })()}
                </div>
              </>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-2 py-8 text-center sm:py-12">
                <ArrowLeftRight className="mb-3 h-7 w-7 text-muted-foreground/50 sm:mb-4 sm:h-8 sm:w-8" />
                <p className="mb-3 text-xs text-muted-foreground sm:mb-4 sm:text-sm">No transactions found</p>
                <Link href={uploadHref}>
                  <Button className="bg-[#0BC18D] text-white hover:bg-[#0BC18D]/90">
                    <Upload className="w-4 h-4 mr-2" /> Upload Statement
                  </Button>
                </Link>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      {rowMenu ? (
        <RowFilterMenu
          txn={rowMenu.txn}
          x={rowMenu.x}
          y={rowMenu.y}
          categories={userCats}
          onClose={() => setRowMenu(null)}
          onPick={(kind, scope) => applyRowFilter(rowMenu.txn, kind, scope)}
        />
      ) : null}
      <BulkActionBar
        count={selectedCount}
        net={selectedNet}
        currency={currency}
        onCategorize={bulkCategorize}
        onDelete={() => {
          setDeleteError(null);
          setDeleteConfirmOpen(true);
        }}
        onClear={clearSelection}
      />
    </div>
  );
}
