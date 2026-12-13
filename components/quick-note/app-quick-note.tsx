"use client";

/**
 * App-wide scratch pad. A gold left-edge handle opens a drawer.
 * The old top-right corner note is gone.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { ScratchpadEdgeHandle } from "@/components/quick-note/scratchpad-edge-handle";
import { ScratchpadResizeHandle } from "@/components/quick-note/scratchpad-resize-handle";
import { QuickNoteSheet } from "@/components/quick-note/quick-note-sheet";
import { useQuickNote } from "@/components/quick-note/use-quick-note";
import { quickNoteHtmlToPlain } from "@/lib/quick-note/sanitize-html";
import {
  SCRATCHPAD_DEFAULT_W_PX,
  SCRATCHPAD_DRAWER_Z,
  SCRATCHPAD_HANDLE_Z,
  SCRATCHPAD_OVERLAY_Z,
  clampScratchpadWidthPx,
  getScratchpadBandStyle,
} from "@/lib/quick-note/scratchpad-layout";
import { isScratchpadPinned } from "@/lib/quick-note/scratchpad-pin";
import { useScratchpadEdgeLayout } from "@/lib/quick-note/use-scratchpad-layout";
import { cn } from "@/lib/utils";

const WIDTH_KEY = "fintrk-scratchpad-width";
const AUTH_PATHS = ["/sign-in", "/sign-up", "/auth", "/unauth1", "/demo", "/sign-out"];

export function AppQuickNote() {
  const pathname = usePathname() ?? "";
  const { note, ready, syncing, error, updateBody, flushNow, clearNote } = useQuickNote();
  const [open, setOpen] = useState(false);
  const [widthPx, setWidthPx] = useState(SCRATCHPAD_DEFAULT_W_PX);
  const [portalReady, setPortalReady] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const { topPx: stackTopPx, railSeamPx } = useScratchpadEdgeLayout();

  useEffect(() => setPortalReady(true), []);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(WIDTH_KEY));
      setWidthPx(clampScratchpadWidthPx(Number.isFinite(saved) && saved > 0 ? saved : clampScratchpadWidthPx(window.innerWidth * 0.28)));
    } catch {
      setWidthPx(clampScratchpadWidthPx(window.innerWidth * 0.28));
    }
  }, []);

  const setWidth = useCallback((next: number) => {
    const clamped = clampScratchpadWidthPx(next);
    setWidthPx(clamped);
    try {
      window.localStorage.setItem(WIDTH_KEY, String(clamped));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const closeAndSave = useCallback(() => {
    void flushNow();
    setOpen(false);
  }, [flushNow]);

  const openRef = useRef(open);
  useEffect(() => {
    const wasOpen = openRef.current;
    openRef.current = open;
    if (wasOpen && !open) void flushNow();
  }, [open, flushNow]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (isScratchpadPinned()) return;
      closeAndSave();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, closeAndSave]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (isScratchpadPinned()) return;
      const path = e.composedPath();
      for (const node of path) {
        if (!(node instanceof Element)) continue;
        if (node.closest("[data-scratchpad-root]")) return;
        if (node.closest("[data-scratchpad-handle]")) return;
        if (node.classList.contains("qn-tip")) return;
      }
      closeAndSave();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, closeAndSave]);

  const onLanding = pathname === "/";
  const hidden =
    !isDesktop ||
    onLanding ||
    pathname.startsWith("/privacy") ||
    pathname.startsWith("/terms") ||
    pathname.startsWith("/contact") ||
    AUTH_PATHS.some((path) => pathname.startsWith(path));

  if (hidden || !portalReady) return null;

  const hasContent = quickNoteHtmlToPlain(note.body).trim().length > 0;
  const { strip, drawer } = getScratchpadBandStyle({
    open,
    panelWidthPx: widthPx,
    railSeamPx,
    topPx: stackTopPx,
  });

  return createPortal(
    <>
      {open ? <div className="qn-overlay" style={{ zIndex: SCRATCHPAD_OVERLAY_Z }} aria-hidden /> : null}
      {drawer ? (
        <aside
          role="complementary"
          aria-label="Quick Note"
          data-scratchpad-root=""
          className="qn-drawer fixed flex flex-row overflow-hidden"
          style={{ ...drawer, zIndex: SCRATCHPAD_DRAWER_Z }}
        >
          <div className="quick-note-drawer relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
            <ScratchpadResizeHandle widthPx={widthPx} onWidthChange={setWidth} />
            <div className="min-h-0 flex-1 overflow-hidden">
              <QuickNoteSheet
                note={note}
                ready={ready}
                syncing={syncing}
                error={error}
                onChangeBody={updateBody}
                onClear={() => void clearNote()}
                onClose={closeAndSave}
              />
            </div>
          </div>
        </aside>
      ) : null}
      <div
        data-scratchpad-root=""
        className={cn("qn-handle-strip fixed overflow-visible", railSeamPx > 0 && !open && "qn-handle-strip--rail")}
        style={{ ...strip, zIndex: SCRATCHPAD_HANDLE_Z }}
      >
        <ScratchpadEdgeHandle open={open} hasContent={hasContent} onClick={() => setOpen((v) => !v)} />
      </div>
    </>,
    document.body,
  );
}
