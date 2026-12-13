"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  buildCategoryPalette,
  DEFAULT_CATEGORY_PALETTE,
  type CategoryPalette,
} from "@/lib/category-palette";
import type { FlowType } from "@/lib/default-categories";
import { isImmutableCategoryName } from "@/lib/reserved-user-categories";

export type SubcategoryType = "discretionary" | "semi-discretionary" | "non-discretionary";

export interface UserSubcategory {
  id: number;
  name: string;
  subcategoryType?: SubcategoryType | null;
}

export interface UserCategory {
  id: number;
  name: string;
  color: string | null;
  flowType?: FlowType;
  subcategories: UserSubcategory[];
}

export interface UserCategoriesState {
  categories: UserCategory[];
  loaded: boolean;
  palette: CategoryPalette;
}

/** Fired on `window` after categories are added, renamed or removed. */
export const FINTRK_CATEGORIES_CHANGED = "fintrk:categories-changed";

export type CategoriesChangedDetail =
  | { kind: "rename"; id: number; from: string; to: string; parentName: string | null }
  | { kind: "delete"; id: number; name: string; parentName: string | null }
  | { kind: "add"; id: number; name: string; parentName: string | null }
  | { kind: "sync" };

const EMPTY: UserCategoriesState = { categories: [], loaded: false, palette: DEFAULT_CATEGORY_PALETTE };

let state: UserCategoriesState = EMPTY;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function cacheKey(): string {
  const demo = typeof window !== "undefined" && window.location.pathname.startsWith("/demo");
  return demo ? "fintrk:categories:demo" : "fintrk:categories";
}

function normalize(input: unknown): UserCategory[] {
  if (!Array.isArray(input)) return [];
  const out: UserCategory[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    if (typeof c.id !== "number" || typeof c.name !== "string") continue;
    const subs = Array.isArray(c.subcategories) ? c.subcategories : [];
    out.push({
      id: c.id,
      name: c.name,
      color: typeof c.color === "string" ? c.color : null,
      flowType: typeof c.flowType === "string" ? (c.flowType as FlowType) : undefined,
      subcategories: subs
        .filter(
          (s): s is { id: number; name: string; subcategoryType?: SubcategoryType | null } =>
            Boolean(s) && typeof (s as { id?: unknown }).id === "number" && typeof (s as { name?: unknown }).name === "string",
        )
        .map((s) => ({ id: s.id, name: s.name, subcategoryType: s.subcategoryType ?? null })),
    });
  }
  return out;
}

function commit(categories: UserCategory[], detail?: CategoriesChangedDetail) {
  state = { categories, loaded: true, palette: buildCategoryPalette(categories) };
  try {
    window.sessionStorage.setItem(cacheKey(), JSON.stringify(categories));
  } catch {
    /* storage can be unavailable */
  }
  listeners.forEach((l) => l());
  if (detail) window.dispatchEvent(new CustomEvent<CategoriesChangedDetail>(FINTRK_CATEGORIES_CHANGED, { detail }));
}

/** Reload from the server. Safe to call often; concurrent calls share one request. */
export function refreshUserCategories(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (inflight) return inflight;
  inflight = fetch("/api/user-categories")
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d && Array.isArray(d.categories)) commit(normalize(d.categories));
    })
    .catch(() => {})
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Replace the list with one another screen already holds (for example the category manager). */
export function setUserCategories(categories: unknown) {
  commit(normalize(categories));
}

/** Tell open screens that categories were edited elsewhere, so they reload names. */
export function notifyCategoriesSynced() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<CategoriesChangedDetail>(FINTRK_CATEGORIES_CHANGED, { detail: { kind: "sync" } }));
}

/**
 * Apply a category rename or delete to rows already on screen, so the table
 * does not have to reload. Returns the same array when nothing changed.
 */
export function applyCategoryChangeToRows<
  T extends { categoryId: number | null; categoryName: string | null; subcategoryName: string | null },
>(rows: T[], detail: CategoriesChangedDetail): T[] {
  if (detail.kind === "sync" || detail.kind === "add") return rows;
  let changed = false;
  const next = rows.map((row) => {
    const isTop = detail.parentName == null;
    const hit = isTop
      ? row.categoryName === (detail.kind === "rename" ? detail.from : detail.name)
      : row.categoryName === detail.parentName &&
        row.subcategoryName === (detail.kind === "rename" ? detail.from : detail.name);
    if (!hit) return row;
    changed = true;
    if (detail.kind === "rename") {
      return isTop ? { ...row, categoryName: detail.to } : { ...row, subcategoryName: detail.to };
    }
    return { ...row, categoryId: null, categoryName: null, subcategoryName: null };
  });
  return changed ? next : rows;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let hydrated = false;
function hydrateFromCache() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw = window.sessionStorage.getItem(cacheKey());
    if (!raw) return;
    const categories = normalize(JSON.parse(raw));
    if (categories.length > 0 && !state.loaded) {
      state = { categories, loaded: false, palette: buildCategoryPalette(categories) };
      listeners.forEach((l) => l());
    }
  } catch {
    /* ignore a bad cache */
  }
}

