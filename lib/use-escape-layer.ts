"use client";

import { useEffect, useRef } from "react";

/**
 * Open editors, menus and dialogs, oldest first. One Escape closes only the
 * newest one and never reaches the popup or page behind it.
 */
const layers: { current: () => void }[] = [];

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.metaKey || e.ctrlKey || e.altKey) return;
  const top = layers[layers.length - 1];
  if (!top) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
  top.current();
}

/** True while any editor, menu or dialog registered here is open. */
export function hasOpenEscapeLayer(): boolean {
  return layers.length > 0;
}

export function useEscapeLayer(active: boolean, onEscape: () => void) {
  const handler = useRef(onEscape);
  useEffect(() => {
    handler.current = onEscape;
  });
  useEffect(() => {
    if (!active) return;
    if (layers.length === 0) window.addEventListener("keydown", onKeyDown, true);
    layers.push(handler);
    return () => {
      const i = layers.lastIndexOf(handler);
      if (i >= 0) layers.splice(i, 1);
      if (layers.length === 0) window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active]);
}
