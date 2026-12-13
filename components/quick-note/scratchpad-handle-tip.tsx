"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

const GAP = 12;
const MARGIN = 12;
const SLIDE = 8;

function remainingSlide(el: HTMLElement): number {
  const t = getComputedStyle(el).transform;
  if (!t || t === "none") return SLIDE;
  const x = new DOMMatrixReadOnly(t).m41;
  return Math.max(0, SLIDE - x);
}

/** Hover tip just to the right of the scratchpad tile. */
export function ScratchpadHandleTip({
  open,
  triggerRef,
  title,
  description,
}: {
  open: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  title: string;
  description?: string;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  const reposition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const tipW = cardRef.current?.offsetWidth ?? 200;
    const tipH = cardRef.current?.offsetHeight ?? 56;
    const pad = remainingSlide(trigger) + GAP;
    const left = Math.max(MARGIN, Math.min(rect.right + pad, window.innerWidth - tipW - MARGIN));
    const top = Math.max(MARGIN, Math.min(rect.top + rect.height / 2 - tipH / 2, window.innerHeight - tipH - MARGIN));
    setPos({ top, left });
  }, [triggerRef]);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const trigger = triggerRef.current;
    const onTransition = (event: TransitionEvent) => {
      if (event.propertyName !== "transform") return;
      reposition();
    };
    trigger?.addEventListener("transitionend", onTransition);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    const frame = window.requestAnimationFrame(reposition);
    return () => {
      window.cancelAnimationFrame(frame);
      trigger?.removeEventListener("transitionend", onTransition);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, reposition, triggerRef]);

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          ref={cardRef}
          role="tooltip"
          className="qn-tip"
          initial={{ opacity: 0, x: 6, scale: 0.98 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 6, scale: 0.98 }}
          transition={{ duration: 0.14, ease: [0.32, 0.72, 0, 1] }}
          style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? "visible" : "hidden" }}
        >
          <div className="qn-tip-head">
            <span className="qn-tip-title">{title}</span>
          </div>
          {description ? <p className="qn-tip-desc">{description}</p> : null}
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
