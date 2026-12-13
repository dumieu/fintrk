/**
 * Category, subcategory, and label selection for Spend Intelligence.
 * An empty pick means the whole ledger. A non-empty pick includes only those branches.
 */

export type TaxonomySub = {
  id: number;
  name: string;
  /** Trimmed labels. "" is unlabeled, and it is present only when the subcategory also has named labels. */
  labels: string[];
};

export type TaxonomyCategory = {
  id: number;
  name: string;
  subs: TaxonomySub[];
  /** Labels on a category that has no subcategories. Same rule as TaxonomySub.labels. */
  labels: string[];
};

export type TaxonomyTree = {
  categories: TaxonomyCategory[];
};

/** Fully selected categories, fully selected subcategories, and individual labels. */
export type TaxonomyPick = {
  c: number[];
  s: number[];
  l: [number, string][];
};

export const EMPTY_TAXONOMY: TaxonomyPick = { c: [], s: [], l: [] };

const SEP = "\u001f";
const MAX_PARAM = 8000;

export function taxonomyActive(pick: TaxonomyPick | null | undefined): boolean {
  return !!pick && (pick.c.length > 0 || pick.s.length > 0 || pick.l.length > 0);
}

export function labelKey(id: number, label: string): string {
  return `l:${id}${SEP}${label}`;
}

export type LeafRef = {
  key: string;
  catId: number;
  subId: number | null;
  label: string | null;
};

export function categoryLeaves(cat: TaxonomyCategory): LeafRef[] {
  if (cat.subs.length === 0) {
    if (cat.labels.length === 0) {
      return [{ key: `c:${cat.id}`, catId: cat.id, subId: null, label: null }];
    }
    return cat.labels.map((label) => ({
      key: labelKey(cat.id, label),
      catId: cat.id,
      subId: null,
      label,
    }));
  }
  const out: LeafRef[] = [];
  for (const sub of cat.subs) {
    if (sub.labels.length === 0) {
      out.push({ key: `s:${sub.id}`, catId: cat.id, subId: sub.id, label: null });
    } else {
      for (const label of sub.labels) {
        out.push({ key: labelKey(sub.id, label), catId: cat.id, subId: sub.id, label });
      }
    }
  }
  return out;
}

export function subLeaves(cat: TaxonomyCategory, sub: TaxonomySub): LeafRef[] {
  return categoryLeaves(cat).filter((leaf) => leaf.subId === sub.id);
}

export function selectedLeafKeys(tree: TaxonomyTree, pick: TaxonomyPick): Set<string> {
  const keys = new Set<string>();
  const cats = new Map(tree.categories.map((cat) => [cat.id, cat]));
  for (const id of pick.c) {
    const cat = cats.get(id);
    if (cat) for (const leaf of categoryLeaves(cat)) keys.add(leaf.key);
  }
  for (const id of pick.s) {
    for (const cat of tree.categories) {
      const sub = cat.subs.find((item) => item.id === id);
      if (!sub) continue;
      for (const leaf of subLeaves(cat, sub)) keys.add(leaf.key);
    }
  }
  for (const [id, label] of pick.l) keys.add(labelKey(id, label));
  return keys;
}

export function compressLeaves(tree: TaxonomyTree, keys: ReadonlySet<string>): TaxonomyPick {
  const c: number[] = [];
  const s: number[] = [];
  const l: [number, string][] = [];
  for (const cat of tree.categories) {
    const leaves = categoryLeaves(cat);
    if (leaves.length > 0 && leaves.every((leaf) => keys.has(leaf.key))) {
      c.push(cat.id);
      continue;
    }
    if (cat.subs.length === 0) {
      for (const leaf of leaves) {
        if (leaf.label != null && keys.has(leaf.key)) l.push([cat.id, leaf.label]);
      }
      continue;
    }
    for (const sub of cat.subs) {
      const under = subLeaves(cat, sub);
      if (under.length > 0 && under.every((leaf) => keys.has(leaf.key))) {
        s.push(sub.id);
        continue;
      }
      for (const leaf of under) {
        if (leaf.label != null && keys.has(leaf.key)) l.push([sub.id, leaf.label]);
      }
    }
  }
  return { c, s, l };
}

