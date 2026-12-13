"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, Dispatch, SetStateAction } from "react";
import { motion } from "framer-motion";
import {
  ArrowUpDown,
  CalendarDays,
  CalendarRange,
  ChevronsDownUp,
  ChevronsUpDown,
  Loader2,
  Rows3,
  Shapes,
  Store,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  TRANSACTION_TABLE_ROW_GRID,
  type TransactionRowData,
  type TransactionTableUserCategory,
} from "@/components/transaction-table-cells";
import { TransactionTableRow } from "@/components/transaction-table-row";
import { BulkActionBar } from "@/components/transactions/bulk-action-bar";
import { TransactionGroupHeader } from "@/components/transactions/transaction-group-header";
import { dispatchTransactionsChanged } from "@/lib/notify-transactions-changed";
import { transactionMatchesMerchantKey, transactionMerchantKey } from "@/lib/transaction-merchant-key";
import { formatNetAmount, netOutflow } from "@/lib/analytics/net-amount";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useCategoryPalette } from "@/lib/user-categories-store";
import { hasOpenEscapeLayer, useEscapeLayer } from "@/lib/use-escape-layer";
import {
  amountScaleFor,
  buildGroups,
  rangeBetween,
  type GroupMode,
  type TxnGroup,
} from "@/lib/transactions/grouping";

/** Same key as the main transactions page, so a popup opens in the grouping last used. */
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

type SortCol = "posted_date" | "base_amount";

export type CategoryTransaction = TransactionRowData;

export type UserCategory = TransactionTableUserCategory;

