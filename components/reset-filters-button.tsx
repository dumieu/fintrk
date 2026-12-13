"use client";

import { RotateCcw } from "lucide-react";
import { chartControlClass } from "@/lib/chart-ui";
import { cn } from "@/lib/utils";

/** Small reset control. Sits at the left of a filter row. */
export function ResetFiltersButton({
  onClick,
  disabled = false,
  className,
}: {
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label="Reset all filters"
      title="Reset all filters"
      className={cn(
        "pointer-events-auto grid w-7 shrink-0 place-items-center transition-colors",
        chartControlClass,
        disabled
          ? "cursor-default opacity-35"
          : "hover:border-[#0BC18D]/40 hover:bg-chart-hover hover:text-[#0BC18D]",
        className,
      )}
    >
      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}
