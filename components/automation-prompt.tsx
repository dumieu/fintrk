"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { CheckCircle2, Loader2, Wand2, X } from "lucide-react";
import {
  dispatchTransactionsChanged,
  FINTRK_TRANSACTIONS_CHANGED,
} from "@/lib/notify-transactions-changed";

/** Fired on `window` when an automation is added, paused or removed. */
export const FINTRK_AUTOMATIONS_CHANGED = "fintrk:automations-changed";

type Prompt = { id: number; kind: string; question: string; detail: string; accept: string };
type Decision = "accept" | "later" | "never";

/** Give the server a moment to record the action that triggered the refresh. */
const REFRESH_DELAY_MS = 700;
const CONFIRM_MS = 2600;

/**
 * Offers to take over something the user keeps doing by hand, one question at
 * a time. Nothing is automated without a yes; "Never" is remembered.
 */
export function AutomationPrompt() {
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [saving, setSaving] = useState<Decision | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const answered = useRef(new Set<number>());

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/automations", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as { prompts?: Prompt[] };
      setPrompts((body.prompts ?? []).filter((prompt) => !answered.current.has(prompt.id)));
    } catch {
      // Offers can wait for the next change.
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => void load(), REFRESH_DELAY_MS);
    const onChanged = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), REFRESH_DELAY_MS);
    };
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
    return () => {
      window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, onChanged);
      if (timer) clearTimeout(timer);
      timer = null;
    };
  }, [load]);

  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => setConfirmation(null), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirmation]);

  const current = prompts[0] ?? null;

  const decide = useCallback(
    async (decision: Decision) => {
      if (!current || saving) return;
      setSaving(decision);
      try {
        const res = await fetch("/api/automations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ promptId: current.id, decision }),
        });
        const body = (await res.json().catch(() => ({}))) as { changed?: number };
        answered.current.add(current.id);
        setPrompts((list) => list.filter((prompt) => prompt.id !== current.id));
        if (res.ok && decision === "accept") {
          const changed = typeof body.changed === "number" ? body.changed : 0;
          setConfirmation(
            changed > 0
              ? `Done. ${changed.toLocaleString("en-US")} ${changed === 1 ? "transaction" : "transactions"} ${current.kind === "skip" ? "removed" : "updated"}.`
              : "Done. This now happens on its own.",
          );
          window.dispatchEvent(new CustomEvent(FINTRK_AUTOMATIONS_CHANGED));
          if (changed > 0) dispatchTransactionsChanged();
        }
      } catch {
        // Left in place: the user can answer again.
      } finally {
        setSaving(null);
      }
    },
    [current, saving],
  );

  return (
    <AnimatePresence mode="wait">
      {confirmation ? (
        <motion.div
          key="confirmation"
          role="status"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          className="pointer-events-auto flex items-center gap-2 rounded-xl border border-[#0BC18D]/30 bg-chart-surface/98 px-3.5 py-2.5 text-xs font-medium text-foreground shadow-lg backdrop-blur-md"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0BC18D]" />
          {confirmation}
        </motion.div>
      ) : current ? (
        <motion.div
          key={current.id}
          role="dialog"
          aria-label="Automation suggestion"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          className="pointer-events-auto w-full rounded-xl border border-[#2CA2FF]/30 bg-chart-surface/98 p-3.5 shadow-lg shadow-[#2CA2FF]/10 backdrop-blur-md"
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#2CA2FF]/10">
              <Wand2 className="h-3.5 w-3.5 text-[#2CA2FF]" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold leading-snug text-foreground">{current.question}</p>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{current.detail}</p>
            </div>
            <button
              type="button"
              onClick={() => void decide("later")}
              disabled={saving !== null}
              aria-label="Not now"
              className="-mr-1 -mt-1 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-3 flex items-center gap-1.5 pl-[38px]">
            <button
              type="button"
              onClick={() => void decide("accept")}
              disabled={saving !== null}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[#0BC18D] px-2.5 text-[11px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {saving === "accept" && <Loader2 className="h-3 w-3 animate-spin" />}
              {current.accept}
            </button>
            <button
              type="button"
              onClick={() => void decide("later")}
              disabled={saving !== null}
              className="h-7 rounded-md px-2.5 text-[11px] font-medium text-foreground transition-colors hover:bg-chart-muted disabled:opacity-50"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={() => void decide("never")}
              disabled={saving !== null}
              className="h-7 rounded-md px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-chart-muted hover:text-foreground disabled:opacity-50"
            >
              Never
            </button>
            {prompts.length > 1 && (
              <span className="ml-auto text-[10px] tabular-nums text-muted-foreground">{prompts.length - 1} more</span>
            )}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
