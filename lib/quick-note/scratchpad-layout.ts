/** Geometry for the app-wide scratchpad: a mid-left handle and a gold drawer. */

export const SCRATCHPAD_TILE_PX = 40;
/** How far a closed tile hangs past the viewport edge. */
export const SCRATCHPAD_OVERHANG_PX = 16;
export const SCRATCHPAD_HOVER_SLIDE_PX = 8;
export const SCRATCHPAD_TOP_INSET_PX = 48;

export const SCRATCHPAD_DEFAULT_W_PX = 320;
export const SCRATCHPAD_MIN_VIEWPORT_RATIO = 0.18;
export const SCRATCHPAD_DEFAULT_VIEWPORT_RATIO = 0.28;
export const SCRATCHPAD_MAX_VIEWPORT_RATIO = 0.42;

export const SCRATCHPAD_OVERLAY_Z = 204;
export const SCRATCHPAD_DRAWER_Z = 205;
export const SCRATCHPAD_HANDLE_Z = 206;

export const SCRATCHPAD_STACK_GAP_PX = 8;
export const SCRATCHPAD_BOTTOM_PAD_PX = 16;

/** Insights handle. The scratchpad stacks under it and must not match itself. */
export const LEFT_EDGE_TILE_SELECTOR = ".ftk-edge-tile";
/** Open Insights panel. Its right edge is the seam a closed scratchpad rides. */
export const LEFT_EDGE_RAIL_SELECTOR = '[data-fintrk-side-panel="left"][data-open="true"]';
/** The panel itself, open or closed, so a width change can be watched. */
export const LEFT_EDGE_PANEL_SELECTOR = '[data-fintrk-side-panel="left"]';

export function getScratchpadDefaultWidthPx(): number {
  if (typeof window === "undefined") return SCRATCHPAD_DEFAULT_W_PX;
  return Math.floor(window.innerWidth * SCRATCHPAD_DEFAULT_VIEWPORT_RATIO);
}

export function getScratchpadMinWidthPx(): number {
  if (typeof window === "undefined") return 280;
  return Math.max(280, Math.floor(window.innerWidth * SCRATCHPAD_MIN_VIEWPORT_RATIO));
}

export function getScratchpadMaxWidthPx(): number {
  if (typeof window === "undefined") return 640;
  return Math.max(getScratchpadMinWidthPx(), Math.floor(window.innerWidth * SCRATCHPAD_MAX_VIEWPORT_RATIO));
}

export function clampScratchpadWidthPx(next: number): number {
  return Math.min(getScratchpadMaxWidthPx(), Math.max(getScratchpadMinWidthPx(), Math.round(next)));
}

export function leftEdgeRailSeamPx(box: { width: number; right: number }): number {
  return box.width > 0 ? box.right : 0;
}

export function queryLeftEdgeRailSeamPx(root: ParentNode = document): number {
  const el = root.querySelector<HTMLElement>(LEFT_EDGE_RAIL_SELECTOR);
  if (!el) return 0;
  return leftEdgeRailSeamPx(el.getBoundingClientRect());
}

/**
 * Closed: peek from the viewport, or from the open Insights panel so the tile stays visible.
 * Open: ride this drawer's own right edge.
 */
export function scratchpadHandleLeftPx({
  open,
  panelWidthPx,
  railSeamPx = 0,
}: {
  open: boolean;
  panelWidthPx: number;
  railSeamPx?: number;
}): number {
  const peek = SCRATCHPAD_OVERHANG_PX;
  const handleW = SCRATCHPAD_TILE_PX;
  if (open) return panelWidthPx - handleW + peek;
  if (railSeamPx > 0) return railSeamPx - handleW + peek;
  return -peek;
}

export function lowestLeftHandleBottom(tiles: Array<{ bottom: number; height: number }>): number | null {
  let max: number | null = null;
  for (const tile of tiles) {
    if (tile.height <= 0) continue;
    max = max == null ? tile.bottom : Math.max(max, tile.bottom);
  }
  return max;
}

export function queryLowestLeftHandleBottom(root: ParentNode = document): number | null {
  const tiles = Array.from(root.querySelectorAll<HTMLElement>(LEFT_EDGE_TILE_SELECTOR));
  return lowestLeftHandleBottom(
    tiles.map((el) => {
      const box = el.getBoundingClientRect();
      return { bottom: box.bottom, height: box.height };
    }),
  );
}

/** Under the Insights tile when it exists. Otherwise mid-screen, below the header. */
export function scratchpadTopPx({
  lowestOtherBottom,
  viewportHeight,
  tilePx = SCRATCHPAD_TILE_PX,
  gapPx = SCRATCHPAD_STACK_GAP_PX,
  topInsetPx = SCRATCHPAD_TOP_INSET_PX,
  bottomPadPx = SCRATCHPAD_BOTTOM_PAD_PX,
}: {
  lowestOtherBottom: number | null;
  viewportHeight: number;
  tilePx?: number;
  gapPx?: number;
  topInsetPx?: number;
  bottomPadPx?: number;
}): number {
  const minTop = topInsetPx;
  const maxTop = Math.max(minTop, viewportHeight - tilePx - bottomPadPx);
  if (lowestOtherBottom == null) {
    const avail = viewportHeight - topInsetPx - tilePx;
    return Math.round(topInsetPx + Math.max(0, avail) * 0.5);
  }
  return Math.round(Math.min(maxTop, Math.max(minTop, lowestOtherBottom + gapPx)));
}

export function getScratchpadBandStyle({
  open,
  panelWidthPx,
  railSeamPx = 0,
  topInsetPx = SCRATCHPAD_TOP_INSET_PX,
  topPx,
}: {
  open: boolean;
  panelWidthPx: number;
  railSeamPx?: number;
  topInsetPx?: number;
  topPx?: number | null;
}): {
  strip: { left: number; width: number; top: string; height: string };
  drawer: { left: number; width: number; top: number; height: string } | null;
} {
  const height = `${SCRATCHPAD_TILE_PX}px`;
  const top =
    typeof topPx === "number" && Number.isFinite(topPx)
      ? `${Math.round(topPx)}px`
      : `${topInsetPx + Math.round((800 - topInsetPx) * 0.5)}px`;

  return {
    strip: {
      left: scratchpadHandleLeftPx({ open, panelWidthPx, railSeamPx }),
      width: SCRATCHPAD_TILE_PX,
      top,
      height,
    },
    drawer: open
      ? { left: 0, width: panelWidthPx, top: 0, height: "100dvh" }
      : null,
  };
}
