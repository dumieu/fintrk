/**
 * One color system for categories, used by every screen.
 *
 * A category has one base color. Each subcategory gets a nuance of that color:
 * the same hue family, a different lightness and richness. Nuances are picked in
 * OKLCH so steps look evenly spaced to the eye, and they are assigned by the
 * subcategory's position among its siblings, so a color never moves when the
 * user's spending changes.
 */

/**
 * Fixed colors for the built-in categories. Each is a distinct jewel tone that
 * reads on a dark surface and is spaced around the hue wheel.
 */
export const CATEGORY_COLORS: Record<string, string> = {
  Income: "#34D399",
  Tax: "#F25555",
  Household: "#4A9EFF",
  Transportation: "#A67CFF",
  Shopping: "#40C4E0",
  Entertainment: "#FF5C8A",
  "Health & Fitness": "#3DDC97",
  Financial: "#708EFF",
  Travel: "#FFBE3D",
  Education: "#9575FF",
  "Gifts & Donations": "#FF9166",
  "Other Outflow": "#78909C",
  Transfers: "#64748B",
  "Other Misc": "#64748B",
  Uncategorized: "#64748B",
  /** Legacy / alias labels */
  Health: "#3DDC97",
  Housing: "#4A9EFF",
  Transport: "#A67CFF",
  "Food & Drink": "#FFA726",
  Groceries: "#FFA726",
  Restaurants: "#FFA726",
  "Restaurant & Entertain": "#FF5C8A",
  Helper: "#7ECEFD",
  "School & Extracur": "#9575FF",
  Other: "#64748B",
};

export const UNCATEGORIZED_COLOR = "#64748B";

export interface PaletteSubcategoryInput {
  id?: number | null;
  name: string;
}

export interface PaletteCategoryInput {
  id?: number | null;
  name: string;
  subcategories?: PaletteSubcategoryInput[];
}

export interface CategoryPalette {
  /** Base color of a top-level category. */
  category: (name: string | null | undefined) => string;
  /** Nuance for a subcategory. Falls back to the category color when there is no subcategory. */
  sub: (category: string | null | undefined, subcategory: string | null | undefined) => string;
  /** Nuance by the id stored on a transaction (a subcategory id or a top-level id). */
  byId: (id: number | null | undefined) => string | null;
}

interface Oklch {
  l: number;
  c: number;
  h: number;
}

function srgbToLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function hexToOklch(hex: string): Oklch {
  const rgb = parseHex(hex) ?? [100, 116, 139];
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c: Math.sqrt(A * A + B * B), h: h < 0 ? h + 360 : h };
}