/** The user's categories and their palette, shared by every component on the page. */
export function useUserCategories(): UserCategoriesState {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY,
  );
  useEffect(() => {
    hydrateFromCache();
    if (!state.loaded) void refreshUserCategories();
  }, []);
  return snapshot;
}

export function useCategoryPalette(): CategoryPalette {
  return useUserCategories().palette;
}

/** Categories the user may not rename, delete or add to. */
export function isLockedCategory(category: Pick<UserCategory, "flowType"> | null | undefined): boolean {
  return category?.flowType === "misc";
}

function findParentOf(id: number): UserCategory | null {
  return state.categories.find((c) => c.subcategories.some((s) => s.id === id)) ?? null;
}

let tempSeq = 0;

/**
 * Add a category (pass `flowType`) or a subcategory (pass `parentId`).
 * Shows up at once; resolves with the saved id, or null when it could not be saved.
 */
export async function createUserCategory(input: {
  name: string;
  parentId?: number;
  flowType?: Exclude<FlowType, "misc">;
}): Promise<number | null> {
  const name = input.name.trim().slice(0, 128);
  if (!name) return null;
  if (input.parentId == null && isImmutableCategoryName(name)) return null;
  const parent = input.parentId != null ? state.categories.find((c) => c.id === input.parentId) : null;
  if (input.parentId != null && (!parent || isLockedCategory(parent))) return null;

  const tempId = -(Date.now() * 100 + (tempSeq++ % 100));
  const withTemp = parent
    ? state.categories.map((c) =>
        c.id === parent.id ? { ...c, subcategories: [...c.subcategories, { id: tempId, name, subcategoryType: null }] } : c,
      )
    : [...state.categories, { id: tempId, name, color: null, flowType: input.flowType ?? "outflow", subcategories: [] }];
  commit(withTemp);

  const swapId = (nextId: number) =>
    state.categories.map((c) =>
      c.id === tempId
        ? { ...c, id: nextId }
        : { ...c, subcategories: c.subcategories.map((s) => (s.id === tempId ? { ...s, id: nextId } : s)) },
    );
  const drop = () =>
    state.categories
      .filter((c) => c.id !== tempId)
      .map((c) => ({ ...c, subcategories: c.subcategories.filter((s) => s.id !== tempId) }));

  try {
    const res = await fetch("/api/user-categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parent ? { name, parentId: parent.id } : { name, flowType: input.flowType ?? "outflow" }),
    });
    if (!res.ok) {
      commit(drop());
      return null;
    }
    const data = (await res.json().catch(() => ({}))) as { category?: { id?: number } | { id?: number }[] };
    const saved = Array.isArray(data.category) ? data.category[0]?.id : data.category?.id;
    // The demo never saves, so the row keeps its local id and still works for the session.
    const id = typeof saved === "number" ? saved : tempId;
    commit(id === tempId ? state.categories : swapId(id), { kind: "add", id, name, parentName: parent?.name ?? null });
    return id;
  } catch {
    commit(drop());
    return null;
  }
}

export async function renameUserCategory(id: number, nextName: string): Promise<boolean> {
  const name = nextName.trim().slice(0, 128);
  if (!name) return false;
  const top = state.categories.find((c) => c.id === id) ?? null;
  const parent = top ? null : findParentOf(id);
  const from = top?.name ?? parent?.subcategories.find((s) => s.id === id)?.name;
  if (from == null || isLockedCategory(top ?? parent)) return false;
  if (from === name) return true;
  if (top && (isImmutableCategoryName(top.name) || isImmutableCategoryName(name))) return false;

  const before = state.categories;
  commit(
    before.map((c) =>
      c.id === id ? { ...c, name } : { ...c, subcategories: c.subcategories.map((s) => (s.id === id ? { ...s, name } : s)) },
    ),
    { kind: "rename", id, from, to: name, parentName: parent?.name ?? null },
  );
  if (id < 0) return true;
  try {
    const res = await fetch("/api/user-categories", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, name }),
    });
    if (res.ok) return true;
  } catch {
    /* fall through to undo */
  }
  commit(before, { kind: "rename", id, from: name, to: from, parentName: parent?.name ?? null });
  return false;
}

export async function deleteUserCategory(id: number): Promise<boolean> {
  const top = state.categories.find((c) => c.id === id) ?? null;
  const parent = top ? null : findParentOf(id);
  const name = top?.name ?? parent?.subcategories.find((s) => s.id === id)?.name;
  if (name == null || isLockedCategory(top ?? parent)) return false;
  if (top && isImmutableCategoryName(top.name)) return false;

  commit(
    state.categories
      .filter((c) => c.id !== id)
      .map((c) => ({ ...c, subcategories: c.subcategories.filter((s) => s.id !== id) })),
    { kind: "delete", id, name, parentName: parent?.name ?? null },
  );
  if (id < 0) return true;
  try {
    // The id goes in the query: many proxies drop a DELETE body.
    const res = await fetch(`/api/user-categories?id=${encodeURIComponent(String(id))}`, { method: "DELETE" });
    if (res.ok) return true;
  } catch {
    /* fall through to reload */
  }
  await refreshUserCategories();
  return false;
}
