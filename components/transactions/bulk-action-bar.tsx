"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Shapes, Trash2, X } from "lucide-react";
import { CategoryManagerDialog, CategoryPicker } from "@/components/category-picker";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Floating actions for the selected transactions: recategorize them all at
 * once, delete them, or clear the selection.
 */
export function BulkActionBar({
  count,
  net,
  currency,
  onCategorize,
  onDelete,
  onClear,
  zClass = "z-[150]",
}: {
  count: number;
  /** Signed sum of the selected rows. */
  net: number;
  currency: string;
  onCategorize: (categoryId: number, categoryName: string, subcategoryName: string | null) => void;
  onDelete: () => void;
  onClear: () => void;
  /** Above a transaction popup, which sits higher than the page. */
  zClass?: string;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);

  return (
    <>
      {managing ? <CategoryManagerDialog onClose={() => setManaging(false)} /> : null}
      <AnimatePresence>
        {count > 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className={cn("pointer-events-none fixed inset-x-0 bottom-5 flex justify-center px-3", zClass)}
          >
            <div
              role="toolbar"
              aria-label="Actions for selected transactions"
              className="tx-popover pointer-events-auto flex max-w-full items-center gap-1 !rounded-2xl p-1.5 pl-3"
              style={{ animation: "none" }}
            >
              <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[#0BC18D] px-1.5 text-[11px] font-bold tabular-nums text-[#04281c]">
                {count.toLocaleString()}
              </span>
              <span className="mr-1 whitespace-nowrap text-[12px] text-foreground">
                selected
                <span className="ml-2 font-semibold tabular-nums text-muted-foreground">
                  {net > 0 ? "+" : net < 0 ? "−" : ""}
                  {formatCurrency(Math.abs(net), currency)}
                </span>
              </span>
              <span className="mx-1 h-5 w-px bg-chart-border" aria-hidden />
              <button
                ref={setAnchor}
                type="button"
                onClick={() => setPickerOpen((v) => !v)}
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[#0BC18D] px-3 text-[12px] font-semibold text-[#04281c] transition-colors hover:bg-[#14d9a0]"
              >
                <Shapes className="h-3.5 w-3.5" aria-hidden />
                Set category
              </button>
              <button
                type="button"
                onClick={onDelete}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[12px] font-medium text-red-500 transition-colors hover:bg-red-500/12 dark:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                Delete
              </button>
              <button
                type="button"
                onClick={onClear}
                title="Clear selection (Esc)"
                aria-label="Clear selection"
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {pickerOpen && count > 0 ? (
        <CategoryPicker
          anchor={anchor}
          currentCategoryId={null}
          onPick={(id, categoryName, subcategoryName) => {
            setPickerOpen(false);
            onCategorize(id, categoryName, subcategoryName);
          }}
          onClose={() => setPickerOpen(false)}
          onManage={() => {
            setPickerOpen(false);
            setManaging(true);
          }}
          header={
            <p className="text-[10.5px] text-muted-foreground">
              Applies to the <span className="font-semibold text-foreground">{count.toLocaleString()}</span> selected{" "}
              {count === 1 ? "transaction" : "transactions"}.
            </p>
          }
        />
      ) : null}
    </>
  );
}
