/**
 * Category colors for charts. The colors themselves live in `lib/category-palette`,
 * the one color system every screen shares; this file adds chart-only helpers.
 */
import { CATEGORY_COLORS, categoryBaseColor, DEFAULT_CATEGORY_PALETTE } from "@/lib/category-palette";

export const ANALYTICS_CATEGORY_COLORS: Record<string, string> = CATEGORY_COLORS;

/** Stable color for a name with no fixed color. */
export function hashCategoryColor(name: string): string {
  return categoryBaseColor(name);
}

/** Color for a rollup (parent) category name. */
export function analyticsCategoryColor(rollupName: string): string {
  return categoryBaseColor(rollupName);
}

/**
 * Chart-facing category color — slightly darker and richer on light surfaces
 * so stacked bars, legends, and Sankey nodes stay legible on cream/white.
 */
export function analyticsCategoryColorForSurface(
  rollupName: string,
  surface: "light" | "dark" = typeof document !== "undefined" &&
  document.documentElement.classList.contains("dark")
    ? "dark"
    : "light",
): string {
  const base = analyticsCategoryColor(rollupName);
  if (surface === "dark") return base;
  if (base.startsWith("hsl")) {
    return base.replace(/(\d+(?:\.\d+)?)%\)/, (_, l) => {
      const next = parseFloat(l) - 12;
      return `${Math.max(32, Math.min(58, next))}%)`;
    });
  }
  const hex = base.replace("#", "");
  if (hex.length !== 6) return base;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const darken = (c: number) => Math.round(c * 0.82);
  return `#${darken(r).toString(16).padStart(2, "0")}${darken(g).toString(16).padStart(2, "0")}${darken(b).toString(16).padStart(2, "0")}`;
}

/**
 * Color for a subcategory when only names are known. Prefer the user's palette
 * (`loadCategoryPalette` on the server, `useCategoryPalette` in the browser).
 */
export function analyticsSubcategoryColor(
  parentName: string | null | undefined,
  subcategoryName: string,
): string {
  if (parentName) return DEFAULT_CATEGORY_PALETTE.sub(parentName, subcategoryName);
  return categoryBaseColor(subcategoryName);
}

function slugCategory(name: string): string {
  return name.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();
}

/** Stable SVG gradient id for a category fill. */
export function analyticsCategoryGradientId(name: string): string {
  return `fintrk-cat-${slugCategory(name)}`;
}

/** Lighter stop for vertical bar gradients. On dark surfaces mixes toward white; on light toward black. */
export function analyticsCategoryGradientTop(
  base: string,
  surface: "light" | "dark" = typeof document !== "undefined" &&
  document.documentElement.classList.contains("dark")
    ? "dark"
    : "light",
): string {
  const mixTarget = surface === "dark" ? 255 : 0;
  const mixAmount = surface === "dark" ? 0.28 : 0.06;
  if (base.startsWith("hsl")) {
    const delta = surface === "dark" ? 14 : -8;
    return base.replace(/(\d+(?:\.\d+)?)%\)/, (_, l) => {
      const next = parseFloat(l) + delta;
      return `${Math.max(18, Math.min(78, next))}%)`;
    });
  }
  const hex = base.replace("#", "");
  if (hex.length !== 6) return base;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const mix = (c: number) =>
    Math.round(c + (mixTarget - c) * mixAmount);
  return `#${mix(r).toString(16).padStart(2, "0")}${mix(g).toString(16).padStart(2, "0")}${mix(b).toString(16).padStart(2, "0")}`;
}

/** Soft glow for swatches and bar highlights. */
export function analyticsCategoryGlow(base: string, alpha = 0.45): string {
  if (base.startsWith("hsl")) return base.replace(")", ` / ${alpha})`).replace("hsl(", "hsla(");
  const hex = base.replace("#", "");
  if (hex.length !== 6) return `rgba(255,255,255,${alpha})`;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Pick white or near-black label text for a solid category swatch. */
export function analyticsCategoryLabelTone(base: string): "light" | "dark" {
  if (base.startsWith("hsl")) return "light";
  const hex = base.replace("#", "");
  if (hex.length !== 6) return "light";
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const luminance = (r * 299 + g * 587 + b * 114) / 1000;
  return luminance > 168 ? "dark" : "light";
}
