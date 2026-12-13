"use client";

import {
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { EmptySidePanel } from "@/components/workspace-panels/empty-side-panel";
import {
  isEditableTarget,
  isFintrkPanelShortcut,
} from "@/components/workspace-panels/shortcuts";
import {
  FINTRK_SIDE_PANEL_W_PX,
  clampFintrkSidePanelWidthPx,
  getFintrkSidePanelDefaultWidthPx,
  type FintrkSidePanelKnock,
} from "@/lib/workspace-panels/layout";
import { cn } from "@/lib/utils";

const KNOCK_MS = 450;

/**
 * Workspace chrome: the left panel overlays the main stage (it does not push
 * layout). No top, right, or bottom panel.
 *
 * Shortcuts (capture phase, ignored while typing):
 * - Escape → close the left panel
 * - Cmd/Ctrl+← → toggle left
 */
export function WorkspacePanelShell({
  children,
  leftLabel = "Left",
  leftContent,
  /** `scroll` for long pages (analytics); `fill` for viewport-locked pages (cashflow). */
  centerMode = "scroll",
  className,
}: {
  children: ReactNode;
  leftLabel?: string;
  /** Optional body for the left panel (replaces empty placeholder). */
  leftContent?: ReactNode;
  centerMode?: "scroll" | "fill";
  className?: string;
}) {
  const [leftOpen, setLeftOpen] = useState(false);
  const [leftWidthPx, setLeftWidthPx] = useState(FINTRK_SIDE_PANEL_W_PX);
  const [leftKnock, setLeftKnock] = useState<FintrkSidePanelKnock>(null);

  useEffect(() => {
    setLeftWidthPx(getFintrkSidePanelDefaultWidthPx());
  }, []);

  const clearKnockSoon = useCallback(() => {
    window.setTimeout(() => {
      setLeftKnock(null);
    }, KNOCK_MS);
  }, []);

  const openLeft = useCallback(
    (next: boolean) => {
      setLeftOpen(next);
      if (next) {
        setLeftKnock("charge");
        clearKnockSoon();
      }
    },
    [clearKnockSoon],
  );

  const closeLeft = useCallback(() => {
    setLeftOpen(false);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !leftOpen) return;
      if (document.querySelector(".qn-drawer")) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      closeLeft();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closeLeft, leftOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (!isFintrkPanelShortcut(e) || e.key !== "ArrowLeft") return;
      e.preventDefault();
      openLeft(!leftOpen);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [leftOpen, openLeft]);

  useEffect(() => {
    if (!leftOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (document.querySelector(".qn-drawer")) return;
      if (target.closest('[data-fintrk-side-panel="left"]')) return;
      openLeft(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [leftOpen, openLeft]);

  const peg = leftOpen ? "left" : undefined;

  return (
    <div
      className={cn(
        "relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-app-canvas",
        className,
      )}
    >
      {/* Main stage — full bleed; panels overlay on top */}
      <div
        className="fintrk-side-panel-stage absolute inset-0 z-0 flex min-h-0 min-w-0 flex-col overflow-hidden"
        data-peg={peg}
      >
        <div
          className={
            centerMode === "fill"
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "min-h-0 flex-1 overflow-x-clip overflow-y-auto overscroll-y-contain"
          }
        >
          {children}
        </div>
      </div>

      <EmptySidePanel
        side="left"
        label={leftLabel}
        expanded={leftOpen}
        onExpandedChange={openLeft}
        panelWidthPx={leftWidthPx}
        onPanelWidthChange={(w) => setLeftWidthPx(clampFintrkSidePanelWidthPx(w))}
        knock={leftKnock}
        overlay
      >
        {leftContent}
      </EmptySidePanel>
    </div>
  );
}