export function CategoryTransactionsTable({
  title,
  subtitle,
  rows,
  amountSum,
  loading,
  userCategories,
  allLabels,
  onRowsChange,
  emptyMessage = "No transactions found for this category.",
  fillHeight = false,
}: {
  title: string;
  subtitle: string;
  rows: CategoryTransaction[];
  /** Server ABS sum for the open filter (matches chart bar). Falls back to row sum. */
  amountSum?: number | null;
  loading: boolean;
  userCategories: UserCategory[];
  allLabels: string[];
  onRowsChange: Dispatch<SetStateAction<CategoryTransaction[]>>;
  emptyMessage?: string;
  fillHeight?: boolean;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: SortCol; dir: "asc" | "desc" }>({
    key: "posted_date",
    dir: "desc",
  });
  const [groupMode, setGroupMode] = useState<GroupMode>("day");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [collapseAll, setCollapseAll] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastRowIdRef = useRef<string | null>(null);
  const lastSelectedRef = useRef<string | null>(null);
  const selectedIdsRef = useRef(selectedIds);
  const visibleIdsRef = useRef<string[]>([]);
  const deleteOpenRef = useRef(false);
  selectedIdsRef.current = selectedIds;
  deleteOpenRef.current = deleteOpen;
  const palette = useCategoryPalette();

  const normalizedCategories = useMemo<TransactionTableUserCategory[]>(
    () =>
      userCategories.map((cat) => ({
        id: cat.id,
        name: cat.name,
        color: cat.color ?? null,
        subcategories: cat.subcategories ?? [],
      })),
    [userCategories],
  );

  const flatCategories = useMemo(
    () =>
      normalizedCategories.flatMap((cat) => [
        { id: cat.id, name: cat.name, parentName: null as string | null },
        ...cat.subcategories.map((sub) => ({ id: sub.id, name: sub.name, parentName: cat.name })),
      ]),
    [normalizedCategories],
  );

  const orderedRows = useMemo(() => {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    const dateOf = (txn: CategoryTransaction) => new Date(txn.postedDate).getTime() || 0;
    const byDate = (a: CategoryTransaction, b: CategoryTransaction) => {
      const diff = dateOf(a) - dateOf(b);
      const signed = sort.dir === "asc" ? diff : -diff;
      return signed || collator.compare(a.id, b.id);
    };
    const nameOf = (txn: CategoryTransaction) => (txn.merchantName ?? "").trim() || txn.rawDescription.trim();
    return [...rows].sort((a, b) => {
      if (groupMode === "category") {
        const cat = collator.compare(a.categoryName ?? "", b.categoryName ?? "");
        if (cat) return cat;
        const sub = collator.compare(a.subcategoryName ?? "", b.subcategoryName ?? "");
        if (sub) return sub;
        return byDate(a, b);
      }
      if (groupMode === "merchant") {
        const name = collator.compare(nameOf(a), nameOf(b));
        if (name) return name;
        return byDate(a, b);
      }
      if (groupMode === "none" && sort.key === "base_amount") {
        const diff = Math.abs(Number.parseFloat(a.baseAmount) || 0) - Math.abs(Number.parseFloat(b.baseAmount) || 0);
        const signed = sort.dir === "asc" ? diff : -diff;
        return signed || collator.compare(a.id, b.id);
      }
      return byDate(a, b);
    });
  }, [groupMode, rows, sort]);

  const groups = useMemo(() => buildGroups(orderedRows, groupMode), [orderedRows, groupMode]);

  const amountSumLabel = useMemo(() => {
    const sum =
      amountSum != null && Number.isFinite(amountSum)
        ? amountSum
        : netOutflow(rows.map((txn) => Number.parseFloat(txn.baseAmount) || 0));
    return formatNetAmount(sum);
  }, [amountSum, rows]);

  /** The size bar under each amount is relative to the largest typical row, not one outlier. */
  const amountScale = useMemo(() => amountScaleFor(rows), [rows]);
  const currency = rows[0]?.baseCurrency || "USD";
  const spendTotal = useMemo(() => groups.reduce((sum, group) => sum + group.out, 0), [groups]);

  const isCollapsed = useCallback(
    (key: string) => collapseAll !== collapsed.has(key),
    [collapseAll, collapsed],
  );

  const visibleIds = useMemo(
    () => groups.flatMap((group) => (isCollapsed(group.key) ? [] : group.rows.map((row) => row.id))),
    [groups, isCollapsed],
  );
  visibleIdsRef.current = visibleIds;
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const saved = window.localStorage.getItem(GROUP_MODE_KEY);
        if (isGroupMode(saved) && saved !== "day") setGroupMode(saved);
      } catch {
        /* storage can be unavailable */
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const ids = new Set(rows.map((row) => row.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (ids.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [rows]);

  const changeGroupMode = useCallback((mode: GroupMode) => {
    setGroupMode(mode);
    setCollapsed(new Set());
    setCollapseAll(false);
    try {
      window.localStorage.setItem(GROUP_MODE_KEY, mode);
    } catch {
      /* storage can be unavailable */
    }
    if (mode === "day" || mode === "month") {
      setSort((current) => (current.key === "posted_date" ? current : { key: "posted_date", dir: "desc" }));
    }
  }, []);

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleSort = useCallback(
    (col: SortCol) => {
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
      setSort((current) => ({
        key: col,
        dir: current.key === col && current.dir === "desc" ? "asc" : "desc",
      }));
    },
    [groupMode],
  );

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

  const selectedNet = useMemo(() => {
    if (selectedIds.size === 0) return 0;
    let sum = 0;
    for (const row of rows) {
      if (selectedIds.has(row.id)) sum += Number.parseFloat(row.baseAmount) || 0;
    }
    return sum;
  }, [rows, selectedIds]);

  const patchTransaction = useCallback(
    async (
      txn: CategoryTransaction,
      body: Record<string, unknown>,
      applyLocal: (row: CategoryTransaction) => CategoryTransaction,
    ) => {
      const before = rows;
      onRowsChange((current) => current.map((row) => (row.id === txn.id ? applyLocal(row) : row)));
      try {
        const res = await fetch("/api/transactions", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transactionId: txn.id, ...body }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Update failed");

        const merchantKey = transactionMerchantKey(txn.merchantName, txn.rawDescription);
        const updateMerchantRows =
          merchantKey &&
          ((body.warningFlag !== undefined && typeof json.bulkWarningCount === "number" && json.bulkWarningCount > 1) ||
            (body.applyToAllMerchants === true && typeof json.bulkMerchantCount === "number" && json.bulkMerchantCount > 1) ||
            (body.labelApplyScope === "merchant" && typeof json.bulkLabelCount === "number" && json.bulkLabelCount > 1) ||
            (body.categoryApplyScope === "merchant" && typeof json.bulkCategoryCount === "number" && json.bulkCategoryCount > 1));
        if (updateMerchantRows) {
          onRowsChange((current) =>
            current.map((row) =>
              transactionMatchesMerchantKey(row.merchantName, row.rawDescription, merchantKey) ? applyLocal(row) : row,
            ),
          );
        }
        if (
          body.categoryApplyScope === "label" &&
          typeof body.categoryLabel === "string" &&
          typeof json.bulkCategoryCount === "number" &&
          json.bulkCategoryCount > 1
        ) {
          const key = body.categoryLabel.trim();
          onRowsChange((current) =>
            current.map((row) => (row.label?.trim() === key ? applyLocal(row) : row)),
          );
        }
        dispatchTransactionsChanged(body.warningFlag !== undefined ? { quietWarnings: true } : undefined);
      } catch (err) {
        onRowsChange(before);
        window.alert(err instanceof Error ? err.message : "Update failed");
      }
    },
    [onRowsChange, rows],
  );

  const saveMerchantName = useCallback(
    async (id: string, newName: string | null, applyAll: boolean, oldName: string | null) => {
      if (!newName) return;
      const txn = rows.find((r) => r.id === id);
      if (!txn) return;
      await patchTransaction(
        txn,
        {
          merchantName: newName,
          applyToAllMerchants: applyAll,
          oldMerchantName: oldName,
        },
        (row) => ({ ...row, merchantName: newName }),
      );
    },
    [patchTransaction, rows],
  );

  const saveTransactionLabel = useCallback(
    (id: string, label: string | null, scope: "this" | "merchant", mName: string | null) => {
      if (scope === "merchant" && mName) {
        onRowsChange((prev) =>
          prev.map((t) =>
            transactionMatchesMerchantKey(t.merchantName, t.rawDescription, mName) ? { ...t, label } : t,
          ),
        );
      } else {
        onRowsChange((prev) => prev.map((t) => (t.id === id ? { ...t, label } : t)));
      }
    },
    [onRowsChange],
  );

  const saveTransactionNote = useCallback(
    (id: string, note: string | null, scope: "this" | "merchant", mName: string | null) => {
      if (scope === "merchant" && mName) {
        onRowsChange((prev) =>
          prev.map((t) =>
            transactionMatchesMerchantKey(t.merchantName, t.rawDescription, mName) ? { ...t, note } : t,
          ),
        );
      } else {
        onRowsChange((prev) => prev.map((t) => (t.id === id ? { ...t, note } : t)));
      }
    },
    [onRowsChange],
  );

  const saveCategory = useCallback(
    (
      txnId: string,
      categoryId: number,
      scope: "this" | "merchant" | "label",
      merchantName: string | null,
      label: string | null,
      resolvedCategoryName: string | null,
      resolvedSubcategoryName: string | null,
    ) => {
      const txn = rows.find((r) => r.id === txnId);
      if (!txn) return;
      const picked = flatCategories.find((cat) => cat.id === categoryId);
      if (!picked) return;
      const patch = {
        categoryId,
        categoryName: resolvedCategoryName ?? picked.parentName ?? picked.name,
        subcategoryName: resolvedSubcategoryName ?? (picked.parentName ? picked.name : null),
      };
      void patchTransaction(
        txn,
        {
          categoryId,
          categoryApplyScope: scope,
          categoryMerchantName: scope === "merchant" && merchantName ? merchantName : undefined,
          categoryLabel: scope === "label" ? label : undefined,
        },
        (row) => {
          if (scope === "merchant" && merchantName && transactionMatchesMerchantKey(row.merchantName, row.rawDescription, merchantName)) {
            return { ...row, ...patch };
          }
          if (scope === "label" && label && row.label?.trim() === label.trim()) {
            return { ...row, ...patch };
          }
          if (row.id === txnId) return { ...row, ...patch };
          return row;
        },
      );
    },
    [flatCategories, patchTransaction, rows],
  );

  const toggleWarningFlag = useCallback(
    async (txn: CategoryTransaction) => {
      const nextWarningFlag = !txn.warningFlag;
      await patchTransaction(txn, { warningFlag: nextWarningFlag }, (row) => ({
        ...row,
        warningFlag: nextWarningFlag,
      }));
    },
    [patchTransaction],
  );

  const confirmDelete = useCallback(async () => {
    const ids = Array.from(selectedIdsRef.current);
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const beforeRows = rows;
    setDeleteBusy(true);
    setDeleteError(null);
    onRowsChange((current) => current.filter((row) => !idSet.has(row.id)));
    setSelectedIds(new Set());
    try {
      const res = await fetch("/api/transactions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionIds: ids }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Delete failed");
      setDeleteOpen(false);
      dispatchTransactionsChanged();
    } catch (err) {
      onRowsChange(beforeRows);
      setSelectedIds(new Set(ids));
      setDeleteError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setDeleteBusy(false);
    }
  }, [onRowsChange, rows]);

  const bulkCategorize = useCallback(
    async (categoryId: number, categoryName: string, subcategoryName: string | null) => {
      const ids = Array.from(selectedIdsRef.current);
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const before = rows;
      onRowsChange((current) =>
        current.map((row) => (idSet.has(row.id) ? { ...row, categoryId, categoryName, subcategoryName } : row)),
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
      } catch (err) {
        onRowsChange(before);
        setSelectedIds(new Set(ids));
        window.alert(err instanceof Error ? err.message : "Update failed");
      }
    },
    [onRowsChange, rows],
  );

  useEscapeLayer(deleteOpen, () => {
    if (!deleteBusy) {
      setDeleteOpen(false);
      setDeleteError(null);
    }
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || hasOpenEscapeLayer() || deleteOpenRef.current) return;
      const root = scrollRef.current;
      if (!root) return;
      const inDialog = Boolean(root.closest('[role="dialog"]'));
      const active = document.activeElement;
      const focusInside = active instanceof Node && root.contains(active);
      if (!inDialog && !focusInside) return;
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
      if (e.key === "Escape") {
        if (selectedIdsRef.current.size > 0) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedIds(new Set());
        }
        return;
      }
      const rowEls = Array.from(root.querySelectorAll<HTMLElement>("[data-txn-row]"));
      if (rowEls.length === 0) return;
      const focused = active instanceof HTMLElement ? active.closest<HTMLElement>("[data-txn-row]") : null;
      const current = focused ?? rowEls.find((row) => row.dataset.txnId === lastRowIdRef.current) ?? null;
      const down = e.key === "ArrowDown" || e.key === "j";
      const up = e.key === "ArrowUp" || e.key === "k";
      if (down || up) {
        e.preventDefault();
        const i = current ? rowEls.indexOf(current) : -1;
        const next = rowEls[down ? Math.min(rowEls.length - 1, i + 1) : Math.max(0, i - 1)];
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
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [handleSelect]);

  const selectionOf = (groupRows: CategoryTransaction[]): "none" | "some" | "all" => {
    const n = groupRows.reduce((sum, row) => sum + (selectedIds.has(row.id) ? 1 : 0), 0);
    return n === 0 ? "none" : n === groupRows.length ? "all" : "some";
  };

  const rowsOf = (groupRows: CategoryTransaction[], startIndex: number) => (
    <div className="min-w-0 divide-y divide-chart-border/60">
      {groupRows.map((txn, i) => (
        <TransactionTableRow
          key={txn.id}
          txn={txn}
          rowIndex={startIndex + i}
          userCategories={normalizedCategories}
          allLabels={allLabels}
          selected={selectedIds.has(txn.id)}
          onToggleSelect={(shiftKey) => handleSelect(txn.id, shiftKey)}
          onSavedMerchantName={saveMerchantName}
          onSavedLabel={saveTransactionLabel}
          onSavedCategory={saveCategory}
          onSavedNote={saveTransactionNote}
          onToggleWarning={() => void toggleWarningFlag(txn)}
          onIgnored={(info) =>
            onRowsChange((current) =>
              current.filter((row) =>
                info.scope === "item"
                  ? row.id !== info.transactionId
                  : (row.merchantName ?? row.rawDescription ?? "").trim().toLowerCase() !== info.nameKey,
              ),
            )
          }
          animate={false}
          amountScale={amountScale}
        />
      ))}
    </div>
  );

  const renderGroup = (group: TxnGroup<CategoryTransaction>, startIndex: number) => {
    const closed = isCollapsed(group.key);
    const subs = groupMode === "category" ? buildGroups(group.rows, "subcategory") : [];
    const showSubs = subs.length > 1 || (subs.length === 1 && subs[0].title !== group.title);
    const share =
      groupMode === "category" && spendTotal > 0 && group.out > 0
        ? `${((group.out / spendTotal) * 100).toFixed(group.out / spendTotal < 0.1 ? 1 : 0)}% of this view`
        : null;
    return (
      <section key={group.key} className="min-w-0" aria-label={group.title}>
        {groupMode !== "none" ? (
          <TransactionGroupHeader
            title={group.title}
            hint={group.hint}
            countLabel={`${group.rows.length.toLocaleString()} ${group.rows.length === 1 ? "transaction" : "transactions"}`}
            meta={share}
            out={group.out}
            income={group.in}
            currency={currency}
            parts={group.parts.map((part) => ({
              label: (groupMode === "category" ? part.subcategory : part.category) ?? "Uncategorized",
              color:
                groupMode === "category"
                  ? palette.sub(part.category, part.subcategory)
                  : palette.category(part.category),
              value: part.value,
            }))}
            accent={groupMode === "category" ? palette.category(group.categoryName) : undefined}
            categoryName={groupMode === "category" ? group.categoryName : undefined}
            collapsed={closed}
            onToggle={() => toggleCollapsed(group.key)}
            selection={selectionOf(group.rows)}
            onSelectAll={group.rows.length > 0 ? (select) => selectMany(group.rows.map((row) => row.id), select) : undefined}
          />
        ) : null}
        {closed ? null : showSubs ? (
          <div className="tx-group-body">
          {(() => {
            let cursor = startIndex;
            return subs.map((sub) => {
              const at = cursor;
              cursor += sub.rows.length;
              const subName = sub.rows[0]?.subcategoryName?.trim() || null;
              return (
                <div key={sub.key} className="min-w-0" style={{ "--cc": palette.sub(group.categoryName, subName) } as CSSProperties}>
                  <div className="tx-subgroup-head sticky top-8 z-[8] flex h-7 items-center gap-2 border-b border-chart-border/60 pl-2 pr-2.5 sm:top-[58px] sm:pl-3 sm:pr-4">
                    <span className="cat-swatch h-2 w-2 shrink-0 rounded-full" aria-hidden />
                    <span className="cat-ink truncate text-[11.5px] font-semibold">{sub.title}</span>
                    <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                      {sub.rows.length.toLocaleString()}
                    </span>
                    <span className="ml-auto flex shrink-0 items-center gap-3 pr-[26px] text-[11px] font-semibold tabular-nums">
                      {sub.in > 0 ? (
                        <span className="text-[#0E9F6E] dark:text-[#6EE7B7]">+{formatCurrency(sub.in, currency)}</span>
                      ) : null}
                      {sub.out > 0 ? (
                        <span className="text-muted-foreground">−{formatCurrency(sub.out, currency)}</span>
                      ) : null}
                    </span>
                  </div>
                  <div className="tx-nested-rows">{rowsOf(sub.rows, at)}</div>
                </div>
              );
            });
          })()}
          </div>
        ) : groupMode !== "none" ? (
          <div className="tx-group-body">{rowsOf(group.rows, startIndex)}</div>
        ) : (
          rowsOf(group.rows, startIndex)
        )}
      </section>
    );
  };

  const everyGroupClosed = groups.length > 0 && groups.every((group) => isCollapsed(group.key));
  let rowCursor = 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(
        "overflow-hidden rounded-2xl border border-chart-border bg-chart-surface text-card-foreground shadow-chart shadow-[0_30px_80px_-20px_rgba(0,0,0,0.55)]",
        fillHeight && "flex min-h-0 flex-1 flex-col",
      )}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-chart-border bg-chart-surface/95 px-4 py-3 pr-12 backdrop-blur-md">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">{title}</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{subtitle}</p>
        </div>
        <span className="rounded-full border border-chart-border bg-chart-muted px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
          {loading ? "Loading" : `${rows.length.toLocaleString()} shown · ${amountSumLabel}`}
        </span>
      </div>

      {rows.length > 0 && !loading ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-chart-border px-2.5 py-1.5 sm:px-4">
          <span className="text-[9.5px] font-semibold uppercase tracking-[0.13em] text-muted-foreground">Group</span>
          <div className="inline-flex rounded-lg border border-chart-border bg-chart-muted p-0.5" role="radiogroup" aria-label="Group transactions by">
            {GROUP_OPTIONS.map(({ id, label, Icon, title: tip }) => {
              const active = groupMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  title={tip}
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
          {groupMode !== "none" ? (
            <button
              type="button"
              onClick={() => {
                setCollapseAll(!everyGroupClosed);
                setCollapsed(new Set());
              }}
              className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
            >
              {everyGroupClosed ? (
                <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden />
              ) : (
                <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden />
              )}
              {everyGroupClosed ? "Expand all" : "Collapse all"}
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
          </span>
        </div>
      ) : null}

      {loading ? (
        <div
          className={cn(
            "flex items-center justify-center gap-3 px-4 py-10",
            fillHeight ? "min-h-0 flex-1" : "min-h-40",
          )}
        >
          <Loader2 className="h-6 w-6 animate-spin text-[#0BC18D]" />
          <span className="text-xs text-muted-foreground">Loading transactions…</span>
        </div>
      ) : rows.length === 0 ? (
        <div
          className={cn(
            "flex items-center justify-center px-4 py-10 text-center text-sm text-muted-foreground",
            fillHeight ? "min-h-0 flex-1" : "min-h-40",
          )}
        >
          {emptyMessage}
        </div>
      ) : (
        <div
          ref={scrollRef}
          onFocusCapture={(e) => {
            const row = (e.target as HTMLElement).closest<HTMLElement>("[data-txn-row]");
            if (row?.dataset.txnId) lastRowIdRef.current = row.dataset.txnId;
          }}
          className={cn(
            "scrollbar-slim-dark flex min-h-0 flex-col overflow-y-auto overflow-x-auto overscroll-y-contain [scrollbar-gutter:stable]",
            fillHeight ? "flex-1" : "max-h-[520px]",
          )}
        >
          <div
            data-column-head
            className={cn(
              "sticky top-0 z-10 hidden h-[26px] shrink-0 bg-popover sm:grid sm:items-center sm:justify-items-stretch sm:gap-1 sm:border-b sm:border-chart-border sm:px-4",
              TRANSACTION_TABLE_ROW_GRID,
            )}
          >
            <div className="flex min-w-0 items-center justify-center gap-1">
              <span className="inline-flex w-7 shrink-0" aria-hidden />
              <ColumnSort label="Date" active={sort.key === "posted_date"} dir={sort.dir} onSort={() => toggleSort("posted_date")} />
            </div>
            <span className="block w-full min-w-0 text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Description</span>
            <span className="block w-full min-w-0 truncate text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Label</span>
            <div className="flex min-w-0 w-full justify-center px-0.5 text-center">
              <span className="max-w-full truncate text-[10px] font-medium leading-none tracking-wide text-muted-foreground">
                Category / Subcategory
              </span>
            </div>
            <ColumnSort label="Amount" active={sort.key === "base_amount"} dir={sort.dir} onSort={() => toggleSort("base_amount")} />
            <span className="block w-full text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Flags</span>
            <span className="block w-full min-w-0 text-center text-[10px] font-medium leading-none tracking-wide text-muted-foreground">Note</span>
            <div className="flex items-center justify-start pl-[3px]">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={(e) => selectMany(visibleIds, e.target.checked)}
                aria-label="Select every transaction in view"
                title="Select every transaction in view"
                className="tx-check h-3.5 w-3.5 cursor-pointer"
              />
            </div>
          </div>
          {groups.map((group) => {
            const start = rowCursor;
            rowCursor += group.rows.length;
            return renderGroup(group, start);
          })}
          <div className="h-16 shrink-0" aria-hidden />
        </div>
      )}
      {typeof document !== "undefined"
        ? createPortal(
            <>
              <BulkActionBar
                count={selectedIds.size}
                net={selectedNet}
                currency={currency}
                zClass="z-[230]"
                onCategorize={(id, categoryName, subcategoryName) => void bulkCategorize(id, categoryName, subcategoryName)}
                onDelete={() => {
                  setDeleteError(null);
                  setDeleteOpen(true);
                }}
                onClear={() => setSelectedIds(new Set())}
              />
              {deleteOpen ? (
        <div
          className="fixed inset-0 z-[240] flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="popup-txn-delete-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !deleteBusy) {
              setDeleteOpen(false);
              setDeleteError(null);
            }
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-chart-border bg-popover p-6 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <h2 id="popup-txn-delete-title" className="text-lg font-semibold text-foreground">
              Delete {selectedIds.size} transaction{selectedIds.size === 1 ? "" : "s"}?
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              This will permanently remove the selected transaction{selectedIds.size === 1 ? "" : "s"} from your
              database. This action cannot be undone.
            </p>
            {deleteError ? (
              <p className="mt-3 text-sm text-red-400" role="alert">
                {deleteError}
              </p>
            ) : null}
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={deleteBusy}
                onClick={() => {
                  setDeleteOpen(false);
                  setDeleteError(null);
                }}
                className="text-foreground"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={deleteBusy}
                className="bg-red-600 text-white hover:bg-red-600/90"
                onClick={() => void confirmDelete()}
              >
                {deleteBusy ? "Deleting…" : "Delete permanently"}
              </Button>
            </div>
          </div>
        </div>
              ) : null}
            </>,
            document.body,
          )
        : null}
    </motion.div>
  );
}

function ColumnSort({
  label,
  active,
  dir,
  onSort,
}: {
  label: string;
  active: boolean;
  dir: "asc" | "desc";
  onSort: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSort}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-center justify-center gap-1 text-center text-[10px] font-medium leading-none tracking-wide hover:text-foreground",
        active ? "text-foreground" : "text-muted-foreground",
      )}
      title={`Sort by ${label}`}
    >
      {label}
      <ArrowUpDown className={cn("h-3 w-3 shrink-0 opacity-70", active && dir === "asc" && "rotate-180")} aria-hidden />
    </button>
  );
}


