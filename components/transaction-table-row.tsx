"use client";

import type { CSSProperties, MouseEvent } from "react";
import { motion } from "framer-motion";
import { AlertTriangle } from "lucide-react";
import { useCategoryPalette } from "@/lib/user-categories-store";
import { IgnoreTransactionButton } from "@/components/ignore-transaction-button";
import { TransactionGeminiHintButton } from "@/components/transaction-gemini-hint";
import { TransactionInsightHover } from "@/components/transaction-insight-hover";
import { TransactionCategoryIcon } from "@/components/transaction-category-icon";
import {
  CategoryCellEditor,
  FlagsCell,
  MerchantNameEditor,
  TRANSACTION_TABLE_ROW_GRID,
  TransactionLabelCell,
  TransactionNoteCell,
  type TransactionRowData,
  type TransactionTableUserCategory,
} from "@/components/transaction-table-cells";
import { formatCurrency, formatDate, formatForeignCharge } from "@/lib/format";
import { cn } from "@/lib/utils";

const AMOUNT_GRAY = "#9AA1AB";
const AMOUNT_GREEN_LIGHT = [183, 247, 212] as const;
const AMOUNT_GREEN_DARK = [4, 120, 87] as const;

/** Under 10 is gray. 10 to 150 eases from light green to dark green. 150 and up stays dark green. */
function positiveAmountColor(amount: number): string {
  if (amount < 10) return AMOUNT_GRAY;
  const t = Math.min(1, (amount - 10) / 140);
  const [r, g, b] = AMOUNT_GREEN_LIGHT.map((channel, i) =>
    Math.round(channel + (AMOUNT_GREEN_DARK[i] - channel) * t),
  );
  return `rgb(${r} ${g} ${b})`;
}

