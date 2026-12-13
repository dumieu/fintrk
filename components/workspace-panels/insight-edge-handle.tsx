"use client";

import { useState } from "react";
import { PanelShortcutHint } from "@/components/workspace-panels/shortcuts";
import { cn } from "@/lib/utils";

/** A spark that settles once. The Insights handle. */
function InsightGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        className="ftk-insight-spark"
        d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <g className="ftk-insight-plus">
        <path d="M20 2v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <path d="M22 4h-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </g>
      <circle className="ftk-insight-orb" cx="4" cy="20" r="1.7" fill="currentColor" />
    </svg>
  );
}

function CollapseGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden>
      <path
        d="M14.25 6.2 9.2 12l5.05 5.8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Small glass handle on the left edge. Icon when closed, chevron when open. */
export function InsightEdgeHandle({
  open,
  label,
  title,
  onClick,
}: {
  open: boolean;
  label: string;
  title: string;
  onClick: () => void;
}) {
  const [tip, setTip] = useState(false);

  return (
    <span
      className="ftk-edge-slot"
      onMouseEnter={() => setTip(true)}
      onMouseLeave={() => setTip(false)}
    >
      <button
        type="button"
        className="ftk-edge-tile"
        data-open={open ? "" : undefined}
        aria-expanded={open}
        aria-label={title}
        onClick={onClick}
        onFocus={() => setTip(true)}
        onBlur={() => setTip(false)}
      >
        <span className="ftk-edge-bloom" aria-hidden />
        <span className="ftk-edge-ring" aria-hidden />
        <span className="ftk-edge-well" aria-hidden />
        <span className="ftk-edge-sheen" aria-hidden />
        <span className="ftk-edge-led" aria-hidden />
        <span className="ftk-edge-glyph">
          <span className={cn("ftk-edge-icon", open && "ftk-edge-icon--parked")} aria-hidden={open}>
            <InsightGlyph />
          </span>
          {open ? <CollapseGlyph /> : null}
        </span>
      </button>
      <span className={cn("ftk-edge-tip", tip && "ftk-edge-tip--open")} role="tooltip">
        <span>{label}</span>
        <PanelShortcutHint arrow="left" compact />
      </span>
    </span>
  );
}
