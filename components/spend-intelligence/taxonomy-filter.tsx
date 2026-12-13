"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronRight, Search } from "lucide-react";
import { chartControlClass } from "@/lib/chart-ui";
import { FINTRK_TRANSACTIONS_CHANGED } from "@/lib/notify-transactions-changed";
import { useCategoryPalette } from "@/lib/user-categories-store";
import { cn } from "@/lib/utils";
import {
  categoryLeaves,
  checkState,
  EMPTY_TAXONOMY,
  selectedLeafKeys,
  subLeaves,
  taxonomyActive,
  taxonomySummary,
  toggleLeaves,
  type LeafRef,
  type TaxonomyCategory,
  type TaxonomyPick,
  type TaxonomySub,
  type TaxonomyTree,
} from "@/lib/analytics/taxonomy-filter";

function Mark({ state }: { state: "on" | "off" | "mixed" }) {
  return (
    <span
      className={cn(
        "grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[4px] border",
        state === "off" ? "border-foreground/25 bg-transparent" : "border-[#0BC18D] bg-[#0BC18D] text-[#06281c]",
      )}
      aria-hidden
    >
      {state === "on" ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : null}
      {state === "mixed" ? <span className="h-[2px] w-2 rounded-full bg-[#06281c]" /> : null}
    </span>
  );
}

function labelText(label: string): string {
  return label || "Unlabeled";
}

function matches(q: string, name: string): boolean {
  return name.toLowerCase().includes(q);
}

