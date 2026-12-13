"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, CornerDownLeft, Lock, Pencil, Plus, Search, Settings2, Trash2, X } from "lucide-react";
import { TransactionCategoryIcon } from "@/components/transaction-category-icon";
import { CategoryTableManager } from "@/components/category-table-manager";
import { FLOW_COLORS, type FlowType } from "@/lib/default-categories";
import { isImmutableCategoryName } from "@/lib/reserved-user-categories";
import { useEscapeLayer } from "@/lib/use-escape-layer";
import {
  createUserCategory,
  deleteUserCategory,
  isLockedCategory,
  notifyCategoriesSynced,
  renameUserCategory,
  setUserCategories,
  useUserCategories,
  type UserCategory,
} from "@/lib/user-categories-store";
import { cn } from "@/lib/utils";

export const FLOATING_EDITOR_Z = 2147483646;

const PANEL_WIDTH = 476;
const PANEL_HEIGHT = 432;
const RECENT_KEY = "fintrk:recent-category-ids";
const RECENT_MAX = 5;

const FLOW_ORDER: FlowType[] = ["outflow", "inflow", "savings", "misc"];
const FLOW_TITLE: Record<FlowType, string> = {
  outflow: "Outflow",
  inflow: "Inflow",
  savings: "Savings",
  misc: "Misc",
};
const NEW_FLOWS: Exclude<FlowType, "misc">[] = ["outflow", "inflow", "savings"];

function readRecents(): number[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
}

function pushRecent(id: number) {
  if (id < 0) return;
  try {
    const next = [id, ...readRecents().filter((n) => n !== id)].slice(0, RECENT_MAX);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* storage can be unavailable */
  }
}

type Editing =
  | { kind: "rename"; id: number }
  | { kind: "addSub"; parentId: number }
  | { kind: "addCat" }
  | { kind: "delete"; id: number; label: string; isCategory: boolean }
  | null;

interface SearchHit {
  key: string;
  id: number;
  categoryName: string;
  subcategoryName: string | null;
  /** A category with subcategories opens instead of being picked. */
  opens: boolean;
}

type ResultRow =
  | { kind: "hit"; hit: SearchHit }
  | { kind: "createSub"; parent: UserCategory }
  | { kind: "createCat" };

