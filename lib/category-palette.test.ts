import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCategoryPalette,
  categoryBaseColor,
  categoryNuance,
  DEFAULT_CATEGORY_PALETTE,
  hexToOklch,
  oklchToHex,
  UNCATEGORIZED_COLOR,
} from "./category-palette";

const HEX = /^#[0-9a-f]{6}$/i;

test("a category keeps one color whatever the case or spacing", () => {
  assert.equal(categoryBaseColor("Shopping"), categoryBaseColor("  shopping "));
  assert.match(categoryBaseColor("Something Brand New"), HEX);
  assert.equal(categoryBaseColor("Something Brand New"), categoryBaseColor("something brand new"));
  assert.equal(categoryBaseColor(""), UNCATEGORIZED_COLOR);
});

test("hex survives a round trip through OKLCH", () => {
  for (const hex of ["#40c4e0", "#ff5c8a", "#34d399", "#64748b"]) {
    assert.equal(oklchToHex(hexToOklch(hex)).toLowerCase(), hex);
  }
});

test("nuances of one category are distinct and stay near its hue", () => {
  const base = categoryBaseColor("Shopping");
  const shades = Array.from({ length: 8 }, (_, i) => categoryNuance(base, i));
  assert.equal(shades[0].toLowerCase(), base.toLowerCase());
  assert.equal(new Set(shades.map((s) => s.toLowerCase())).size, shades.length);
  const hue = hexToOklch(base).h;
  for (const shade of shades) {
    assert.match(shade, HEX);
    const delta = Math.abs(((hexToOklch(shade).h - hue + 540) % 360) - 180);
    assert.ok(delta < 30, `${shade} drifted ${delta} degrees from ${base}`);
  }
});

test("subcategory colors follow creation order, not the order they are listed in", () => {
  const subs = [
    { id: 11, name: "Apparel" },
    { id: 12, name: "Technology" },
    { id: 13, name: "Groceries" },
  ];
  const a = buildCategoryPalette([{ id: 1, name: "Shopping", subcategories: subs }]);
  const b = buildCategoryPalette([{ id: 1, name: "Shopping", subcategories: [...subs].reverse() }]);
  for (const sub of subs) assert.equal(a.sub("Shopping", sub.name), b.sub("Shopping", sub.name));
  assert.equal(new Set(subs.map((s) => a.sub("Shopping", s.name))).size, 3);
  assert.equal(a.byId(12), a.sub("Shopping", "Technology"));
  assert.equal(a.byId(1), a.category("Shopping"));
});

test("adding a subcategory does not move the colors that were already there", () => {
  const before = buildCategoryPalette([
    { id: 1, name: "Shopping", subcategories: [{ id: 11, name: "Apparel" }, { id: 12, name: "Technology" }] },
  ]);
  const after = buildCategoryPalette([
    {
      id: 1,
      name: "Shopping",
      subcategories: [{ id: 11, name: "Apparel" }, { id: 12, name: "Technology" }, { id: -1, name: "Brand new" }],
    },
  ]);
  assert.equal(after.sub("Shopping", "Apparel"), before.sub("Shopping", "Apparel"));
  assert.equal(after.sub("Shopping", "Technology"), before.sub("Shopping", "Technology"));
});

test("unknown names still get a stable color", () => {
  const palette = DEFAULT_CATEGORY_PALETTE;
  assert.equal(palette.sub("Shopping", null), palette.category("Shopping"));
  assert.equal(palette.sub("Shopping", "Mystery"), palette.sub("shopping", "mystery"));
  assert.equal(palette.category(null), UNCATEGORIZED_COLOR);
  assert.equal(palette.byId(999), null);
});
