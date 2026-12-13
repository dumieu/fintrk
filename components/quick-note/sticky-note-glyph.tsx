"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

/** Folded sticky note. The scratchpad's left-edge handle. */
export function StickyNoteGlyph({ className }: { className?: string }) {
  const uid = useId().replace(/:/g, "");
  const paper = `qn-paper-${uid}`;
  const fold = `qn-fold-${uid}`;

  return (
    <svg viewBox="0 0 64 64" fill="none" className={cn("h-[22px] w-[22px]", className)} aria-hidden>
      <defs>
        <linearGradient id={paper} x1="18%" y1="0%" x2="82%" y2="100%">
          <stop offset="0%" stopColor="#fff8d6" />
          <stop offset="52%" stopColor="#ffe566" />
          <stop offset="100%" stopColor="#e6b000" />
        </linearGradient>
        <linearGradient id={fold} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#fff3b0" />
          <stop offset="100%" stopColor="#d4a017" />
        </linearGradient>
      </defs>
      <rect className="hicon-note-shadow" x="14" y="16" width="38" height="38" rx="3.5" fill="#000" opacity="0.22" />
      <path
        className="hicon-note-paper"
        d="M12 10 H40 L54 24 V50 Q54 54 50 54 H16 Q12 54 12 50 Z"
        fill={`url(#${paper})`}
      />
      <g className="hicon-note-fold">
        <path d="M40 10 L54 24 H42 Q40 24 40 22 Z" fill={`url(#${fold})`} />
        <path d="M40 10 L40 22 Q40 24 42 24 H54" stroke="#c9952f" strokeWidth="1.1" strokeLinejoin="round" fill="none" />
      </g>
      <path className="hicon-note-line hicon-note-line-1" d="M20 30 H44" stroke="#c9952f" strokeWidth="2" strokeLinecap="round" opacity="0.42" />
      <path className="hicon-note-line hicon-note-line-2" d="M20 37 H44" stroke="#c9952f" strokeWidth="2" strokeLinecap="round" opacity="0.36" />
      <path className="hicon-note-line hicon-note-line-3" d="M20 44 H36" stroke="#c9952f" strokeWidth="2" strokeLinecap="round" opacity="0.28" />
    </svg>
  );
}
