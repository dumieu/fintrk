"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Layers, Shapes, Store, Tag } from "lucide-react";
import type { TransactionRowData } from "@/components/transaction-table-cells";
import { useEscapeLayer } from "@/lib/use-escape-layer";
import { transactionDisplayName } from "@/lib/transaction-merchant-key";
import type { UserCategory } from "@/lib/user-categories-store";
import { cn } from "@/lib/utils";

export type RowFilterKind = "merchant" | "label" | "category" | "subcategory";
export type RowFilterScope = "month" | "year" | "all";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type MenuRow = {
  kind: RowFilterKind;
  title: string;
  value: string;
};

function monthHint(postedDate: string): string {
  const month = Number(postedDate.slice(5, 7));
  const year = postedDate.slice(0, 4);
  return `${MONTHS[month - 1] ?? ""} ${year}`;
}

function rowsFor(txn: TransactionRowData, categories: UserCategory[]): MenuRow[] {
  const rows: MenuRow[] = [];
  const merchant = transactionDisplayName(txn.merchantName, txn.rawDescription);
  if (merchant) rows.push({ kind: "merchant", title: "Merchant", value: merchant });
  const label = txn.label?.trim();
  if (label) rows.push({ kind: "label", title: "Label", value: label });

  let groupName: string | null = null;
  let leafName: string | null = null;
  if (txn.categoryId != null) {
    for (const category of categories) {
      if (category.id === txn.categoryId) {
        groupName = category.name;
        break;
      }
      const sub = category.subcategories.find((item) => item.id === txn.categoryId);
      if (sub) {
        groupName = category.name;
        leafName = sub.name;
        break;
      }
    }
  }
  if (!groupName && txn.categoryName) groupName = txn.categoryName;
  if (!leafName && txn.subcategoryName) leafName = txn.subcategoryName;
  if (groupName) rows.push({ kind: "category", title: "Category", value: groupName });
  if (leafName) rows.push({ kind: "subcategory", title: "Subcategory", value: leafName });
  return rows;
}

function KindIcon({ kind }: { kind: RowFilterKind }) {
  const className = "h-3.5 w-3.5";
  if (kind === "merchant") return <Store className={className} />;
  if (kind === "label") return <Tag className={className} />;
  if (kind === "category") return <Shapes className={className} />;
  return <Layers className={className} />;
}

export function RowFilterMenu({
  txn,
  x,
  y,
  categories,
  onPick,
  onClose,
}: {
  txn: TransactionRowData;
  x: number;
  y: number;
  categories: UserCategory[];
  onPick: (kind: RowFilterKind, scope: RowFilterScope) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rows = rowsFor(txn, categories);
  const year = txn.postedDate.slice(0, 4);
  const monthLabel = monthHint(txn.postedDate);
  useEscapeLayer(true, onClose);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let left = x;
    let top = y;
    if (left + rect.width > window.innerWidth - pad) left = window.innerWidth - rect.width - pad;
    if (top + rect.height > window.innerHeight - pad) top = window.innerHeight - rect.height - pad;
    el.style.left = `${Math.max(pad, left)}px`;
    el.style.top = `${Math.max(pad, top)}px`;
  }, [x, y, rows.length]);

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [onClose]);

  if (rows.length === 0 || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="Filter to rows like this one"
      className="fixed z-[240] w-[300px] overflow-hidden rounded-2xl border border-chart-border bg-card/95 p-1.5 shadow-[0_18px_50px_rgba(0,0,0,0.35)] backdrop-blur-xl"
      style={{ left: x, top: y }}
    >
      <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        Same as this row
      </p>
      {rows.map((row) => (
        <div key={row.kind} className="rounded-xl px-1.5 py-1.5 hover:bg-foreground/[0.03]">
          <div className="flex min-w-0 items-center gap-2 px-1">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#0BC18D]/12 text-[#0BC18D]">
              <KindIcon kind={row.kind} />
            </span>
            <span className="min-w-0">
              <span className="block text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">{row.title}</span>
              <span className="block truncate text-[12.5px] font-semibold leading-tight text-foreground">{row.value}</span>
            </span>
          </div>
          <div className="mt-1.5 grid grid-cols-3 gap-1">
            {(
              [
                ["month", "This month", monthLabel],
                ["year", "This year", year],
                ["all", "All time", "Every date"],
              ] as const
            ).map(([scope, label, hint]) => (
              <button
                key={scope}
                type="button"
                role="menuitem"
                title={`${row.title}: ${label}, ${hint}`}
                onClick={() => onPick(row.kind, scope)}
                className={cn(
                  "rounded-lg border border-chart-border bg-foreground/[0.03] px-1 py-1 text-center transition-colors",
                  "hover:border-[#0BC18D]/50 hover:bg-[#0BC18D]/10 hover:text-foreground",
                  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0BC18D]/60",
                )}
              >
                <span className="block text-[10.5px] font-semibold leading-tight text-foreground">{label}</span>
                <span className="block truncate text-[9px] leading-tight text-muted-foreground">{hint}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>,
    document.body,
  );
}
