export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SmartTooltipPlacementInput {
  clientX: number;
  clientY: number;
  tooltipWidth: number;
  tooltipHeight: number;
  /** @deprecated use avoidRects */
  avoidRect?: RectLike | null;
  avoidRects?: RectLike[];
  margin?: number;
  /** Minimum gap between the cursor and the tooltip edge. */
  cursorGap?: number;
  viewportWidth?: number;
  viewportHeight?: number;
}

export interface SmartTooltipPlacement {
  left: number;
  top: number;
}

type Side = "right" | "left" | "bottom" | "top";

function toRect(left: number, top: number, w: number, h: number): RectLike {
  return { left, top, right: left + w, bottom: top + h };
}

function overlapArea(a: RectLike, b: RectLike, inset = 0): number {
  const x = Math.max(0, Math.min(a.right, b.right - inset) - Math.max(a.left, b.left + inset));
  const y = Math.max(0, Math.min(a.bottom, b.bottom - inset) - Math.max(a.top, b.top + inset));
  return x * y;
}

function fitsViewport(r: RectLike, margin: number, winW: number, winH: number): boolean {
  return r.left >= margin && r.top >= margin && r.right <= winW - margin && r.bottom <= winH - margin;
}

function clampToViewport(
  left: number,
  top: number,
  w: number,
  h: number,
  margin: number,
  winW: number,
  winH: number,
): { left: number; top: number } {
  return {
    left: Math.min(winW - margin - w, Math.max(margin, left)),
    top: Math.min(winH - margin - h, Math.max(margin, top)),
  };
}

function availableSpace(
  side: Side,
  cx: number,
  cy: number,
  margin: number,
  winW: number,
  winH: number,
): number {
  switch (side) {
    case "right":
      return winW - margin - cx;
    case "left":
      return cx - margin;
    case "bottom":
      return winH - margin - cy;
    case "top":
      return cy - margin;
  }
}

function positionForSide(
  side: Side,
  cx: number,
  cy: number,
  w: number,
  h: number,
  gap: number,
): { left: number; top: number } {
  switch (side) {
    case "right":
      return { left: cx + gap, top: cy - h / 2 };
    case "left":
      return { left: cx - gap - w, top: cy - h / 2 };
    case "bottom":
      return { left: cx - w / 2, top: cy + gap };
    case "top":
      return { left: cx - w / 2, top: cy - gap - h };
  }
}

function cursorForbiddenZone(cx: number, cy: number, gap: number): RectLike {
  return {
    left: cx - gap,
    top: cy - gap,
    right: cx + gap,
    bottom: cy + gap,
  };
}

function overlapsCursor(rect: RectLike, cx: number, cy: number, gap: number): boolean {
  return overlapArea(rect, cursorForbiddenZone(cx, cy, gap)) > 0;
}

function totalAvoidOverlap(rect: RectLike, avoidRects: RectLike[]): number {
  return avoidRects.reduce((sum, zone) => sum + overlapArea(rect, zone, 4), 0);
}

/**
 * Place a tooltip beside the cursor on the side with the most room.
 * The panel never overlaps the pointer or the forbidden zone around it.
 */