export function toggleLeaves(tree: TaxonomyTree, pick: TaxonomyPick, leafKeys: readonly string[]): TaxonomyPick {
  const selected = selectedLeafKeys(tree, pick);
  const allOn = leafKeys.length > 0 && leafKeys.every((key) => selected.has(key));
  const next = new Set(selected);
  for (const key of leafKeys) {
    if (allOn) next.delete(key);
    else next.add(key);
  }
  return compressLeaves(tree, next);
}

export function checkState(leaves: readonly LeafRef[], selected: ReadonlySet<string>): "on" | "off" | "mixed" {
  if (leaves.length === 0) return "off";
  let on = 0;
  for (const leaf of leaves) if (selected.has(leaf.key)) on += 1;
  if (on === 0) return "off";
  if (on === leaves.length) return "on";
  return "mixed";
}

export function taxonomySummary(tree: TaxonomyTree, pick: TaxonomyPick): string {
  if (!taxonomyActive(pick)) return "Categories";
  const keys = selectedLeafKeys(tree, pick);
  if (keys.size === 0) return "Categories";
  if (pick.c.length === 1 && pick.s.length === 0 && pick.l.length === 0) {
    return tree.categories.find((cat) => cat.id === pick.c[0])?.name ?? "1 selected";
  }
  if (pick.c.length === 0 && pick.s.length === 1 && pick.l.length === 0) {
    for (const cat of tree.categories) {
      const sub = cat.subs.find((item) => item.id === pick.s[0]);
      if (sub) return sub.name;
    }
    return "1 selected";
  }
  if (pick.c.length === 0 && pick.s.length === 0 && pick.l.length === 1) {
    return pick.l[0][1] || "Unlabeled";
  }
  return `${keys.size} selected`;
}

function intList(value: unknown, cap: number): number[] | null {
  if (!Array.isArray(value) || value.length > cap) return null;
  const out: number[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 1_000_000_000) return null;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** Parse a `tax` query value. Null means no filter, including when the value is junk. */
export function parseTaxonomyParam(raw: string | null | undefined): TaxonomyPick | null {
  if (!raw || raw.length > MAX_PARAM) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const rec = value as { c?: unknown; s?: unknown; l?: unknown };
  const c = intList(rec.c ?? [], 80);
  const s = intList(rec.s ?? [], 120);
  if (!c || !s || !Array.isArray(rec.l) || rec.l.length > 200) return null;
  const l: [number, string][] = [];
  const seen = new Set<string>();
  for (const pair of rec.l) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const id = pair[0];
    const label = pair[1];
    if (typeof id !== "number" || !Number.isInteger(id) || id < 0 || id > 1_000_000_000) return null;
    if (typeof label !== "string") return null;
    const name = label.trim();
    if (name.length > 80 || /[\u0000-\u001f]/.test(name)) return null;
    const key = labelKey(id, name);
    if (seen.has(key)) continue;
    seen.add(key);
    l.push([id, name]);
  }
  const pick = { c, s, l };
  return taxonomyActive(pick) ? pick : null;
}

export function coerceTaxonomy(value: unknown): TaxonomyPick {
  if (typeof value === "string") return parseTaxonomyParam(value) ?? EMPTY_TAXONOMY;
  if (value && typeof value === "object") {
    try {
      return parseTaxonomyParam(JSON.stringify(value)) ?? EMPTY_TAXONOMY;
    } catch {
      return EMPTY_TAXONOMY;
    }
  }
  return EMPTY_TAXONOMY;
}

/** Stable query value. Null when the pick does not filter. */
export function taxonomyParam(pick: TaxonomyPick | null | undefined): string | null {
  if (!taxonomyActive(pick) || !pick) return null;
  return JSON.stringify({
    c: [...pick.c].sort((a, b) => a - b),
    s: [...pick.s].sort((a, b) => a - b),
    l: [...pick.l].sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])),
  });
}