export function TransactionTableRow({
  txn,
  rowIndex = 0,
  userCategories,
  allLabels,
  selected,
  onToggleSelect,
  onSavedMerchantName,
  onSavedLabel,
  onSavedCategory,
  onSavedNote,
  onToggleWarning,
  onIgnored,
  onContextMenu,
  animate = true,
  amountScale,
}: {
  txn: TransactionRowData;
  rowIndex?: number;
  userCategories: TransactionTableUserCategory[];
  allLabels: string[];
  selected: boolean;
  /** `shiftKey` is true when the user shift-clicked to select a range. */
  onToggleSelect: (shiftKey: boolean) => void;
  onSavedMerchantName: (
    id: string,
    newName: string | null,
    applyAll: boolean,
    oldName: string | null,
  ) => void;
  onSavedLabel: (
    id: string,
    label: string | null,
    scope: "this" | "merchant",
    merchantName: string | null,
  ) => void;
  onSavedCategory: (
    txnId: string,
    categoryId: number,
    scope: "this" | "merchant" | "label",
    merchantName: string | null,
    label: string | null,
    resolvedCategoryName: string | null,
    resolvedSubcategoryName: string | null,
  ) => void;
  onSavedNote: (
    id: string,
    note: string | null,
    scope: "this" | "merchant",
    merchantName: string | null,
  ) => void;
  onToggleWarning: () => void;
  onIgnored: (info: {
    scope: "item" | "name";
    transactionId: string;
    nameKey: string;
  }) => void;
  /** Right-click opens the same-merchant / label / category filter menu. */
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  animate?: boolean;
  /** Amount that fills the size bar under the amount. Omit to hide the bar. */
  amountScale?: number;
}) {
  const palette = useCategoryPalette();
  const accent = palette.sub(txn.categoryName, txn.subcategoryName);
  const amt = parseFloat(txn.baseAmount);
  const isPositive = amt > 0;
  const isNegative = amt < 0;
  const foreignCode = txn.foreignCurrency?.trim().toUpperCase() ?? "";
  const foreignValue = txn.foreignAmount ? parseFloat(txn.foreignAmount) : NaN;
  const hasFx =
    foreignCode.length === 3 &&
    foreignCode !== txn.baseCurrency.toUpperCase() &&
    Number.isFinite(foreignValue) &&
    foreignValue !== 0;
  const foreignLabel = hasFx ? formatForeignCharge(foreignValue, foreignCode) : null;
  const rate = txn.implicitFxRate ? parseFloat(txn.implicitFxRate) : NaN;
  const amountTitle = foreignLabel
    ? `Charged ${foreignLabel}. Settled ${formatCurrency(Math.abs(amt), txn.baseCurrency)}.${
        Number.isFinite(rate) ? ` Rate ${rate.toFixed(4)} ${txn.baseCurrency} per ${foreignCode}.` : ""
      }`
    : undefined;

  const sizeShare =
    amountScale && amountScale > 0 && amt !== 0
      ? Math.max(0.04, Math.sqrt(Math.min(1, Math.abs(amt) / amountScale)))
      : 0;

  const rowProps = {
    "data-txn-row": true,
    "data-txn-id": txn.id,
    "data-selected": selected,
    tabIndex: -1,
    style: { "--cc": accent } as CSSProperties,
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (!onContextMenu) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, button, a, [contenteditable='true']")) return;
      event.preventDefault();
      onContextMenu(event);
    },
  };

  const rowClassName = cn(
    "tx-row grid grid-cols-[auto_1fr] gap-1.5 border border-transparent px-2.5 py-1 pr-16 transition-colors sm:justify-items-stretch sm:gap-2 sm:px-4 sm:py-1 sm:pr-4",
    TRANSACTION_TABLE_ROW_GRID,
    txn.warningFlag &&
      "border-dotted border-[#ECAA0B]/80 bg-[#ECAA0B]/[0.035] shadow-[inset_0_0_0_1px_rgba(236,170,11,0.12)]",
  );

  const content = (
    <>
      <TransactionInsightHover txn={txn}>
        <div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
          <TransactionGeminiHintButton txn={txn} />
          <div className="min-w-0 text-xs text-muted-foreground tabular-nums whitespace-nowrap py-0.5 -my-0.5 rounded-md pr-1 ring-0 group-hover/txninsight:ring-1 group-hover/txninsight:ring-chart-border group-hover/txninsight:bg-chart-muted transition-[box-shadow,background]">
            {formatDate(txn.postedDate, "ddMmmYy")}
          </div>
        </div>
      </TransactionInsightHover>
      <TransactionInsightHover txn={txn}>
        <div className="min-w-0 overflow-hidden">
          <div className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden py-0.5 -my-0.5 pr-1">
            <div className="min-w-0 flex-1">
              <MerchantNameEditor txn={txn} onSaved={onSavedMerchantName} />
            </div>
          </div>
          <div className="mt-0.5 flex items-start gap-2 text-[12px] text-muted-foreground sm:hidden">
            <TransactionCategoryIcon
              categoryName={txn.categoryName}
              subcategoryName={txn.subcategoryName}
              size="sm"
              className="mt-0.5"
            />
            <span className="min-w-0 flex-1 truncate">
              {txn.subcategoryName
                ? `${txn.categoryName ?? "Uncategorized"} · ${txn.subcategoryName}`
                : (txn.categoryName ?? "Uncategorized")}
            </span>
          </div>
        </div>
      </TransactionInsightHover>
      <div className="col-span-2 flex min-h-0 items-center sm:col-span-1 sm:h-full sm:min-w-0">
        <TransactionLabelCell
          transactionId={txn.id}
          merchantName={txn.merchantName}
          rawDescription={txn.rawDescription}
          value={txn.label ?? null}
          onSaved={onSavedLabel}
          allLabels={allLabels}
        />
      </div>
      <div className="hidden min-w-0 sm:flex sm:h-full sm:w-full sm:items-center sm:justify-start">
        <CategoryCellEditor txn={txn} userCategories={userCategories} onSaved={onSavedCategory} />
      </div>
      <div
        className="flex min-h-0 w-full min-w-0 max-w-full flex-col items-start justify-center gap-0.5 text-left sm:h-full"
        title={amountTitle}
      >
        <span
          className={cn(
            "whitespace-nowrap text-xs font-bold tabular-nums",
            isNegative && "text-[#E5484D] dark:text-[#FCA5A5]",
            !isPositive && !isNegative && "text-muted-foreground",
          )}
          style={isPositive ? { color: positiveAmountColor(amt) } : undefined}
        >
          {isPositive ? "+" : isNegative ? "−" : ""}
          {formatCurrency(Math.abs(amt), txn.baseCurrency)}
        </span>
        {foreignLabel && (
          <span className="whitespace-nowrap text-[10px] font-medium leading-none tabular-nums text-[#AD74FF]">
            {foreignLabel}
          </span>
        )}
        {sizeShare > 0 ? (
          <span className="block h-[2px] w-full max-w-[7.5rem] overflow-hidden rounded-full bg-foreground/[0.06]" aria-hidden>
            <span
              className="tx-amount-bar block"
              style={{ width: `${(sizeShare * 100).toFixed(1)}%`, "--cc": isPositive ? "#34D399" : accent } as CSSProperties}
            />
          </span>
        ) : null}
      </div>
      <FlagsCell countryIso={txn.countryIso} isRecurring={txn.isRecurring} hasFx={hasFx} />
      <div className="col-span-2 flex min-h-0 items-center sm:col-span-1 sm:h-full">
        <TransactionNoteCell
          transactionId={txn.id}
          merchantName={txn.merchantName}
          rawDescription={txn.rawDescription}
          value={txn.note ?? null}
          onSaved={onSavedNote}
        />
      </div>
      <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center justify-center gap-1.5 sm:static sm:right-auto sm:top-auto sm:flex sm:h-full sm:translate-y-0 sm:items-center sm:justify-center sm:pr-0">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => undefined}
          onClick={(e) => onToggleSelect(e.shiftKey)}
          aria-label={`Select transaction ${txn.merchantName ?? txn.rawDescription}`}
          className="tx-check h-3.5 w-3.5 cursor-pointer"
        />
        <button
          type="button"
          onClick={onToggleWarning}
          aria-pressed={txn.warningFlag}
          aria-label={`${txn.warningFlag ? "Remove warning from" : "Mark warning on"} transaction ${txn.merchantName ?? txn.rawDescription}`}
          className={cn(
            "inline-flex h-6 w-6 items-center justify-center rounded-md transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#ECAA0B]/70",
            txn.warningFlag
              ? "bg-[#ECAA0B]/15 text-[#ECAA0B] shadow-[0_0_14px_rgba(236,170,11,0.45)]"
              : "text-muted-foreground/50 hover:bg-[#ECAA0B]/10 hover:text-[#ECAA0B]/75",
          )}
          title={txn.warningFlag ? "Warning on. Click to turn it off." : "Warning off. Click to turn it on."}
        >
          <AlertTriangle
            className={cn(
              "h-3.5 w-3.5",
              txn.warningFlag && "drop-shadow-[0_0_6px_rgba(236,170,11,0.95)]",
            )}
            fill={txn.warningFlag ? "currentColor" : "none"}
            fillOpacity={txn.warningFlag ? 0.22 : undefined}
            strokeWidth={2.4}
          />
        </button>
        <IgnoreTransactionButton
          transactionId={txn.id}
          merchantName={txn.merchantName}
          rawDescription={txn.rawDescription}
          onIgnored={onIgnored}
        />
      </div>
    </>
  );

  if (!animate) {
    return (
      <div className={rowClassName} {...rowProps}>
        {content}
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: Math.min(rowIndex, 24) * 0.015 }}
      className={rowClassName}
      {...rowProps}
    >
      {content}
    </motion.div>
  );
}
