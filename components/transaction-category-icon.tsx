"use client";

import { LayoutGrid } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CSSProperties } from "react";
import { getTransactionCategoryVisual } from "@/lib/transaction-category-visual";
import { useCategoryPalette } from "@/lib/user-categories-store";

type TransactionCategoryIconBase = {
  /** `md` = table cell; `sm` = compact row; `xs` = chip height (~h-6) with time-slicer row. */
  size?: "md" | "sm" | "xs";
  className?: string;
  /** Slate-only shell (e.g. neutral category slicer chips). */
  monochrome?: boolean;
  /** Override the palette color (for example a swatch for a category not saved yet). */
  color?: string;
};

export type TransactionCategoryIconProps =
  | (TransactionCategoryIconBase & {
      preset: "all";
    })
  | (TransactionCategoryIconBase & {
      categoryName: string | null;
      subcategoryName: string | null;
    });

function iconBoxClasses(size: "md" | "sm" | "xs" | undefined) {
  const s = size ?? "md";
  if (s === "xs") {
    return {
      outer: "h-5 w-5 rounded-lg",
      inner: "rounded-[7px]",
      icon: "h-3 w-3",
    };
  }
  if (s === "sm") {
    return {
      outer: "h-7 w-7 min-h-[1.75rem] rounded-xl",
      inner: "rounded-[9px]",
      icon: "h-3.5 w-3.5",
    };
  }
  return {
    outer: "h-[2.65rem] w-[2.65rem] rounded-xl",
    inner: "rounded-[11px]",
    icon: "h-[19px] w-[19px]",
  };
}

const MONO_SHELL =
  "bg-foreground/[0.06] text-muted-foreground shadow-[inset_0_0_0_1px_rgba(128,128,128,0.22)] dark:bg-white/[0.05]";

/**
 * Category icon on a tile tinted with the category's own color. The tint comes
 * from the shared palette, so the tile matches the charts and the row accent.
 */
export function TransactionCategoryIcon(props: TransactionCategoryIconProps) {
  const palette = useCategoryPalette();
  const mono = props.monochrome === true;
  const box = iconBoxClasses(props.size);

  if ("preset" in props && props.preset === "all") {
    return (
      <div
        className={cn("flex shrink-0 items-center justify-center", box.outer, MONO_SHELL, props.className)}
        aria-hidden
      >
        <LayoutGrid className={box.icon} strokeWidth={2} />
      </div>
    );
  }

  const { categoryName, subcategoryName } = props as Extract<
    TransactionCategoryIconProps,
    { categoryName: string | null }
  >;
  const { Icon } = getTransactionCategoryVisual(categoryName, subcategoryName);
  const color = props.color ?? palette.sub(categoryName, subcategoryName);

  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center",
        box.outer,
        mono ? MONO_SHELL : "cat-tile",
        props.className,
      )}
      style={mono ? undefined : ({ "--cc": color } as CSSProperties)}
      aria-hidden
    >
      <Icon className={box.icon} strokeWidth={2} />
    </div>
  );
}
