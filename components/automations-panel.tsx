"use client";

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Loader2, Pause, Play, Trash2, Wand2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { FINTRK_AUTOMATIONS_CHANGED } from "@/components/automation-prompt";

type Rule = { id: number; kind: string; summary: string; status: "active" | "paused"; hits: number };

/** Everything the app does on its own, each one approved by the user, each one reversible. */
export function AutomationsPanel() {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/automations?rules=1", { cache: "no-store" });
      const body = res.ok ? ((await res.json()) as { rules?: Rule[] }) : {};
      setRules(body.rules ?? []);
    } catch {
      setRules((current) => current ?? []);
    }
  }, []);

  useEffect(() => {
    const onChanged = () => void load();
    onChanged();
    window.addEventListener(FINTRK_AUTOMATIONS_CHANGED, onChanged);
    return () => window.removeEventListener(FINTRK_AUTOMATIONS_CHANGED, onChanged);
  }, [load]);

  const toggle = useCallback(async (rule: Rule) => {
    const status = rule.status === "active" ? "paused" : "active";
    setBusyId(rule.id);
    try {
      const res = await fetch("/api/automations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ruleId: rule.id, status }),
      });
      if (res.ok) setRules((list) => (list ?? []).map((r) => (r.id === rule.id ? { ...r, status } : r)));
    } finally {
      setBusyId(null);
    }
  }, []);

  const remove = useCallback(async (rule: Rule) => {
    setBusyId(rule.id);
    try {
      const res = await fetch("/api/automations", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ruleId: rule.id }),
      });
      if (res.ok) setRules((list) => (list ?? []).filter((r) => r.id !== rule.id));
    } finally {
      setBusyId(null);
    }
  }, []);

  return (
    <motion.section
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.24 }}
      className="mt-6 overflow-hidden rounded-2xl border border-chart-border bg-chart-muted/50"
    >
      <div className="border-b border-chart-border px-5 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <Wand2 className="h-4 w-4 text-[#2CA2FF]" />
          Automations
        </h2>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          What FinTRK does on its own. You approved each one. Pause or remove any of them here.
        </p>
      </div>

      {rules === null ? (
        <div className="flex items-center justify-center gap-2 px-5 py-6 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[#AD74FF]" />
          Loading
        </div>
      ) : rules.length === 0 ? (
        <p className="px-5 py-6 text-center text-xs text-muted-foreground">
          None yet. Do the same thing twice, like deleting a fee or moving a merchant to another category, and FinTRK
          offers to do it for you.
        </p>
      ) : (
        <ul className="divide-y divide-white/10">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-center gap-3 px-5 py-2.5">
              <div className="min-w-0 flex-1">
                <p className={cn("truncate text-xs font-medium", rule.status === "paused" ? "text-muted-foreground" : "text-foreground")}>
                  {rule.summary}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {rule.status === "paused"
                    ? "Paused"
                    : rule.hits > 0
                      ? `Used ${rule.hits.toLocaleString("en-US")} ${rule.hits === 1 ? "time" : "times"}`
                      : "Not used yet"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void toggle(rule)}
                disabled={busyId === rule.id}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-chart-muted disabled:opacity-40"
              >
                {rule.status === "active" ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                {rule.status === "active" ? "Pause" : "Resume"}
              </button>
              <button
                type="button"
                onClick={() => void remove(rule)}
                disabled={busyId === rule.id}
                aria-label={`Remove automation: ${rule.summary}`}
                title="Remove"
                className="grid h-7 w-7 place-items-center rounded-md text-[#FF6F69] transition-colors hover:bg-[#FF6F69]/10 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </motion.section>
  );
}