function Highlight({ text, query }: { text: string; query: string }) {
  const i = query ? text.toLowerCase().indexOf(query) : -1;
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded-[3px] bg-[#0BC18D]/25 px-px text-inherit">{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  );
}

function InlineNameInput({
  initial,
  placeholder,
  onSubmit,
  onCancel,
  color,
}: {
  initial: string;
  placeholder: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
  color: string;
}) {
  const [draft, setDraft] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const submit = () => {
    const value = draft.trim();
    if (value) onSubmit(value);
    else onCancel();
  };
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <input
        ref={ref}
        value={draft}
        maxLength={128}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            submit();
          }
        }}
        className="h-7 min-w-0 flex-1 rounded-md bg-chart-muted px-2 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/60"
        style={{ boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${color} 60%, transparent)` }}
      />
      <button
        type="button"
        onClick={submit}
        className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md bg-[#0BC18D] px-2.5 text-[10px] font-semibold text-[#04281c] transition-colors hover:bg-[#14d9a0]"
      >
        Save
      </button>
      <button
        type="button"
        onClick={onCancel}
        aria-label="Cancel"
        className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export interface CategoryPickerProps {
  /** The field the menu opens from. */
  anchor: HTMLElement | null;
  /** The id currently on the transaction (a subcategory id or a top-level id). */
  currentCategoryId: number | null;
  onPick: (id: number, categoryName: string, subcategoryName: string | null) => void;
  onClose: () => void;
  /** Opens the full category manager. The picker closes first. */
  onManage: () => void;
  /** Controls shown under the search box (for example "Apply to" and Save). */
  header?: ReactNode;
}

/**
 * Category menu for a transaction: browse by color, search, pick with the
 * keyboard, and add, rename or delete categories without leaving the table.
 */
export function CategoryPicker({ anchor, currentCategoryId, onPick, onClose, onManage, header }: CategoryPickerProps) {
  const { categories, palette, loaded } = useUserCategories();
  const [query, setQuery] = useState("");
  const [activeCatId, setActiveCatId] = useState<number | null>(null);
  const [zone, setZone] = useState<"rail" | "subs">("rail");
  const [subIndex, setSubIndex] = useState(0);
  const [resultIndex, setResultIndex] = useState(0);
  const [editing, setEditing] = useState<Editing>(null);
  const [newFlow, setNewFlow] = useState<Exclude<FlowType, "misc">>("outflow");
  const [newCatSeed, setNewCatSeed] = useState("");
  const [recents] = useState<number[]>(() => (typeof window === "undefined" ? [] : readRecents()));
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();

  const grouped = useMemo(() => {
    const out: { flow: FlowType; items: UserCategory[] }[] = [];
    for (const flow of FLOW_ORDER) {
      const items = categories.filter((c) => (c.flowType ?? "outflow") === flow);
      if (items.length > 0) out.push({ flow, items });
    }
    return out;
  }, [categories]);
  const railOrder = useMemo(() => grouped.flatMap((g) => g.items), [grouped]);

  const currentParent = useMemo(
    () =>
      categories.find((c) => c.id === currentCategoryId || c.subcategories.some((s) => s.id === currentCategoryId)) ??
      null,
    [categories, currentCategoryId],
  );
  const activeCat = useMemo(
    () => railOrder.find((c) => c.id === activeCatId) ?? currentParent ?? railOrder[0] ?? null,
    [railOrder, activeCatId, currentParent],
  );

  useEffect(() => {
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const position = useCallback(() => {
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(PANEL_WIDTH, window.innerWidth - margin * 2);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    const below = window.innerHeight - rect.bottom - margin - 6;
    const above = rect.top - margin - 6;
    if (below >= Math.min(PANEL_HEIGHT, 320) || below >= above) {
      setPlace({ left, top: rect.bottom + 6, maxHeight: Math.max(220, Math.min(PANEL_HEIGHT, below)) });
    } else {
      setPlace({
        left,
        bottom: window.innerHeight - rect.top + 6,
        maxHeight: Math.max(220, Math.min(PANEL_HEIGHT, above)),
      });
    }
  }, [anchor]);

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(position);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [position]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [anchor, onClose]);

  /** Escape steps out of an edit first, then clears the search, then closes the menu. */
  useEscapeLayer(true, () => {
    if (editing) {
      setEditing(null);
      requestAnimationFrame(() => searchRef.current?.focus());
    } else if (query) setQuery("");
    else onClose();
  });

  const pick = useCallback(
    (id: number, categoryName: string, subcategoryName: string | null) => {
      pushRecent(id);
      onPick(id, categoryName, subcategoryName);
    },
    [onPick],
  );

  const results = useMemo<ResultRow[]>(() => {
    if (!q) return [];
    const hits: SearchHit[] = [];
    for (const cat of railOrder) {
      const catMatch = cat.name.toLowerCase().includes(q);
      if (catMatch) {
        hits.push({
          key: `c${cat.id}`,
          id: cat.id,
          categoryName: cat.name,
          subcategoryName: null,
          opens: cat.subcategories.length > 0,
        });
      }
      for (const sub of cat.subcategories) {
        if (catMatch || sub.name.toLowerCase().includes(q)) {
          hits.push({ key: `s${sub.id}`, id: sub.id, categoryName: cat.name, subcategoryName: sub.name, opens: false });
        }
      }
    }
    // Names that start with the query first, then subcategory matches before whole categories.
    const rank = (h: SearchHit) => {
      const name = (h.subcategoryName ?? h.categoryName).toLowerCase();
      return (name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2) + (h.opens ? 0.5 : 0);
    };
    hits.sort((a, b) => rank(a) - rank(b));
    const rows: ResultRow[] = hits.slice(0, 40).map((hit) => ({ kind: "hit", hit }));
    const exact = hits.some((h) => (h.subcategoryName ?? h.categoryName).toLowerCase() === q);
    if (!exact) {
      if (activeCat && !isLockedCategory(activeCat)) rows.push({ kind: "createSub", parent: activeCat });
      if (!isImmutableCategoryName(q)) rows.push({ kind: "createCat" });
    }
    return rows;
  }, [q, railOrder, activeCat]);

  const openCategory = useCallback((id: number) => {
    setQuery("");
    setActiveCatId(id);
    setZone("subs");
    setSubIndex(0);
    setEditing(null);
  }, []);

  const createSub = useCallback(
    async (parent: UserCategory, name: string) => {
      setEditing(null);
      const id = await createUserCategory({ name, parentId: parent.id });
      if (id != null) pick(id, parent.name, name.trim());
    },
    [pick],
  );

  const createCat = useCallback(async (name: string, flow: Exclude<FlowType, "misc">) => {
    if (isImmutableCategoryName(name)) return;
    setEditing(null);
    setQuery("");
    const id = await createUserCategory({ name, flowType: flow });
    if (id != null) {
      setActiveCatId(id);
      setZone("subs");
      setEditing({ kind: "addSub", parentId: id });
    }
  }, []);

  const activateResult = useCallback(
    (row: ResultRow | undefined) => {
      if (!row) return;
      if (row.kind === "hit") {
        if (row.hit.opens) openCategory(row.hit.id);
        else pick(row.hit.id, row.hit.categoryName, row.hit.subcategoryName);
      } else if (row.kind === "createSub") {
        void createSub(row.parent, query.trim());
      } else {
        setNewCatSeed(query.trim());
        setQuery("");
        setEditing({ kind: "addCat" });
      }
    },
    [createSub, openCategory, pick, query],
  );

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (q) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setResultIndex((i) => Math.min(results.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setResultIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        activateResult(results[resultIndex]);
      }
      return;
    }
    if (!activeCat) return;
    const railIndex = railOrder.findIndex((c) => c.id === activeCat.id);
    const subs = activeCat.subcategories;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (zone === "rail") setActiveCatId(railOrder[Math.min(railOrder.length - 1, railIndex + 1)].id);
      else setSubIndex((i) => Math.min(Math.max(0, subs.length - 1), i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (zone === "rail") setActiveCatId(railOrder[Math.max(0, railIndex - 1)].id);
      else setSubIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "ArrowRight" && zone === "rail" && e.currentTarget.selectionStart === e.currentTarget.value.length) {
      e.preventDefault();
      setZone("subs");
      setSubIndex(Math.max(0, subs.findIndex((s) => s.id === currentCategoryId)));
    } else if (e.key === "ArrowLeft" && zone === "subs") {
      e.preventDefault();
      setZone("rail");
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (zone === "rail") {
        if (subs.length === 0) pick(activeCat.id, activeCat.name, null);
        else {
          setZone("subs");
          setSubIndex(Math.max(0, subs.findIndex((s) => s.id === currentCategoryId)));
        }
      } else if (subs[subIndex]) {
        pick(subs[subIndex].id, activeCat.name, subs[subIndex].name);
      }
    }
  };

  /** Keep the keyboard target in view. */
  useEffect(() => {
    panelRef.current?.querySelector('[data-kb-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeCatId, subIndex, zone, resultIndex, q]);

  const recentItems = useMemo(() => {
    const out: { id: number; categoryName: string; subcategoryName: string | null }[] = [];
    for (const id of recents) {
      for (const cat of categories) {
        if (cat.id === id && cat.subcategories.length === 0) out.push({ id, categoryName: cat.name, subcategoryName: null });
        const sub = cat.subcategories.find((s) => s.id === id);
        if (sub) out.push({ id, categoryName: cat.name, subcategoryName: sub.name });
      }
    }
    return out.filter((r) => r.id !== currentCategoryId).slice(0, 4);
  }, [recents, categories, currentCategoryId]);

  if (typeof document === "undefined" || !place) return null;

  const activeColor = activeCat ? palette.category(activeCat.name) : "#808080";
  const activeLocked = isLockedCategory(activeCat);
  const nameSealed = activeCat != null && isImmutableCategoryName(activeCat.name);

  const subsPane = () => {
    if (editing?.kind === "addCat") {
      return (
        <div className="flex h-full flex-col gap-3 p-3">
          <div>
            <p className="text-[12px] font-semibold text-foreground">New category</p>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
              It gets its own color, and every subcategory a nuance of it.
            </p>
          </div>
          <div className="flex flex-wrap gap-1">
            {NEW_FLOWS.map((flow) => (
              <button
                key={flow}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setNewFlow(flow)}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[10px] font-medium transition-colors",
                  newFlow === flow
                    ? "border-transparent text-foreground"
                    : "border-chart-border text-muted-foreground hover:text-foreground",
                )}
                style={
                  newFlow === flow
                    ? { background: `color-mix(in oklab, ${FLOW_COLORS[flow]} 22%, transparent)`, boxShadow: `inset 0 0 0 1px ${FLOW_COLORS[flow]}` }
                    : undefined
                }
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: FLOW_COLORS[flow] }} />
                {FLOW_TITLE[flow]}
              </button>
            ))}
          </div>
          <InlineNameInput
            initial={newCatSeed}
            placeholder="Category name"
            color={FLOW_COLORS[newFlow]}
            onSubmit={(name) => void createCat(name, newFlow)}
            onCancel={() => setEditing(null)}
          />
        </div>
      );
    }
    if (!activeCat) {
      return (
        <p className="p-4 text-center text-[11px] text-muted-foreground">
          {loaded ? "No categories yet. Add your first one." : "Loading categories…"}
        </p>
      );
    }
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 px-3 pb-1.5 pt-2.5">
          {editing?.kind === "rename" && editing.id === activeCat.id ? (
            <InlineNameInput
              initial={activeCat.name}
              placeholder="Category name"
              color={activeColor}
              onSubmit={(name) => {
                setEditing(null);
                void renameUserCategory(activeCat.id, name);
              }}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <>
              <TransactionCategoryIcon categoryName={activeCat.name} subcategoryName={null} size="sm" color={activeColor} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-semibold leading-tight text-foreground">{activeCat.name}</p>
                <p className="text-[10px] leading-tight text-muted-foreground">
                  {FLOW_TITLE[activeCat.flowType ?? "outflow"]} · {activeCat.subcategories.length}{" "}
                  {activeCat.subcategories.length === 1 ? "subcategory" : "subcategories"}
                </p>
              </div>
              {activeLocked || nameSealed ? (
                <span
                  className="inline-flex items-center gap-1 text-[9.5px] text-muted-foreground/70"
                  title={activeLocked ? "Built-in category" : "This category can't be renamed or deleted"}
                >
                  <Lock className="h-3 w-3" /> {activeLocked ? "Built in" : "Locked"}
                </span>
              ) : (
                <div className="flex shrink-0 items-center">
                  <button
                    type="button"
                    title="Rename category"
                    aria-label={`Rename ${activeCat.name}`}
                    onClick={() => setEditing({ kind: "rename", id: activeCat.id })}
                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-chart-hover hover:text-foreground"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="Delete category"
                    aria-label={`Delete ${activeCat.name}`}
                    onClick={() => setEditing({ kind: "delete", id: activeCat.id, label: activeCat.name, isCategory: true })}
                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-red-500/15 hover:text-red-400"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {editing?.kind === "delete" ? (
          <div className="mx-3 mb-2 rounded-lg border border-red-500/30 bg-red-500/[0.08] p-2.5">
            <p className="text-[11px] leading-snug text-foreground">
              Delete <span className="font-semibold">{editing.label}</span>
              {editing.isCategory ? " and its subcategories" : ""}? Its transactions become uncategorized.
            </p>
            <div className="mt-2 flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="h-6 cursor-pointer rounded-md px-2.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
              >
                Keep
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = editing.id;
                  setEditing(null);
                  void deleteUserCategory(id);
                }}
                className="h-6 cursor-pointer rounded-md bg-red-600 px-2.5 text-[10px] font-semibold text-white transition-colors hover:bg-red-500"
              >
                Delete
              </button>
            </div>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1.5">
          {activeCat.subcategories.length === 0 ? (
            <button
              type="button"
              onClick={() => pick(activeCat.id, activeCat.name, null)}
              data-kb-active={zone === "subs"}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-chart-hover",
                currentCategoryId === activeCat.id && "bg-chart-muted",
              )}
            >
              <span className="cat-swatch h-2.5 w-2.5 shrink-0 rounded-[4px]" style={{ "--cc": activeColor } as CSSProperties} />
              <span className="min-w-0 flex-1 truncate text-foreground">Use {activeCat.name}</span>
              {currentCategoryId === activeCat.id ? <Check className="h-3.5 w-3.5 text-[#0BC18D]" /> : null}
            </button>
          ) : (
            activeCat.subcategories.map((sub, i) => {
              const color = palette.sub(activeCat.name, sub.name);
              const isCurrent = currentCategoryId === sub.id;
              const kb = zone === "subs" && subIndex === i;
              if (editing?.kind === "rename" && editing.id === sub.id) {
                return (
                  <div key={sub.id} className="px-1 py-0.5">
                    <InlineNameInput
                      initial={sub.name}
                      placeholder="Subcategory name"
                      color={color}
                      onSubmit={(name) => {
                        setEditing(null);
                        void renameUserCategory(sub.id, name);
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  </div>
                );
              }
              return (
                <div
                  key={sub.id}
                  data-kb-active={kb}
                  className={cn(
                    "group/sub flex items-center rounded-lg transition-colors",
                    kb ? "bg-chart-hover" : isCurrent ? "bg-chart-muted" : "hover:bg-chart-hover",
                  )}
                  style={{ "--cc": color } as CSSProperties}
                >
                  <button
                    type="button"
                    onClick={() => pick(sub.id, activeCat.name, sub.name)}
                    onMouseEnter={() => {
                      setZone("subs");
                      setSubIndex(i);
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-[12px]"
                  >
                    <span className="cat-swatch h-2.5 w-2.5 shrink-0 rounded-[4px]" />
                    <span className={cn("min-w-0 flex-1 truncate", isCurrent ? "font-semibold text-foreground" : "text-foreground/90")}>
                      {sub.name}
                    </span>
                    {isCurrent ? <Check className="h-3.5 w-3.5 shrink-0 text-[#0BC18D]" aria-label="Current" /> : null}
                  </button>
                  {activeLocked ? null : (
                    <div className="flex shrink-0 items-center pr-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/sub:opacity-100">
                      <button
                        type="button"
                        title="Rename"
                        aria-label={`Rename ${sub.name}`}
                        onClick={() => setEditing({ kind: "rename", id: sub.id })}
                        className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-muted-foreground/70 hover:bg-foreground/10 hover:text-foreground"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Delete"
                        aria-label={`Delete ${sub.name}`}
                        onClick={() => setEditing({ kind: "delete", id: sub.id, label: sub.name, isCategory: false })}
                        className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-muted-foreground/70 hover:bg-red-500/15 hover:text-red-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}

          {activeLocked ? null : editing?.kind === "addSub" && editing.parentId === activeCat.id ? (
            <div className="px-1 pt-1">
              <InlineNameInput
                initial=""
                placeholder={`New subcategory in ${activeCat.name}`}
                color={activeColor}
                onSubmit={(name) => void createSub(activeCat, name)}
                onCancel={() => setEditing(null)}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setEditing({ kind: "addSub", parentId: activeCat.id })}
              className="mt-0.5 flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
            >
              <span className="inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                <Plus className="h-3 w-3" />
              </span>
              Add subcategory
            </button>
          )}
        </div>
      </div>
    );
  };

  return createPortal(
    <div
      ref={panelRef}
      data-category-editor-floating
      role="dialog"
      aria-label="Choose a category"
      className="tx-popover flex flex-col overflow-hidden"
      style={
        {
          position: "fixed",
          left: place.left,
          top: place.top,
          bottom: place.bottom,
          width: Math.min(PANEL_WIDTH, window.innerWidth - 16),
          height: place.maxHeight,
          zIndex: FLOATING_EDITOR_Z,
          "--tx-pop-from": place.bottom != null ? "4px" : "-4px",
        } as CSSProperties
      }
      onClick={(e) => e.stopPropagation()}
    >
      <div className="shrink-0 px-2.5 pt-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/70" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setResultIndex(0);
            }}
            onKeyDown={onSearchKey}
            placeholder="Search, or type a new name to create it"
            aria-label="Search categories"
            className="h-8 w-full rounded-lg border border-chart-border bg-chart-muted pl-8 pr-10 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-[#0BC18D]/50 focus:ring-1 focus:ring-[#0BC18D]/25"
          />
          <span className="tx-kbd absolute right-2 top-1/2 -translate-y-1/2">esc</span>
        </div>
      </div>

      {header ? <div className="shrink-0 px-2.5 pt-2">{header}</div> : null}

      {!q && recentItems.length > 0 ? (
        <div className="flex shrink-0 items-center gap-1.5 overflow-hidden px-2.5 pt-2">
          <span className="shrink-0 text-[9px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/70">Recent</span>
          {recentItems.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => pick(r.id, r.categoryName, r.subcategoryName)}
              title={r.subcategoryName ? `${r.categoryName} · ${r.subcategoryName}` : r.categoryName}
              className="cat-chip inline-flex h-[22px] min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-full px-2 text-[10.5px] text-foreground"
              style={{ "--cc": palette.sub(r.categoryName, r.subcategoryName) } as CSSProperties}
            >
              <span className="cat-swatch h-2 w-2 shrink-0 rounded-full" />
              <span className="truncate">{r.subcategoryName ?? r.categoryName}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="mt-2 flex min-h-0 flex-1 border-t border-chart-border">
        {q ? (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5" role="listbox">
            {results.map((row, i) => {
              const kb = i === resultIndex;
              if (row.kind === "hit") {
                const { hit } = row;
                const color = palette.sub(hit.categoryName, hit.subcategoryName);
                return (
                  <button
                    key={hit.key}
                    type="button"
                    role="option"
                    aria-selected={kb}
                    data-kb-active={kb}
                    onMouseEnter={() => setResultIndex(i)}
                    onClick={() => activateResult(row)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors",
                      kb ? "bg-chart-hover" : "hover:bg-chart-hover",
                    )}
                  >
                    <TransactionCategoryIcon
                      categoryName={hit.categoryName}
                      subcategoryName={hit.subcategoryName}
                      size="xs"
                      color={color}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium text-foreground">
                        <Highlight text={hit.subcategoryName ?? hit.categoryName} query={q} />
                      </span>
                      {hit.subcategoryName ? (
                        <span className="text-muted-foreground">
                          {" "}
                          in <Highlight text={hit.categoryName} query={q} />
                        </span>
                      ) : null}
                    </span>
                    {hit.id === currentCategoryId ? <Check className="h-3.5 w-3.5 shrink-0 text-[#0BC18D]" /> : null}
                    {hit.opens ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" /> : null}
                  </button>
                );
              }
              const label =
                row.kind === "createSub" ? (
                  <>
                    Create <span className="font-semibold text-foreground">{query.trim()}</span> in {row.parent.name}
                  </>
                ) : (
                  <>
                    Create category <span className="font-semibold text-foreground">{query.trim()}</span>
                  </>
                );
              return (
                <button
                  key={row.kind}
                  type="button"
                  role="option"
                  aria-selected={kb}
                  data-kb-active={kb}
                  onMouseEnter={() => setResultIndex(i)}
                  onClick={() => activateResult(row)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-muted-foreground transition-colors",
                    kb ? "bg-chart-hover" : "hover:bg-chart-hover",
                  )}
                >
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-lg border border-dashed border-[#0BC18D]/60 text-[#0BC18D]">
                    <Plus className="h-3 w-3" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <>
            <div className="flex w-[172px] shrink-0 flex-col border-r border-chart-border">
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
                {grouped.map((group) => (
                  <div key={group.flow} className="mb-1 last:mb-0">
                    <p className="flex items-center gap-1.5 px-2 pb-0.5 pt-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/70">
                      <span className="h-1 w-1 rounded-full" style={{ background: FLOW_COLORS[group.flow] }} />
                      {FLOW_TITLE[group.flow]}
                    </p>
                    {group.items.map((cat) => {
                      const color = palette.category(cat.name);
                      const isActive = activeCat?.id === cat.id && editing?.kind !== "addCat";
                      const holdsCurrent = currentParent?.id === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          data-kb-active={isActive && zone === "rail"}
                          onMouseEnter={() => {
                            if (editing) return;
                            setActiveCatId(cat.id);
                            setZone("rail");
                          }}
                          onClick={() => {
                            if (cat.subcategories.length === 0) pick(cat.id, cat.name, null);
                            else openCategory(cat.id);
                          }}
                          className={cn(
                            "relative flex w-full cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[12px] transition-colors",
                            isActive ? "text-foreground" : "text-foreground/80 hover:text-foreground",
                          )}
                          style={
                            {
                              "--cc": color,
                              background: isActive ? `color-mix(in oklab, ${color} 16%, transparent)` : undefined,
                              boxShadow: isActive ? `inset 0 0 0 1px color-mix(in oklab, ${color} 38%, transparent)` : undefined,
                            } as CSSProperties
                          }
                        >
                          <TransactionCategoryIcon categoryName={cat.name} subcategoryName={null} size="xs" color={color} />
                          <span className={cn("min-w-0 flex-1 truncate", holdsCurrent && "font-semibold")}>{cat.name}</span>
                          {holdsCurrent ? <span className="cat-swatch h-1.5 w-1.5 shrink-0 rounded-full" /> : null}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setNewCatSeed("");
                  setEditing({ kind: "addCat" });
                }}
                className={cn(
                  "flex shrink-0 cursor-pointer items-center gap-2 border-t border-chart-border px-3 py-2 text-left text-[11.5px] transition-colors hover:bg-chart-hover hover:text-foreground",
                  editing?.kind === "addCat" ? "bg-chart-muted text-foreground" : "text-muted-foreground",
                )}
              >
                <Plus className="h-3.5 w-3.5" />
                New category
              </button>
            </div>
            <div className="min-w-0 flex-1">{subsPane()}</div>
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-chart-border px-2.5 py-1.5">
        <button
          type="button"
          onClick={onManage}
          className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[10.5px] font-medium text-muted-foreground transition-colors hover:bg-chart-hover hover:text-foreground"
        >
          <Settings2 className="h-3.5 w-3.5" />
          Manage categories
        </button>
        <span className="ml-auto hidden items-center gap-1 text-[9.5px] text-muted-foreground/70 sm:inline-flex">
          <span className="tx-kbd">↑</span>
          <span className="tx-kbd">↓</span>
          <span className="tx-kbd">→</span>
          move
          <span className="tx-kbd ml-1.5">
            <CornerDownLeft className="h-2.5 w-2.5" />
          </span>
          choose
        </span>
      </div>
    </div>,
    document.body,
  );
}

/** The full category manager in a dialog, opened from a transaction's category menu. */
export function CategoryManagerDialog({ onClose: onCloseProp }: { onClose: () => void }) {
  const onClose = useCallback(() => {
    notifyCategoriesSynced();
    onCloseProp();
  }, [onCloseProp]);
  useEscapeLayer(true, onClose);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      data-category-editor-floating
      role="dialog"
      aria-modal="true"
      aria-label="Manage categories"
      className="fixed inset-0 flex items-center justify-center bg-black/65 p-3 backdrop-blur-sm sm:p-6"
      style={{ zIndex: FLOATING_EDITOR_Z }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="tx-popover flex h-[min(88vh,860px)] w-full max-w-4xl flex-col overflow-hidden">
        <div className="flex shrink-0 items-center gap-3 border-b border-chart-border px-4 py-3">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#0BC18D]/15 text-[#0BC18D]">
            <Settings2 className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">Manage categories</p>
            <p className="text-[11px] text-muted-foreground">
              Add, rename or remove. Changes apply to your transactions and charts right away.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[#0BC18D] px-3 text-[11px] font-semibold text-[#04281c] transition-colors hover:bg-[#14d9a0]"
          >
            Done
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
          <CategoryTableManager embedded onCategoriesChange={setUserCategories} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