function oklchToLinearRgb({ l, c, h }: Oklch): [number, number, number] {
  const rad = (h * Math.PI) / 180;
  const A = c * Math.cos(rad);
  const B = c * Math.sin(rad);
  const l_ = Math.pow(l + 0.3963377774 * A + 0.2158037573 * B, 3);
  const m_ = Math.pow(l - 0.1055613458 * A - 0.0638541728 * B, 3);
  const s_ = Math.pow(l - 0.0894841775 * A - 1.291485548 * B, 3);
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

function inGamut(rgb: [number, number, number]): boolean {
  return rgb.every((v) => v >= -0.0005 && v <= 1.0005);
}

/** OKLCH to hex. Out-of-range colors lose richness, never hue or lightness. */
export function oklchToHex(color: Oklch): string {
  let c = Math.max(0, color.c);
  let rgb = oklchToLinearRgb({ ...color, c });
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinearRgb({ ...color, c: mid }))) lo = mid;
      else hi = mid;
    }
    c = lo;
    rgb = oklchToLinearRgb({ ...color, c });
  }
  return `#${rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, linearToSrgb(Math.min(1, Math.max(0, v))))) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function hashString(value: string): number {
  let h = 0;
  for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) >>> 0;
  return h;
}

/** Names beyond the analytics map: the default taxonomy and common user categories. */
const EXTRA_CATEGORY_COLORS: Record<string, string> = {
  Employment: "#34D399",
  "Other Income": "#5EEAD4",
  Investment: "#E27BF5",
  Investments: "#E27BF5",
  Savings: "#B4E04A",
  "Cash Savings": "#B4E04A",
  Retirement: "#E8C468",
  "Domestic Help": "#7ECEFD",
  "Restaurant & Entertainment": "#FF5C8A",
  "School & Extracurricular": "#9575FF",
  "Debt Repayment": "#B08968",
  Insurance: "#5CB8B2",
  Giving: "#FF9166",
  "Personal Care": "#F7A8D8",
  "Financial Fees": "#708EFF",
  Pets: "#D4A373",
  "Family & Kids": "#9AD17B",
};

const NAME_INDEX = new Map<string, string>(
  [...Object.entries(EXTRA_CATEGORY_COLORS), ...Object.entries(CATEGORY_COLORS)].map(
    ([name, color]) => [name.trim().toLowerCase(), color],
  ),
);

/** Colors for categories the user names themselves. The name always maps to the same one. */
const SPARE_CATEGORY_COLORS = [
  "#2DD4BF",
  "#F472B6",
  "#A3E635",
  "#FB7185",
  "#38BDF8",
  "#FACC15",
  "#C084FC",
  "#4ADE80",
  "#FDA4AF",
  "#22D3EE",
  "#F59E0B",
  "#818CF8",
];

/** Base color for a top-level category name. Known names are fixed, new names get a stable color of their own. */
export function categoryBaseColor(name: string | null | undefined): string {
  const key = (name ?? "").trim().toLowerCase();
  if (!key) return UNCATEGORIZED_COLOR;
  return NAME_INDEX.get(key) ?? SPARE_CATEGORY_COLORS[hashString(key) % SPARE_CATEGORY_COLORS.length];
}

const NUANCE_GRID = 12;
const nuanceCache = new Map<string, string[]>();

/**
 * Nuances of one base color, in assignment order. The first is the base itself.
 * Each next one is the lightness step furthest from every step already used, so
 * the first few subcategories are the easiest to tell apart.
 */
function nuanceRamp(baseHex: string, count: number): string[] {
  const cached = nuanceCache.get(baseHex);
  if (cached && cached.length >= count) return cached;

  const base = hexToOklch(baseHex);
  const minL = Math.max(0.46, base.l - 0.28);
  const maxL = Math.min(0.89, base.l + 0.2);
  const span = Math.max(0.0001, maxL - minL);
  const basePos = (base.l - minL) / span;

  const used: number[] = [basePos];
  const out: string[] = [oklchToHex(base)];
  const target = Math.max(count, NUANCE_GRID + 1);

  for (let k = 1; k < target; k++) {
    const round = Math.floor((k - 1) / NUANCE_GRID);
    let pick = 0;
    let pickGap = -1;
    for (let g = 0; g <= NUANCE_GRID; g++) {
      const pos = g / NUANCE_GRID;
      const gap = used.reduce((min, u) => Math.min(min, Math.abs(u - pos)), 1);
      if (gap > pickGap + 1e-9) {
        pickGap = gap;
        pick = pos;
      }
    }
    used.push(pick);
    const l = minL + pick * span;
    const lighter = l > base.l;
    const delta = Math.abs(l - base.l) / span;
    // Lighter steps go softer, darker steps stay rich; a small hue lean widens the gap.
    const chroma = base.c * (lighter ? 1 - delta * 0.38 : 1 - delta * 0.12) * (round > 0 ? 0.55 : 1);
    const lean = base.c > 0.04 ? (lighter ? 7 : -7) * delta * 2 + (round > 0 ? 12 : 0) : 0;
    out.push(oklchToHex({ l, c: chroma, h: (base.h + lean + 360) % 360 }));
    if (used.length > NUANCE_GRID) used.length = 1;
  }

  nuanceCache.set(baseHex, out);
  return out;
}

/** Nuance at a sibling position. Position 0 is the category's own color. */
export function categoryNuance(baseHex: string, position: number): string {
  const index = Math.max(0, Math.floor(position));
  return nuanceRamp(baseHex, index + 1)[index];
}

function normalize(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Build the palette from the user's categories. Subcategories are ordered by id
 * (creation order), so adding one never recolors the others.
 */
export function buildCategoryPalette(categories: PaletteCategoryInput[] = []): CategoryPalette {
  const subIndex = new Map<string, Map<string, number>>();
  const idColor = new Map<number, string>();

  for (const cat of categories) {
    const base = categoryBaseColor(cat.name);
    if (cat.id != null) idColor.set(cat.id, base);
    const subs = [...(cat.subcategories ?? [])];
    const allHaveIds = subs.every((s) => typeof s.id === "number");
    if (allHaveIds) {
      // Rows not saved yet carry a negative id and always sort last.
      subs.sort((a, b) => {
        const ai = a.id as number;
        const bi = b.id as number;
        if (ai < 0 !== bi < 0) return ai < 0 ? 1 : -1;
        return ai < 0 ? bi - ai : ai - bi;
      });
    }
    const positions = new Map<string, number>();
    subs.forEach((sub, i) => {
      const key = normalize(sub.name);
      if (!positions.has(key)) positions.set(key, i + 1);
      if (sub.id != null) idColor.set(sub.id, categoryNuance(base, i + 1));
    });
    subIndex.set(normalize(cat.name), positions);
  }

  const category = (name: string | null | undefined) => categoryBaseColor(name);

  const sub = (categoryName: string | null | undefined, subName: string | null | undefined) => {
    const base = categoryBaseColor(categoryName);
    const subKey = normalize(subName);
    if (!subKey) return base;
    const known = subIndex.get(normalize(categoryName))?.get(subKey);
    const position = known ?? 1 + (hashString(subKey) % NUANCE_GRID);
    return categoryNuance(base, position);
  };

  return { category, sub, byId: (id) => (id == null ? null : (idColor.get(id) ?? null)) };
}

/** Palette for places that only know names. */
export const DEFAULT_CATEGORY_PALETTE = buildCategoryPalette();

/** Readable version of a category color on a light or dark surface (text, thin strokes). */
export function categoryInk(hex: string, surface: "light" | "dark"): string {
  const c = hexToOklch(hex);
  if (surface === "dark") return oklchToHex({ ...c, l: Math.max(c.l, 0.78), c: c.c * 0.9 });
  return oklchToHex({ ...c, l: Math.min(c.l, 0.5), c: Math.min(c.c * 1.1, 0.2) });
}
