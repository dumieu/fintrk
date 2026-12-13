"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clampScratchpadWidthPx, getScratchpadMaxWidthPx, getScratchpadMinWidthPx } from "@/lib/quick-note/scratchpad-layout";
import { cn } from "@/lib/utils";

export function ScratchpadResizeHandle({
  widthPx,
  onWidthChange,
}: {
  widthPx: number;
  onWidthChange: (widthPx: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [maxWidth, setMaxWidth] = useState(640);
  const [minWidth, setMinWidth] = useState(280);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const endDrag = useCallback(() => {
    dragRef.current = null;
    setDragging(false);
    document.body.classList.remove("qn-side-resizing");
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      onWidthChange(clampScratchpadWidthPx(drag.startWidth + (e.clientX - drag.startX)));
    };
    const onUp = () => endDrag();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragging, onWidthChange, endDrag]);

  useEffect(() => {
    setMaxWidth(getScratchpadMaxWidthPx());
    setMinWidth(getScratchpadMinWidthPx());
  }, [widthPx]);

  useEffect(() => {
    const onResize = () => {
      setMaxWidth(getScratchpadMaxWidthPx());
      setMinWidth(getScratchpadMinWidthPx());
      onWidthChange(clampScratchpadWidthPx(widthPx));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [widthPx, onWidthChange]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize Quick Note"
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={widthPx}
      tabIndex={0}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          onWidthChange(clampScratchpadWidthPx(widthPx - step));
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          onWidthChange(clampScratchpadWidthPx(widthPx + step));
        }
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { startX: e.clientX, startWidth: widthPx };
        setDragging(true);
        document.body.classList.add("qn-side-resizing");
      }}
      className={cn(
        "qn-side-resize-handle group/qn-resize absolute bottom-0 right-0 top-0 z-40 cursor-ew-resize touch-none select-none outline-none",
        dragging && "qn-side-resize-handle-active",
      )}
    >
      <span className="qn-side-resize-bar" aria-hidden />
    </div>
  );
}
