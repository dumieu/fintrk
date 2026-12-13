"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { clearDataCache, installDataCache, prefetchUrl, revalidateIfOlderThan } from "@/lib/data-cache/core";
import { installPredictor, notePageView, predictNext, prefetchPage } from "@/lib/data-cache/predict";

/** Hover this long on a link or a `data-prefetch` control before its data is warmed. */
const INTENT_MS = 70;

/**
 * Installs the versioned read cache for the signed-in user and warms what they
 * are likely to open next: screens they usually go to from here, links they
 * hover, and any control that names its read in `data-prefetch`.
 */
export function DataCacheProvider({ userId, children }: { userId: string; children: ReactNode }) {
  // Runs during render so it is in place before any child effect fetches.
  if (typeof window !== "undefined") {
    installDataCache(userId);
    installPredictor();
  }

  const pathname = usePathname();
  const router = useRouter();
  const { isLoaded, userId: sessionUserId } = useAuth();

  // Signing out (from any control) leaves nothing of this user's data on the device.
  useEffect(() => {
    if (isLoaded && !sessionUserId) void clearDataCache();
  }, [isLoaded, sessionUserId]);

  useEffect(() => {
    notePageView(pathname);
    revalidateIfOlderThan(10_000);
    let cancelled = false;
    const timer = setTimeout(() => {
      const run = () => {
        if (cancelled || document.visibilityState !== "visible") return;
        for (const next of predictNext(pathname)) {
          router.prefetch(next);
          prefetchPage(next);
        }
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
        .requestIdleCallback;
      if (ric) ric(run, { timeout: 2000 });
      else run();
    }, 2500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pathname, router]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: Element | null = null;

    const warm = (el: Element) => {
      const urls = el.getAttribute("data-prefetch");
      if (urls) {
        for (const url of urls.split(/\s+/)) if (url) prefetchUrl(url);
        return;
      }
      const href = el.getAttribute("href");
      if (!href) return;
      let url: URL;
      try {
        url = new URL(href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin || !url.pathname.startsWith("/dashboard")) return;
      if (url.pathname === window.location.pathname) return;
      router.prefetch(url.pathname);
      prefetchPage(url.pathname);
    };
    const target = (t: EventTarget | null) => (t instanceof Element ? t.closest("[data-prefetch], a[href]") : null);

    const onOver = (e: PointerEvent) => {
      const el = target(e.target);
      if (el === current) return;
      current = el;
      clearTimeout(timer);
      if (el) timer = setTimeout(() => warm(el), INTENT_MS);
    };
    const onNow = (e: Event) => {
      const el = target(e.target);
      if (el) warm(el);
    };

    document.addEventListener("pointerover", onOver, { passive: true });
    document.addEventListener("focusin", onNow);
    document.addEventListener("touchstart", onNow, { passive: true });
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("focusin", onNow);
      document.removeEventListener("touchstart", onNow);
    };
  }, [router]);

  return <>{children}</>;
}
