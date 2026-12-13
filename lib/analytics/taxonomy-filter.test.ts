import assert from "node:assert/strict";
import test from "node:test";
import {
  compressLeaves,
  parseTaxonomyParam,
  selectedLeafKeys,
  taxonomyParam,
  taxonomySummary,
  toggleLeaves,
  type TaxonomyTree,
} from "./taxonomy-filter";

const tree: TaxonomyTree = {
  categories: [
    {
      id: 1,
      name: "Travel",
      subs: [
        { id: 10, name: "Flights", labels: ["Work", ""] },
        { id: 11, name: "Hotels", labels: [] },
      ],
      labels: [],
    },
    { id: 2, name: "Tax", subs: [], labels: [] },
  ],
};

test("selecting every Travel leaf collapses to the category", () => {
  const pick = toggleLeaves(tree, { c: [], s: [], l: [] }, [
    "l:10\u001fWork",
    "l:10\u001f",
    "s:11",
  ]);
  assert.deepEqual(pick, { c: [1], s: [], l: [] });
  assert.equal(taxonomySummary(tree, pick), "Travel");
});

test("selecting both labels of a subcategory collapses to the subcategory", () => {
  let pick = toggleLeaves(tree, { c: [], s: [], l: [] }, ["l:10\u001fWork", "l:10\u001f"]);
  assert.deepEqual(pick, { c: [], s: [10], l: [] });
  assert.equal(taxonomySummary(tree, pick), "Flights");
  pick = toggleLeaves(tree, pick, ["l:10\u001fWork"]);
  assert.deepEqual(pick, { c: [], s: [], l: [[10, ""]] });
  assert.equal(taxonomySummary(tree, pick), "Unlabeled");
});

test("a category with no children is its own leaf", () => {
  const pick = toggleLeaves(tree, { c: [], s: [], l: [] }, ["c:2"]);
  assert.deepEqual(pick, { c: [2], s: [], l: [] });
  assert.equal(selectedLeafKeys(tree, pick).has("c:2"), true);
});

test("taxonomy param round-trips and rejects junk", () => {
  const raw = taxonomyParam({ c: [2, 1], s: [], l: [[10, "Work"]] });
  assert.equal(raw, '{"c":[1,2],"s":[],"l":[[10,"Work"]]}');
  assert.deepEqual(parseTaxonomyParam(raw), { c: [1, 2], s: [], l: [[10, "Work"]] });
  assert.equal(parseTaxonomyParam('{"c":["Travel"]}'), null);
  assert.equal(parseTaxonomyParam(""), null);
  assert.equal(compressLeaves(tree, new Set()).c.length, 0);
});
