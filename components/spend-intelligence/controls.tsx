"use client";

import { useId, type ReactNode } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

export interface SegmentOption<T extends string> {
  id: T;
  label: ReactNode;
  title?: string;
}

/** Segmented control with a pill that slides between options. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: {
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  const group = useId();
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-px rounded-lg border border-chart-border bg-chart-surface p-[3px]",
        className,
      )}
    >
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={o.title}
            onClick={() => onChange(o.id)}
            className={cn(
              "relative inline-flex h-full items-center gap-1 rounded-[5px] px-2 text-[11px] font-semibold leading-none transition-colors",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0BC18D]/60",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {active ? (
              <motion.span
                layoutId={`seg-${group}`}
                className="absolute inset-0 rounded-[5px] bg-chart-hover shadow-[inset_0_0_0_1px_var(--chart-border)]"
                transition={{ type: "spring", stiffness: 520, damping: 40 }}
              />
            ) : null}
            <span className="relative inline-flex items-center gap-1">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** On/off chip that doubles as the legend entry for a chart overlay. */
export function OverlayToggle({
  on,
  onChange,
  label,
  swatch,
  title,
  disabled = false,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  label: string;
  swatch: ReactNode;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!on)}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-semibold leading-none transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0BC18D]/60",
        disabled
          ? "cursor-default border-transparent text-muted-foreground/40"
          : on
            ? "border-chart-border bg-chart-surface text-foreground"
            : "border-transparent text-muted-foreground hover:bg-chart-surface hover:text-foreground",
      )}
    >
      <span className={cn("inline-flex items-center transition-opacity", on && !disabled ? "opacity-100" : "opacity-40")}>
        {swatch}
      </span>
      {label}
    </button>
  );
}

export function IconButton({
  onClick,
  label,
  children,
  active = false,
  disabled = false,
}: {
  onClick: () => void;
  label: string;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cn(
        "grid h-7 w-7 shrink-0 place-items-center rounded-lg border transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0BC18D]/60",
        disabled
          ? "cursor-default border-transparent text-muted-foreground/35"
          : active
            ? "border-[#0BC18D]/40 bg-[#0BC18D]/10 text-[#0BC18D]"
            : "border-chart-border bg-chart-surface text-muted-foreground hover:bg-chart-hover hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Tiny inline trend line. */
export function Sparkline({
  values,
  width = 64,
  height = 18,
  color = "currentColor",
  fill = false,
  flat = false,
  className,
}: {
  values: readonly number[];
  width?: number;
  height?: number;
  color?: string;
  fill?: boolean;
  /** One horizontal stroke, for a fixed household income. */
  flat?: boolean;
  className?: string;
}) {
  if (flat) {
    const y = (height / 2).toFixed(1);
    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} aria-hidden>
        <path d={`M0 ${y}H${width}`} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" />
      </svg>
    );
  }
  if (values.length < 2) return <svg width={width} height={height} className={className} aria-hidden />;
  const max = Math.max(...values, 1e-9);
  const step = width / (values.length - 1);
  const pts = values.map((v, i) => [i * step, height - 1.5 - (Math.max(0, v) / max) * (height - 3)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  const last = pts[pts.length - 1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} aria-hidden>
      {fill ? <path d={`${line}L${width} ${height}L0 ${height}Z`} fill={color} fillOpacity={0.14} /> : null}
      <path d={line} fill="none" stroke={color} strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r={1.9} fill={color} />
    </svg>
  );
}