export function TaxonomyFilter({
  value,
  onChange,
}: {
  value: TaxonomyPick;
  onChange: (next: TaxonomyPick) => void;
}) {
  const palette = useCategoryPalette();
  const listId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [tree, setTree] = useState<TaxonomyTree | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [box, setBox] = useState<{ top: number; left: number; maxH: number } | null>(null);

  useEffect(() => {
    let cancel = false;
    const load = () => {
      fetch("/api/analytics/taxonomy", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((j: TaxonomyTree) => {
          if (cancel) return;
          setTree(Array.isArray(j.categories) ? j : { categories: [] });
          setFailed(false);
        })
        .catch(() => {
          if (!cancel) setFailed(true);
        });
    };
    load();
    window.addEventListener(FINTRK_TRANSACTIONS_CHANGED, load);
    return () => {
      cancel = true;
      window.removeEventListener(FINTRK_TRANSACTIONS_CHANGED, load);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const el = buttonRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = 300;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const below = window.innerHeight - rect.bottom - 10;
      const above = rect.top - 10;
      const openUp = below < 220 && above > below;
      const maxH = Math.max(180, Math.min(380, openUp ? above : below));
      const top = openUp ? Math.max(8, rect.top - maxH - 6) : rect.bottom + 6;
      setBox({ top, left, maxH });
    };
    place();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    const onPointer = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onPointer);
    const focus = window.setTimeout(() => searchRef.current?.focus(), 20);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onPointer);
      window.clearTimeout(focus);
    };
  }, [open]);

  const q = query.trim().toLowerCase();
  const selected = useMemo(() => (tree ? selectedLeafKeys(tree, value) : new Set<string>()), [tree, value]);
  const active = taxonomyActive(value);
  const summary = tree ? taxonomySummary(tree, value) : "Categories";

  const toggle = (leaves: LeafRef[]) => {
    if (!tree || leaves.length === 0) return;
    onChange(toggleLeaves(tree, value, leaves.map((leaf) => leaf.key)));
  };

  const shown = (cat: TaxonomyCategory) => {
    if (!q) return { cat: true, subs: cat.subs, labels: cat.labels, force: false };
    if (matches(q, cat.name)) return { cat: true, subs: cat.subs, labels: cat.labels, force: true };
    const subs = cat.subs.filter(
      (sub) => matches(q, sub.name) || sub.labels.some((label) => matches(q, labelText(label))),
    );
    const labels = cat.labels.filter((label) => matches(q, labelText(label)));
    return { cat: subs.length > 0 || labels.length > 0, subs, labels, force: true };
  };

  const isOpen = (key: string, force: boolean) => force || expanded.has(key);
  const flip = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const row = (
    key: string,
    depth: number,
    name: string,
    color: string | null,
    state: "on" | "off" | "mixed",
    leaves: LeafRef[],
    childKey: string | null,
    opened: boolean,
  ) => (
    <div key={key} className="flex items-center" style={{ paddingLeft: 2 + depth * 18 }}>
      {childKey ? (
        <button
          type="button"
          aria-label={opened ? `Collapse ${name}` : `Expand ${name}`}
          onClick={() => flip(childKey)}
          className="grid h-7 w-4 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
        >
          {opened ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </button>
      ) : (
        <span className="w-4 shrink-0" />
      )}
      <button
        type="button"
        aria-pressed={state === "on"}
        onClick={() => toggle(leaves)}
        className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-left hover:bg-chart-hover"
      >
        <Mark state={state} />
        {color ? <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} /> : null}
        <span className="truncate text-[11.5px] font-medium text-foreground/90">{name}</span>
      </button>
    </div>
  );

  const subRows = (cat: TaxonomyCategory, sub: TaxonomySub, force: boolean) => {
    const leaves = subLeaves(cat, sub);
    const key = `s:${sub.id}`;
    const visibleLabels = !q || matches(q, sub.name) || matches(q, cat.name)
      ? sub.labels
      : sub.labels.filter((label) => matches(q, labelText(label)));
    const canOpen = visibleLabels.length > 0;
    const opened = canOpen && isOpen(key, force && !!q);
    return (
      <div key={key}>
        {row(
          key,
          1,
          sub.name,
          palette.sub(cat.name, sub.name),
          checkState(leaves, selected),
          leaves,
          canOpen ? key : null,
          opened,
        )}
        {opened
          ? visibleLabels.map((label) => {
              const leaf = leaves.find((item) => item.label === label);
              return row(
                `${key}:${label}`,
                2,
                labelText(label),
                null,
                leaf && selected.has(leaf.key) ? "on" : "off",
                leaf ? [leaf] : [],
                null,
                false,
              );
            })
          : null}
      </div>
    );
  };

  const panel =
    open && box
      ? createPortal(
          <div
            ref={panelRef}
            id={listId}
            role="dialog"
            aria-label="Filter by category, subcategory, or label"
            className="fixed z-[80] flex w-[300px] flex-col overflow-hidden rounded-xl border border-chart-border bg-chart-surface text-foreground shadow-[var(--chart-tooltip-shadow)]"
            style={{ top: box.top, left: box.left, maxHeight: box.maxH }}
          >
            <div className="shrink-0 p-1.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search categories, subcategories, labels"
                  aria-label="Search categories, subcategories, labels"
                  className="h-7 w-full rounded-md border border-chart-border bg-chart-muted pl-7 pr-2 text-[11px] text-foreground outline-none placeholder:text-muted-foreground focus:border-[#0BC18D]/50"
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-1">
              {failed ? (
                <p className="px-2 py-3 text-[11px] text-muted-foreground">Could not load categories.</p>
              ) : !tree ? (
                <p className="px-2 py-3 text-[11px] text-muted-foreground">Loading…</p>
              ) : (
                tree.categories.map((cat) => {
                  const view = shown(cat);
                  if (!view.cat) return null;
                  const leaves = categoryLeaves(cat);
                  const key = `c:${cat.id}`;
                  const canOpen = view.subs.length > 0 || view.labels.length > 0;
                  const opened = canOpen && isOpen(key, view.force && !!q);
                  return (
                    <div key={key}>
                      {row(
                        key,
                        0,
                        cat.name,
                        palette.category(cat.name),
                        checkState(leaves, selected),
                        leaves,
                        canOpen ? key : null,
                        opened,
                      )}
                      {opened ? (
                        <>
                          {view.subs.map((sub) => subRows(cat, sub, view.force))}
                          {view.labels.map((label) => {
                            const leaf = leaves.find((item) => item.subId == null && item.label === label);
                            return row(
                              `${key}:${label}`,
                              1,
                              labelText(label),
                              null,
                              leaf && selected.has(leaf.key) ? "on" : "off",
                              leaf ? [leaf] : [],
                              null,
                              false,
                            );
                          })}
                        </>
                      ) : null}
                    </div>
                  );
                })
              )}
              {tree && q && tree.categories.every((cat) => !shown(cat).cat) ? (
                <p className="px-2 py-3 text-[11px] text-muted-foreground">No matches.</p>
              ) : null}
            </div>
            {active ? (
              <div className="flex shrink-0 justify-end border-t border-chart-border px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => onChange(EMPTY_TAXONOMY)}
                  className="rounded-md px-2 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-chart-hover hover:text-foreground"
                >
                  Clear
                </button>
              </div>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title="Filter by category, subcategory, or label"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 px-2 text-[11px] font-semibold leading-none",
          chartControlClass,
          active && "border-[#0BC18D]/40 text-foreground ring-[#0BC18D]/15",
          open && "text-foreground",
        )}
      >
        <span className="max-w-[9.5rem] truncate">{summary}</span>
        <ChevronDown className={cn("h-3 w-3 shrink-0 opacity-60 transition-transform", open && "rotate-180")} />
      </button>
      {panel}
    </>
  );
}
