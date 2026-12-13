import test from "node:test";
import assert from "node:assert/strict";

import { buildMosaicModel, layoutMosaic, nodeStats, squarify, type LeafHistoryRow } from "./period-mosaic";

const months = Array.from({ length: 14 }, (_, k) => {
  const d = new Date(Date.UTC(2025, 5 + k, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
});

function row(category: string, subcategory: string, values: number[], largest: number | null = null): LeafHistoryRow {
  const points: Record<string, [number, number]> = {};
  values.forEach((v, k) => {
    if (v) points[months[k]] = [v, 2];
  });
  return {
    category,
    subcategory,
    color: "#4A9EFF",
    categoryColor: "#4A9EFF",
    points,
    largest: largest ? { payee: "School", amount: largest, date: "2026-07-03" } : null,
  };
}

test("squarify fills the frame exactly with no overlap", () => {
  const frame = { x: 0, y: 0, w: 900, h: 400 };
  const rects = squarify([500, 200, 120, 80, 40, 20, 5], frame);
  const area = rects.reduce((s, r) => s + r.w * r.h, 0);
  assert.ok(Math.abs(area - 900 * 400) < 1);
  for (const r of rects) {
    assert.ok(r.x >= -0.01 && r.y >= -0.01 && r.x + r.w <= 900.01 && r.y + r.h <= 400.01);
  }
  const big = rects[0];
  assert.ok(Math.max(big.w / big.h, big.h / big.w) < 3, "largest tile stays close to square");
});

test("tiny leaves fold into one more tile", () => {
  const rows = [
    row("Household", "Rent", [...new Array(13).fill(3000), 3000]),
    row("Household", "Cleaning", [...new Array(13).fill(30), 30]),
    row("Household", "Bulbs", [...new Array(13).fill(25), 25]),
    row("Household", "Keys", [...new Array(13).fill(20), 20]),
  ];
  const model = buildMosaicModel({ rows, keys: months, granularity: "month" });
  const { tiles } = layoutMosaic(model, 600, 300);
  assert.equal(tiles.filter((t) => t.id.endsWith("__more")).length, 1);
  assert.equal(tiles.find((t) => t.id.endsWith("__more"))!.members.length, 3);
});

test("stats compare against last period, the yearly average and the same month last year", () => {
  const values = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 80, 200];
  const model = buildMosaicModel({ rows: [row("Shopping", "Tech", values)], keys: months, granularity: "month" });
  const node = model.leaves[0];
  const s = nodeStats(node, model.leaves, model, "$");
  assert.equal(s.amount, 200);
  assert.equal(s.prev, 80);
  assert.ok(Math.abs((s.prevDelta ?? 0) - 1.5) < 1e-9);
  assert.ok(Math.abs((s.avg ?? 0) - (100 * 11 + 80) / 12) < 1e-9);
  assert.equal(s.cycle, 100);
  assert.equal(s.insight.tone, "up");
  assert.equal(s.annualGap, null, "one spike is not a yearly run rate");
  assert.match(s.insight.text, /single spike/);
});

test("a sustained rise is projected over a year", () => {
  const values = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 200, 200];
  const model = buildMosaicModel({ rows: [row("Shopping", "Tech", values)], keys: months, granularity: "month" });
  const s = nodeStats(model.leaves[0], model.leaves, model, "$");
  assert.ok((s.annualGap ?? 0) > 900);
  assert.match(s.insight.text, /second month running/);
});

test("one dominant charge reads as a one-off", () => {
  const values = [...new Array(13).fill(100), 2000];
  const model = buildMosaicModel({ rows: [row("Education", "Tuition", values, 1800)], keys: months, granularity: "month" });
  const s = nodeStats(model.leaves[0], model.leaves, model, "$");
  assert.equal(s.insight.tone, "oneoff");
});

test("a running month is judged on pace", () => {
  const values = [...new Array(13).fill(100), 50];
  const model = buildMosaicModel({ rows: [row("Food", "Groceries", values)], keys: months, granularity: "month", progress: 0.5 });
  const s = nodeStats(model.leaves[0], model.leaves, model, "$");
  assert.equal(s.pace, 100);
  assert.equal(s.insight.tone, "flat");
});