export function computeSmartTooltipPlacement(input: SmartTooltipPlacementInput): SmartTooltipPlacement {
  const margin = input.margin ?? 10;
  const gap = input.cursorGap ?? 16;
  const winW = input.viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1280);
  const winH = input.viewportHeight ?? (typeof window !== "undefined" ? window.innerHeight : 800);
  const { clientX: cx, clientY: cy, tooltipWidth: w, tooltipHeight: h } = input;

  const avoidRects = [
    ...(input.avoidRects ?? []),
    ...(input.avoidRect ? [input.avoidRect] : []),
  ];

  const sides: Side[] = ["right", "left", "bottom", "top"];
  sides.sort((a, b) => availableSpace(b, cx, cy, margin, winW, winH) - availableSpace(a, cx, cy, margin, winW, winH));

  let best: SmartTooltipPlacement | null = null;
  let bestScore = -Infinity;

  for (const side of sides) {
    const raw = positionForSide(side, cx, cy, w, h, gap);
    const clamped = clampToViewport(raw.left, raw.top, w, h, margin, winW, winH);
    const rect = toRect(clamped.left, clamped.top, w, h);

    if (overlapsCursor(rect, cx, cy, gap)) continue;

    const avoidOverlap = totalAvoidOverlap(rect, avoidRects);
    if (avoidOverlap > 0) continue;

    const space = availableSpace(side, cx, cy, margin, winW, winH);
    const clampPenalty =
      (clamped.left !== raw.left ? 200 : 0) + (clamped.top !== raw.top ? 200 : 0);
    const score = space - clampPenalty;

    if (score > bestScore) {
      bestScore = score;
      best = clamped;
    }
  }

  if (best) return best;

  /** Soft fallback: keep cursor clear, minimize host overlap. */
  for (const side of sides) {
    const raw = positionForSide(side, cx, cy, w, h, gap);
    const clamped = clampToViewport(raw.left, raw.top, w, h, margin, winW, winH);
    const rect = toRect(clamped.left, clamped.top, w, h);

    if (overlapsCursor(rect, cx, cy, gap)) continue;

    const avoidOverlap = totalAvoidOverlap(rect, avoidRects);
    const clampPenalty =
      (clamped.left !== raw.left ? 200 : 0) + (clamped.top !== raw.top ? 200 : 0);
    const score =
      availableSpace(side, cx, cy, margin, winW, winH) -
      avoidOverlap * 30 -
      clampPenalty;

    if (score > bestScore) {
      bestScore = score;
      best = clamped;
    }
  }

  if (best) return best;

  /** Last resort: park in the corner farthest from the cursor. */
  const corners = [
    { left: margin, top: margin },
    { left: winW - margin - w, top: margin },
    { left: margin, top: winH - margin - h },
    { left: winW - margin - w, top: winH - margin - h },
  ];

  for (const corner of corners) {
    const rect = toRect(corner.left, corner.top, w, h);
    if (overlapsCursor(rect, cx, cy, gap)) continue;
    return corner;
  }

  return clampToViewport(cx + gap, cy + gap, w, h, margin, winW, winH);
}

export interface FittedCard {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Park a hover card so its box stays inside the viewport.
 * Width and height are the visual size. A card larger than the viewport is
 * shrunk to the free area; the caller scales the element to that size.
 */
export function fitFloatingCard(input: {
  anchorLeft: number;
  anchorRight: number;
  clientY: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
  gap?: number;
}): FittedCard {
  const margin = input.margin ?? 10;
  const gap = input.gap ?? 14;
  const vw = input.viewportWidth;
  const vh = input.viewportHeight;
  const width = Math.max(0, Math.min(input.width, Math.max(0, vw - margin * 2)));
  const height = Math.max(0, Math.min(input.height, Math.max(0, vh - margin * 2)));

  const anchorL = Math.min(input.anchorLeft, input.anchorRight);
  const anchorR = Math.max(input.anchorLeft, input.anchorRight);
  const roomRight = vw - margin - (anchorR + gap);
  const roomLeft = anchorL - gap - margin;
  const leftRaw = roomRight >= roomLeft ? anchorR + gap : anchorL - gap - width;

  const minLeft = margin;
  const maxLeft = Math.max(margin, vw - margin - width);
  const minTop = margin;
  const maxTop = Math.max(margin, vh - margin - height);
  const topRaw = input.clientY - Math.min(72, height * 0.12);

  return {
    left: Math.min(maxLeft, Math.max(minLeft, leftRaw)),
    top: Math.min(maxTop, Math.max(minTop, topRaw)),
    width,
    height,
  };
}

/** Measure the card, scale it if it is taller than the screen, then pin it inside the viewport. */
export function placeHoverCard(
  el: HTMLElement,
  input: {
    anchorLeft: number;
    anchorRight: number;
    clientY: number;
    preferredWidth: number;
    gap?: number;
  },
): void {
  const margin = 10;
  const vv = window.visualViewport;
  const vw = vv?.width ?? window.innerWidth;
  const vh = vv?.height ?? window.innerHeight;
  const ox = vv?.offsetLeft ?? 0;
  const oy = vv?.offsetTop ?? 0;
  const width = Math.floor(Math.min(input.preferredWidth, Math.max(160, vw - margin * 2)));
  const maxHeight = Math.max(80, vh - margin * 2);

  el.style.transform = "";
  el.style.width = `${width}px`;
  const natural = el.offsetHeight;
  const scale = natural > maxHeight ? maxHeight / natural : 1;
  const visW = width * scale;
  const visH = Math.max(natural, 1) * scale;
  const fitted = fitFloatingCard({
    anchorLeft: input.anchorLeft,
    anchorRight: input.anchorRight,
    clientY: input.clientY,
    width: visW,
    height: visH,
    viewportWidth: vw,
    viewportHeight: vh,
    margin,
    gap: input.gap,
  });

  // Floor so a fractional pixel cannot paint past the viewport edge.
  el.style.left = `${Math.floor(fitted.left + ox)}px`;
  el.style.top = `${Math.floor(fitted.top + oy)}px`;
  el.style.transformOrigin = "top left";
  el.style.transform = scale < 0.999 ? `scale(${scale})` : "";
}
