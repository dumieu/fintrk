"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Crosshair, ReceiptText, X } from "lucide-react";
import Link from "next/link";
import { money, period } from "@/lib/edition/brief";
import type { Edition, Evidence, Finding, Priority } from "@/lib/edition/types";
import { editionRequest, useEdition } from "./provider";
import { EditionSearch } from "./search";
import { labels, leads, Mark } from "./surfaces";
import styles from "./reader.module.css";

function History({ edition, month, select }: { edition: Edition; month: string; select: (key: string) => void }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [exclude, setExclude] = useState(false);
  const active = edition.history.find(h => h.month === (hovered ?? month)) ?? edition.history.at(-1)!;
  const peak = Math.max(1, ...edition.history.map(h => Math.abs(h.spend ?? 0)));
  const fmt = (n: number) => money(n, edition.currency);
  const selected = edition.history.find(h => h.month === month)!;
  const prior = edition.history[edition.history.indexOf(selected) - 1]?.spend;
  const removed = exclude ? selected.largest?.amount ?? 0 : 0;
  const preview = (selected.spend ?? 0) - removed;
  const value = active === selected ? preview : active.spend ?? 0;
  return (
    <div className={styles.history}>
      <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-white/75">
        <span>{period(active.month)} · {active === selected && exclude ? "Preview" : "Spend"}</span>
        <span className="font-mono text-[10px] uppercase tracking-widest">{edition.currency}</span>
      </div>
      <div className="mt-1 truncate text-[clamp(1.65rem,3vw,2.25rem)] font-semibold tracking-[-.05em] tabular-nums">
        {fmt(value)}
      </div>
      <div className="mt-0.5 min-h-5 text-xs text-white/75">
        {active.month === edition.month && edition.income != null
          ? `Income ${fmt(edition.income)} · Net ${fmt(edition.income - value)}`
          : "Recorded spend after refunds"}
      </div>
      <div className={styles.bars} onPointerLeave={() => setHovered(null)} onBlur={() => setHovered(null)}>
        {edition.history.map(h => (
          <button key={h.month} type="button" disabled={h.spend === null}
            aria-label={`${period(h.month)}: ${h.spend === null ? "No rows" : fmt(h.spend)}`}
            aria-pressed={h.month === month} data-lit={active.month === h.month}
            onFocus={() => setHovered(h.month)} onPointerEnter={() => setHovered(h.month)}
            onClick={() => select(h.month)}>
            <span style={{ height: `${Math.max(2, Math.abs(h === selected ? preview : h.spend ?? 0) / peak * 100)}%` }} />
            <small>{period(h.month)[0]}</small>
          </button>
        ))}
      </div>
      <div className="mt-8 flex justify-between text-[10px] text-white/65">
        <span>{period(edition.history[0].month)}</span>
        <span>Pick a month</span>
        <span>{period(edition.month)}</span>
      </div>
      {selected.largest && (
        <button type="button" onClick={() => setExclude(v => !v)} aria-pressed={exclude}
          className="mt-4 flex w-full items-center gap-3 border-t border-white/15 pt-3 text-left text-xs">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">Without {selected.largest.name}</span>
            <span className="mt-1 block text-[11px] text-teal-100/85" aria-live="polite">
              {!exclude ? `Exclude one non-recurring charge · ${fmt(selected.largest.amount)}`
                : prior != null && Math.abs(preview - prior) < .5 ? "In line with the prior month"
                : prior != null ? `${fmt(Math.abs(preview - prior))} ${preview > prior ? "above" : "below"} the prior month`
                  : "Preview only · Ledger unchanged"}
            </span>
          </span>
          <span className={`flex w-8 shrink-0 rounded-full p-1 ${exclude ? "justify-end bg-teal-300" : "bg-white/25"}`}>
            <span className={`size-3 rounded-full ${exclude ? "bg-teal-950" : "bg-white"}`} />
          </span>
        </button>
      )}
    </div>
  );
}

