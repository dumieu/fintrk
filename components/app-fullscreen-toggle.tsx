"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Desktop-only fullscreen control. It is placed on the page title's own row,
 * vertically centered on that title, and it follows the title when the row moves.
 * Hidden on narrow, coarse, and touch-primary views. Escape leaves fullscreen
 * through the browser.
 */

const DESKTOP_MQ = "(min-width: 768px) and (hover: hover) and (pointer: fine)";
const GUTTER = 44;
const SIZE = 36;

const CSS = `
.app-fs-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  margin: 0;
  padding: 0;
  border-radius: 10px;
  border: 1px solid rgba(255,255,255,0.14);
  background: #1c1c1e;
  color: #e6e6eb;
  box-shadow: 0 1px 2px rgba(0,0,0,0.35);
  cursor: pointer;
  flex: 0 0 auto;
}
.app-fs-toggle:hover { background: #2c2c30; }
.app-fs-toggle:focus-visible {
  outline: 2px solid rgba(255,255,255,0.55);
  outline-offset: 2px;
}
@media (max-width: 767px), (hover: none), (pointer: coarse) {
  .app-fs-toggle { display: none; }
}
`;

type Spot = {
  host: HTMLElement;
  top: number;
  right: number;
  mode: "abs" | "fixed";
};

type Saved = { pad: string; pos: string; padPx: number };

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void>;
  webkitCancelFullScreen?: () => Promise<void>;
};

type FullscreenEl = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void>;
  webkitRequestFullScreen?: () => Promise<void>;
};

function isAppFullscreen() {
  const doc = document as FullscreenDocument;
  return Boolean(document.fullscreenElement ?? doc.webkitFullscreenElement);
}

async function requestAppFullscreen() {
  const el = document.documentElement as FullscreenEl;
  try {
    if (typeof el.requestFullscreen === "function") {
      await el.requestFullscreen();
      return;
    }
    if (typeof el.webkitRequestFullscreen === "function") {
      await el.webkitRequestFullscreen();
      return;
    }
    if (typeof el.webkitRequestFullScreen === "function") await el.webkitRequestFullScreen();
  } catch {
    /* denied */
  }
}

async function exitAppFullscreen() {
  const doc = document as FullscreenDocument;
  try {
    if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
      await document.exitFullscreen();
      return;
    }
    if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === "function") {
      await doc.webkitExitFullscreen();
      return;
    }
    if (doc.webkitFullscreenElement && typeof doc.webkitCancelFullScreen === "function") {
      await doc.webkitCancelFullScreen();
    }
  } catch {
    /* denied */
  }
}

function desktopOn() {
  return window.matchMedia(DESKTOP_MQ).matches;
}

function visibleBox(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return null;
  const cs = getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden") return null;
  return r;
}

function findTitle(): HTMLElement | null {
  const nodes = document.querySelectorAll("h1");
  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.closest("footer, dialog, [role='dialog'], [aria-modal='true']")) continue;
    if (visibleBox(node)) return node;
  }
  return null;
}

function findHeader(): HTMLElement | null {
  const nodes = document.querySelectorAll("header");
  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.closest("dialog, [role='dialog'], [aria-modal='true']")) continue;
    const r = visibleBox(node);
    if (r && r.height >= 28 && r.height < 240) return node;
  }
  return null;
}

function rowFor(anchor: HTMLElement): HTMLElement {
  if (anchor.tagName === "HEADER") return anchor;
  const titleRect = anchor.getBoundingClientRect();
  let beside: HTMLElement = anchor.parentElement ?? anchor;
  let el: HTMLElement | null = anchor.parentElement;
  while (el && el !== document.body) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const short = r.height >= 24 && r.height < 220;
    const wide = r.width >= titleRect.width + 80;
    const rowish = cs.display === "flex" || cs.display === "inline-flex" || cs.display === "grid" || cs.display === "block";
    if (el.tagName === "HEADER" && short) return el;
    if (short && wide && rowish) return el;
    if (short && rowish) beside = el;
    if (el.tagName === "MAIN") break;
    el = el.parentElement;
  }
  return beside;
}

function contentRight(row: HTMLElement) {
  let max = row.getBoundingClientRect().left;
  const stack: HTMLElement[] = [];
  for (const child of row.children) {
    if (child instanceof HTMLElement) stack.push(child);
  }
  while (stack.length) {
    const el = stack.pop()!;
    if (el.classList.contains("app-fs-toggle")) continue;
    if (el.getAttribute("aria-hidden") === "true") continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.position === "fixed") continue;
    const control = el.tagName === "BUTTON" || el.tagName === "A" || el.tagName === "INPUT";
    if (control || el.childElementCount === 0) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) max = Math.max(max, r.right);
    }
    if (!control) {
      for (const child of el.children) {
        if (child instanceof HTMLElement) stack.push(child);
      }
    }
  }
  return max;
}

function ExpandIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

function CompressIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="4 14 10 14 10 20" />
      <polyline points="20 10 14 10 14 4" />
      <line x1="10" y1="14" x2="3" y2="21" />
      <line x1="21" y1="3" x2="14" y2="10" />
    </svg>
  );
}

