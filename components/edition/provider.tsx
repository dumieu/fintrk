"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import type { Edition, EditionResponse, Priority } from "@/lib/edition/types";

const Reader = dynamic(() => import("./reader"), { ssr: false });

type Context = {
  eligible: boolean;
  edition: Edition | null;
  priority: Priority | null;
  open: (id?: string) => void;
};
const EditionContext = createContext<Context>({ eligible: false, edition: null, priority: null, open: () => {} });
export const useEdition = () => useContext(EditionContext);

export async function editionRequest<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/ai/insights", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("Edition unavailable");
  return response.json();
}

export function EditionProvider({ children }: { children: ReactNode }) {
  const path = usePathname();
  if (!path.startsWith("/dashboard/") || /^\/dashboard\/(upgrade|faq|contact)(\/|$)/.test(path)) return children;
  return <ActiveEdition>{children}</ActiveEdition>;
}

function ActiveEdition({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<EditionResponse | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const open = useCallback((id = "") => setSelection(id), []);
  const close = useCallback(() => setSelection(null), []);
  const edition = snapshot?.edition ?? null;
  const eligible = snapshot != null;

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const load = async () => {
      let target = 0;
      try { target = Number(localStorage.getItem("fintrk-spend-intelligence-target")); } catch {}
      try {
        const result = await editionRequest<EditionResponse>({ action: "open", target }, controller.signal);
        if (controller.signal.aborted) return;
        setSnapshot(result);
        const expire = () => {
          const remaining = result.expires - Date.now();
          if (remaining > 0) timer = window.setTimeout(expire, Math.min(remaining, 2_000_000_000));
          else {
            setSnapshot(null);
            close();
            // A renewal can settle after the boundary. Never reuse the previous grant.
            if (result.expires > 0) timer = window.setTimeout(load, 60_000);
          }
        };
        expire();
      } catch {
        if (!controller.signal.aborted) setSnapshot(null);
      }
    };
    timer = window.setTimeout(load, 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [close]);

  useEffect(() => {
    if (!eligible) return;
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || event.altKey) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      open("search");
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [eligible, open]);

  return (
    <EditionContext.Provider value={{ eligible, edition, priority: snapshot?.priority ?? null, open }}>
      {children}
      {eligible && selection !== null && (
        <Reader
          edition={edition} selection={selection} close={close}
          onPriority={priority => setSnapshot(s => s && { ...s, priority })}
        />
      )}
    </EditionContext.Provider>
  );
}