function EvidenceList({ card, edition }: { card: Finding; edition: Edition }) {
  const [rows, setRows] = useState<Evidence[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    editionRequest<Evidence[]>({ action: "evidence", created: edition.created, id: card.id }, controller.signal)
      .then(setRows).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [card.id, edition.created]);
  if (failed) return <p role="alert" className="mt-3 text-xs">Could not load the supporting charges.</p>;
  if (!rows) return <p role="status" className="mt-3 text-xs">Checking the ledger…</p>;
  return (
    <div className="mt-3">
      <p className="mb-2 text-[11px] leading-relaxed text-muted-foreground">
        {rows.length ? "Selected supporting transactions, largest first. These are current ledger entries, not a subtotal." : "These entries are no longer in the visible ledger."}
      </p>
      <ul className="scrollbar-slim max-h-56 overflow-auto overscroll-contain">
        {rows.map(r => (
          <li key={r.id} className="flex items-center justify-between gap-2 border-t border-chart-border py-2 text-xs">
            <div className="min-w-0">
              <p className="truncate font-medium" title={r.merchant}>{r.merchant}</p>
              <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{r.date} · {r.category}</p>
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums">
              {new Intl.NumberFormat("en-US", { style: "currency", currency: edition.currency }).format(-r.amount)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Story({ card, edition, expanded, toggle }: {
  card: Finding; edition: Edition; expanded: boolean; toggle: () => void;
}) {
  const [showRows, setShowRows] = useState(false);
  const question = edition.questions[card.id];
  const peak = Math.max(...card.series.map(Math.abs), 1);
  return (
    <article className={styles.story} data-expanded={expanded}>
      <button className="flex w-full items-start gap-3 py-4 text-left" aria-expanded={expanded} onClick={toggle}>
        <span className="min-w-0 flex-1">
          <span className={styles.label}>{labels[card.kind]} · {period(card.month)}</span>
          <span className="mt-1.5 block text-balance text-[16px] font-semibold leading-snug tracking-[-.025em]">{card.title}</span>
        </span>
        {card.series.length > 1 && (
          <span aria-hidden className="mt-2 hidden h-7 w-14 shrink-0 items-end gap-[2px] sm:flex">
            {card.series.slice(-12).map((n, i) => (
              <span key={i} className="flex-1 rounded-sm bg-teal-500/40 last:bg-teal-500" style={{ height: `${Math.max(4, Math.abs(n) / peak * 100)}%` }} />
            ))}
          </span>
        )}
        <ChevronDown className={`mt-3 size-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`} />
      </button>
      {expanded && (
        <div className={styles.reveal}>
          {question && <p className="mb-1 text-[13px] font-semibold text-teal-800 dark:text-teal-300">{question}</p>}
          <p className="text-[13px] leading-relaxed text-foreground/80">{card.detail}</p>
          <div className="mt-3 flex items-start gap-2 rounded-xl bg-teal-500/[.075] px-3 py-2.5 text-xs font-medium leading-relaxed">
            <Crosshair className="mt-0.5 size-4 shrink-0 text-teal-700 dark:text-teal-300" />{card.action}
          </div>
          {card.ids.length > 0 && (
            <button onClick={() => setShowRows(v => !v)} aria-expanded={showRows}
              className="mt-3 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground">
              <ReceiptText className="size-3.5" />{showRows ? "Hide" : "See"} supporting transactions
            </button>
          )}
          {showRows && <EvidenceList card={card} edition={edition} />}
        </div>
      )}
    </article>
  );
}

function PriorityEditor({ edition, onPriority }: { edition: Edition; onPriority: (p: Priority | null) => void }) {
  const { priority } = useEdition();
  const [editing, edit] = useState(false);
  const [name, setName] = useState(edition.categories.find(c => c.name === priority?.category)?.name ?? edition.categories[0]?.name);
  const [target, setTarget] = useState(priority?.target.toString() ?? "");
  const [status, setStatus] = useState<"saving" | "error" | "idle">("idle");
  const category = edition.categories.find(c => c.name === name);
  async function save(clear: boolean) {
    setStatus("saving");
    try {
      const result = await editionRequest<{ priority: Priority | null }>({
        action: "priority", created: edition.created, category: clear ? null : name, target: Number(target),
      });
      onPriority(result.priority);
      setStatus("idle");
      edit(false);
      if (clear) setTarget("");
    } catch { setStatus("error"); }
  }
  if (!category && !priority) return null;
  return (
    <div className="rounded-2xl border border-chart-border p-4 text-xs leading-relaxed">
      <h3 className={styles.label}>Remember for next month</h3>
      {!editing ? (
        <>
          <p className="mt-2">{priority
            ? `${priority.category} · ${money(priority.target, priority.currency)} monthly limit. Tracking from ${period(priority.month)}.`
            : "Choose a category and a limit. Your next edition will compare it with this month."}</p>
          <div className="mt-2 flex gap-3 font-semibold text-teal-800 dark:text-teal-300">
            {category && <button onClick={() => edit(true)}>{priority ? "Change priority" : "Set a priority"}</button>}
            {priority && <button disabled={status === "saving"} onClick={() => save(true)}>Forget</button>}
          </div>
        </>
      ) : category && (
        <form className="mt-2 space-y-2" onSubmit={e => { e.preventDefault(); void save(false); }}>
          <select aria-label="Category to track" className={styles.field} value={name}
            onChange={e => { setName(e.target.value); setTarget(""); }}>
            {edition.categories.map(c => <option key={c.name}>{c.name}</option>)}
          </select>
          <p className="text-muted-foreground">{period(edition.month)}: {money(category.amount, edition.currency)}</p>
          <input aria-label={`Monthly limit in ${edition.currency}`} placeholder={`Monthly limit · ${edition.currency}`}
            type="number" required min="0.01" max="1000000000000" step="0.01" value={target} onChange={e => setTarget(e.target.value)} className={styles.field} />
          <div className="flex gap-3 font-medium">
            <button type="submit" disabled={status === "saving"} className="flex items-center gap-1 text-teal-800 dark:text-teal-300"><Check className="size-4" />Remember</button>
            <button type="button" onClick={() => edit(false)}>Cancel</button>
          </div>
        </form>
      )}
      {status === "error" && <p role="alert">Could not save. Reopen the briefing and try again.</p>}
    </div>
  );
}

export default function Reader({ edition, selection, close, onPriority }: {
  edition: Edition | null; selection: string; close: () => void; onPriority: (p: Priority | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [month, setMonth] = useState(edition?.month ?? "");
  const [expanded, setExpanded] = useState<string | null>(selection && selection !== "search" ? selection : edition?.leads[0] ?? null);
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    if (selection === "search") el.querySelector<HTMLInputElement>("[role=search] input")?.focus();
    return () => el.close();
  }, [selection]);
  const stories = edition?.findings.filter(f => f.month === month || (f.kind === "pace" && month === edition.month)) ?? [];
  const first = stories.find(f => f.id === selection);
  const ordered = [...new Set([...(first ? [first] : []), ...(edition && month === edition.month ? leads(edition) : []), ...stories])];
  return (
    <dialog ref={dialog} aria-labelledby="monthly-title" className={styles.reader}
      onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="flex max-h-[min(90dvh,840px)] flex-col">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-chart-border px-5 py-4 sm:px-7">
          <div className="flex items-center gap-2">
            <span className="text-teal-700 dark:text-teal-300"><Mark /></span>
            <h2 id="monthly-title" className="text-lg font-semibold tracking-[-.04em]">Fin Monthly</h2>
          </div>
          {edition && <span className="ml-auto hidden text-xs text-muted-foreground sm:block">
            Snapshot · {new Date(edition.created).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" })}
          </span>}
          <button onClick={close} aria-label="Close briefing" className="ml-2 rounded-full bg-chart-muted p-2 hover:bg-chart-hover"><X className="size-4" /></button>
        </header>
        {!edition ? (
          <div className="space-y-5 overflow-auto p-6">
            <EditionSearch onNavigate={close} />
            <p className="text-sm text-muted-foreground">No briefing is available. Monthly comparisons need spending from a past month.</p>
            <Link href="/dashboard/upload" onClick={close} className="block text-sm font-medium text-teal-700 dark:text-teal-300">Upload statements</Link>
          </div>
        ) : <div className={styles.layout}>
          <aside className={styles.side}>
            <History key={month} edition={edition} month={month} select={key => {
              setMonth(key);
              setExpanded(key === edition.month ? edition.leads[0] : edition.findings.find(f => f.month === key)?.id ?? null);
              main.current?.scrollTo({ top: 0 });
            }} />
            <PriorityEditor edition={edition} onPriority={onPriority} />
            <Link href="/dashboard/net-worth" onClick={close} className="flex items-center justify-between gap-2 px-1 text-xs font-medium text-muted-foreground hover:text-foreground">
              Try a scenario in Net Worth Atlas <ArrowUpRight className="size-4" />
            </Link>
          </aside>
          <div ref={main} className={styles.main}>
            <EditionSearch onNavigate={close} />
            <div className="mb-1 mt-7 flex items-center justify-between gap-2">
              <h3 className="text-xl font-semibold tracking-[-.04em]">{month === edition.month ? "What deserves attention" : period(month)}</h3>
              {month !== edition.month && <button className="text-xs font-medium text-teal-700 dark:text-teal-300" onClick={() => { setMonth(edition.month); setExpanded(edition.leads[0]); }}>Latest</button>}
            </div>
            {!ordered.length && <p className="py-4 text-sm text-muted-foreground">No standout changes in the recorded transactions for this period.</p>}
            {ordered.map(card => <Story key={card.id} card={card} edition={edition} expanded={expanded === card.id}
              toggle={() => setExpanded(expanded === card.id ? null : card.id)} />)}
            <p className="mt-5 text-[11px] leading-relaxed text-muted-foreground">Based on imported {edition.currency} transactions as of {new Date(edition.created).toISOString().slice(0, 10)}. Missing statements can change comparisons. This briefing updates at most once a month.</p>
          </div>
        </div>}
      </div>
    </dialog>
  );
}