export function AppFullscreenToggle() {
  const [active, setActive] = useState(false);
  const [spot, setSpot] = useState<Spot | null>(null);

  useEffect(() => {
    const sync = () => setActive(isAppFullscreen());
    sync();
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, []);

  useEffect(() => {
    const saved = new WeakMap<HTMLElement, Saved>();
    let current: HTMLElement | null = null;
    let frame = 0;
    let placing = false;
    let again = false;
    const timers: number[] = [];

    const remember = (row: HTMLElement) => {
      if (saved.has(row)) return;
      saved.set(row, {
        pad: row.style.paddingRight,
        pos: row.style.position,
        padPx: parseFloat(getComputedStyle(row).paddingRight) || 0,
      });
    };

    const restore = (row: HTMLElement | null) => {
      if (!row) return;
      const mem = saved.get(row);
      if (!mem) return;
      row.style.paddingRight = mem.pad;
      row.style.position = mem.pos;
      saved.delete(row);
    };

    const place = () => {
      if (placing) {
        again = true;
        return;
      }
      placing = true;
      try {
        if (!desktopOn()) {
          restore(current);
          current = null;
          setSpot((prev) => (prev ? null : prev));
          return;
        }

        const title = findTitle();
        const anchor = title ?? findHeader();
        if (!anchor) {
          restore(current);
          current = null;
          const next: Spot = { host: document.body, top: 24, right: 8, mode: "fixed" };
          setSpot((prev) =>
            prev && prev.host === next.host && prev.top === next.top && prev.mode === "fixed" ? prev : next
          );
          return;
        }

        const row = rowFor(anchor);
        const rowRect = row.getBoundingClientRect();
        const aRect = anchor.getBoundingClientRect();
        const bar = row.tagName !== "MAIN" && rowRect.height < 220 && rowRect.height >= 24;

        if (!bar) {
          if (current) restore(current);
          current = null;
          const top = Math.round((aRect.top + aRect.height / 2) * 2) / 2;
          const right = Math.max(8, Math.round((window.innerWidth - rowRect.right + 8) * 2) / 2);
          const next: Spot = { host: document.body, top, right, mode: "fixed" };
          setSpot((prev) =>
            prev && prev.host === next.host && prev.top === next.top && prev.right === next.right && prev.mode === "fixed"
              ? prev
              : next
          );
          return;
        }

        if (current && current !== row) restore(current);
        current = row;
        remember(row);
        const mem = saved.get(row)!;
        if (getComputedStyle(row).position === "static") row.style.position = "relative";

        const top = Math.round((aRect.top + aRect.height / 2 - rowRect.top) * 2) / 2;
        // Always the row's right edge. Existing padding (coin gutter) is
        // empty space the button should sit in, not a reason to shift left.
        const right = 8;
        const currentPad = parseFloat(getComputedStyle(row).paddingRight) || 0;
        const extra = currentPad - mem.padPx;
        const naturalGap = rowRect.right - contentRight(row) - extra;
        const need = right + GUTTER;
        const desired = naturalGap + 1 < need ? mem.padPx + (need - naturalGap) : mem.padPx;
        if (Math.abs(currentPad - desired) > 1) {
          row.style.paddingRight = Math.abs(desired - mem.padPx) < 1 ? mem.pad : `${Math.round(desired)}px`;
        }

        const next: Spot = { host: row, top, right, mode: "abs" };
        setSpot((prev) =>
          prev && prev.host === next.host && prev.top === next.top && prev.right === next.right && prev.mode === "abs"
            ? prev
            : next
        );
      } finally {
        placing = false;
        if (again) {
          again = false;
          schedule();
        }
      }
    };

    const schedule = () => {
      if (placing) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };

    place();
    // Titles often arrive after the first paint (client pages, banners).
    // A missed first measure used to leave the button at the viewport corner.
    for (const delay of [50, 150, 400, 900, 1800]) {
      timers.push(window.setTimeout(place, delay));
    }
    const mq = window.matchMedia(DESKTOP_MQ);
    mq.addEventListener("change", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(document.documentElement);

    return () => {
      for (const id of timers) window.clearTimeout(id);
      cancelAnimationFrame(frame);
      mq.removeEventListener("change", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      mo.disconnect();
      ro.disconnect();
      restore(current);
    };
  }, []);

  const label = active ? "Exit full screen" : "Enter full screen";
  const button = (
    <button
      type="button"
      className="app-fs-toggle"
      data-fs="title"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={() => {
        void (isAppFullscreen() ? exitAppFullscreen() : requestAppFullscreen());
      }}
      style={
        spot
          ? {
              position: spot.mode === "fixed" ? "fixed" : "absolute",
              top: spot.top,
              right: spot.right,
              transform: "translateY(-50%)",
              zIndex: spot.mode === "fixed" ? 20 : 5,
              width: SIZE,
              height: SIZE,
            }
          : undefined
      }
    >
      {active ? <CompressIcon /> : <ExpandIcon />}
    </button>
  );

  return (
    <>
      <style>{CSS}</style>
      {spot ? createPortal(button, spot.host) : null}
    </>
  );
}
