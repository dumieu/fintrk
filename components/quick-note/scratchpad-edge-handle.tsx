"use client";

import { useRef, useState } from "react";
import { ScratchpadHandleTip } from "@/components/quick-note/scratchpad-handle-tip";
import { StickyNoteGlyph } from "@/components/quick-note/sticky-note-glyph";
import { cn } from "@/lib/utils";

function CollapseGlyph() {
  return (
    <svg className="hicon-collapse" viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden>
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

/** Mid-left glass tile that opens the scratchpad. */
export function ScratchpadEdgeHandle({
  open,
  hasContent,
  onClick,
}: {
  open: boolean;
  hasContent: boolean;
  onClick: () => void;
}) {
  const tileRef = useRef<HTMLButtonElement>(null);
  const [tipOpen, setTipOpen] = useState(false);

  return (
    <>
      <div className={cn("qn-dock", open ? "qn-dock--open" : "qn-dock--closed")}>
        <button
          ref={tileRef}
          type="button"
          aria-label={open ? "Minimize Quick Note" : "Open Quick Note"}
          aria-expanded={open}
          data-scratchpad-handle=""
          data-open={open ? "" : undefined}
          className="qn-tile"
          onClick={onClick}
          onMouseEnter={() => setTipOpen(true)}
          onMouseLeave={() => setTipOpen(false)}
          onFocus={() => setTipOpen(true)}
          onBlur={() => setTipOpen(false)}
        >
          <span className="qn-tile-bloom" aria-hidden />
          <span className="qn-tile-ring" aria-hidden />
          <span className="qn-tile-well" aria-hidden />
          <span className="qn-tile-sheen" aria-hidden />
          <span className="qn-tile-led" aria-hidden />
          <span className="qn-tile-glyph">
            <span className={cn("qn-tile-icon", open && "qn-tile-icon--parked")} aria-hidden={open}>
              <span className="qn-note-glyph" data-filled={hasContent ? "" : undefined}>
                <StickyNoteGlyph />
              </span>
            </span>
            {open ? <CollapseGlyph /> : null}
          </span>
        </button>
      </div>
      <ScratchpadHandleTip
        open={tipOpen && !open}
        triggerRef={tileRef}
        title="Quick Note"
        description="Your scratch pad. It follows you across every page."
      />
    </>
  );
}
