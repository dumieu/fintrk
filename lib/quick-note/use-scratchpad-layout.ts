"use client";

import { useLayoutEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  LEFT_EDGE_PANEL_SELECTOR,
  LEFT_EDGE_TILE_SELECTOR,
  queryLeftEdgeRailSeamPx,
  queryLowestLeftHandleBottom,
  scratchpadTopPx,
} from "@/lib/quick-note/scratchpad-layout";

export type ScratchpadEdgeLayout = {
  topPx: number | null;
  railSeamPx: number;
};

/** Y under the Insights tile, X docked to that panel when it is open. */
export function useScratchpadEdgeLayout(): ScratchpadEdgeLayout {
  const pathname = usePathname() ?? "";
  const [layout, setLayout] = useState<ScratchpadEdgeLayout>({ topPx: null, railSeamPx: 0 });

  useLayoutEffect(() => {
    if (typeof document === "undefined") return;

    const apply = () => {
      setLayout({
        topPx: scratchpadTopPx({
          lowestOtherBottom: queryLowestLeftHandleBottom(),
          viewportHeight: window.innerHeight,
        }),
        railSeamPx: queryLeftEdgeRailSeamPx(),
      });
    };

    const resize = new ResizeObserver(apply);
    const watch = () => {
      resize.disconnect();
      document.querySelectorAll(`${LEFT_EDGE_TILE_SELECTOR}, ${LEFT_EDGE_PANEL_SELECTOR}`).forEach((el) => {
        resize.observe(el);
      });
    };

    apply();
    watch();
    const raf = requestAnimationFrame(() => {
      apply();
      watch();
    });

    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type !== "childList") continue;
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (!(node instanceof Element)) continue;
          if (
            node.matches(LEFT_EDGE_TILE_SELECTOR) ||
            node.querySelector(LEFT_EDGE_TILE_SELECTOR) ||
            node.matches(LEFT_EDGE_PANEL_SELECTOR) ||
            node.querySelector(LEFT_EDGE_PANEL_SELECTOR)
          ) {
            watch();
            apply();
            return;
          }
        }
      }
    });
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", apply);

    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", apply);
    };
  }, [pathname]);

  return layout;
}
