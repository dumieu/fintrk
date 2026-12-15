"use client";

import { ArrowUpRight, ChevronRight } from "lucide-react";
import { period } from "@/lib/edition/brief";
import type { Edition, Finding } from "@/lib/edition/types";
import { useEdition } from "./provider";

export const labels = {
  detective: "Behind the total", leak: "Worth checking", drift: "Habit shift",
  event: "Life event", priority: "Your priority", pace: "Month ahead",
};

export function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      {[0, 1, 2, 3].map(i => (
        <path key={i} d={`M3 ${10 + i * 3}Q10 ${11 + i * 2} 12 ${7 + i * 3}T21 ${4 + i * 3}`}
          stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity={1 - i * .19} />
      ))}
    </svg>
  );
}

export function EditionTrigger({ transactions }: { transactions: boolean }) {
  const { edition, eligible, open } = useEdition();
  if (!eligible) return null;
  const leak = transactions && edition?.findings.find(f => f.kind === "leak" && f.month === edition.month);
  return (
    <button type="button" title={leak ? leak.title : "Fin Monthly · Search with ⌘/Ctrl K"}
      aria-label={leak ? `Review monthly finding: ${leak.title}` : "Open Fin Monthly"}
      onClick={() => open(leak ? leak.id : "")}
      className="relative z-20 flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/[.065] px-2 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-500/15 dark:text-emerald-300">
      <Mark />
      {!transactions && <span className="hidden pr-1 xl:block">Monthly</span>}
      {leak && <span className="absolute right-0 top-0 size-2 rounded-full bg-amber-400" />}
    </button>
  );
}

export function leads(edition: Edition) {
  return edition.leads.map(id => edition.findings.find(f => f.id === id)).filter((f): f is Finding => !!f);
}

export function BriefStrip({ stacked = false }: { stacked?: boolean }) {
  const { edition, open } = useEdition();
  if (!edition) return null;
  const items = leads(edition);
  return (
    <section aria-label="Monthly briefing" className={stacked
      ? "flex flex-col gap-2 overflow-auto p-5"
      : "mx-2 mt-2 flex shrink-0 items-stretch rounded-2xl border border-chart-border bg-gradient-to-r from-emerald-500/[.09] via-chart-surface to-chart-surface"}>
      <button type="button" onClick={() => open()} className="flex shrink-0 items-center gap-2 p-3 text-left text-emerald-800 dark:text-emerald-300">
        <Mark />
        <span className="text-[11px] font-semibold leading-tight">
          Fin Monthly<span className="block text-[10px] font-normal text-muted-foreground">{period(edition.month)}</span>
        </span>
      </button>
      {items.map((f, i) => (
        <button key={f.id} type="button" onClick={() => open(f.id)}
          className={`group min-w-0 flex-1 items-center gap-2 p-3 text-left transition-colors hover:bg-emerald-500/[.055] ${
            stacked ? "flex rounded-xl border border-chart-border" : `border-l border-chart-border ${["flex", "hidden md:flex", "hidden lg:flex"][i]}`}`}>
          <span className="min-w-0 flex-1">
            <span className="block text-[9px] font-bold uppercase tracking-[.14em] text-muted-foreground">0{i+1} · {labels[f.kind]}</span>
            <span className={`mt-1 block text-xs font-semibold ${stacked ? "" : "truncate"}`}>{f.title}</span>
            {stacked && <span className="mt-1.5 block text-xs leading-relaxed text-muted-foreground">{f.detail}</span>}
          </span>
          <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-emerald-500" />
        </button>
      ))}
    </section>
  );
}

export function FocusCard({ kind = "detective" }: { kind?: Finding["kind"] }) {
  const { edition, open } = useEdition();
  const card = edition?.findings.find(f => f.kind === kind && (kind === "pace" || f.month === edition.month));
  if (!card || !edition) return null;
  return (
    <button type="button" onClick={() => open(card.id)}
      className="group w-full shrink-0 rounded-xl border border-emerald-500/20 bg-gradient-to-br from-emerald-500/[.1] to-transparent p-3 text-left hover:border-emerald-500/50">
      <span className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-emerald-800 dark:text-emerald-300">
        <Mark />{period(card.month)} · Monthly<ChevronRight className="ml-auto size-3.5" />
      </span>
      <span className="mt-1.5 block text-xs font-semibold">{edition.questions[card.id] ?? card.title}</span>
      <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">{kind === "pace" ? card.action : card.detail}</span>
    </button>
  );
}

export function EditionClue({ category, month, txn, currency }: {
  category?: string; month?: string; txn?: string; currency?: string;
}) {
  const { edition } = useEdition();
  if (!edition || (currency && edition.currency !== currency)) return null;
  const card = edition.findings.find(f => {
    if (txn) return f.ids.includes(txn);
    if (f.month !== (month ?? edition.month)) return false;
    return category ? f.category === category : f.kind === "detective" || f.kind === "pace";
  });
  const key = month ?? edition.month;
  const highlight = !card && !txn && category
    ? edition.history.find(h => h.month === key)?.highlights?.find(h => h.category === category)
    : null;
  if (!card && !highlight) return null;
  return (
    <div className="mt-2 rounded-lg bg-emerald-500/[.085] px-2.5 py-2 text-[11px] leading-snug text-foreground">
      <span className="font-semibold text-emerald-800 dark:text-emerald-300">{period(card?.month ?? key)} · </span>
      {card ? `${card.title}. ${card.detail}` : highlight?.text}
    </div>
  );
}
