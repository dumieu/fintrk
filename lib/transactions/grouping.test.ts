import { test } from "node:test";
import assert from "node:assert/strict";
import { amountScaleFor, buildGroups, categoryKey, rangeBetween, type GroupableTxn } from "./grouping";

let seq = 0;
function txn(partial: Partial<GroupableTxn>): GroupableTxn {
  seq += 1;
  return {
    id: `t${seq}`,
    postedDate: "2026-06-12",
    baseAmount: "-10.00",
    categoryName: "Shopping",
    subcategoryName: "Apparel",
    merchantName: "Nike",
    rawDescription: "NIKE STORE",
    ...partial,
  };
}

test("day groups follow the row order and add up money out and in", () => {
  const rows = [
    txn({ postedDate: "2026-06-12", baseAmount: "-20.50" }),
    txn({ postedDate: "2026-06-12", baseAmount: "100", categoryName: "Income", subcategoryName: "Salary" }),
    txn({ postedDate: "2026-06-11", baseAmount: "-5" }),
  ];
  const groups = buildGroups(rows, "day", new Date(2026, 5, 12));
  assert.equal(groups.length, 2);
  assert.equal(groups[0].title, "Fri 12 Jun 2026");
  assert.equal(groups[0].hint, "Today");
  assert.equal(groups[0].out, 20.5);
  assert.equal(groups[0].in, 100);
  assert.equal(groups[1].hint, "Yesterday");
  assert.deepEqual(groups[0].parts, [{ category: "Shopping", subcategory: null, value: 20.5 }]);
});

test("month groups are titled with the month and year", () => {
  const groups = buildGroups(
    [txn({ postedDate: "2026-05-30" }), txn({ postedDate: "2026-05-02" }), txn({ postedDate: "2026-04-28" })],
    "month",
    new Date(2026, 4, 15),
  );
  assert.deepEqual(groups.map((g) => g.title), ["May 2026", "April 2026"]);
  assert.equal(groups[0].hint, "This month");
  assert.equal(groups[0].rows.length, 2);
});

test("category groups ignore case and split money out by subcategory", () => {
  const groups = buildGroups(
    [
      txn({ baseAmount: "-30", subcategoryName: "Apparel" }),
      txn({ baseAmount: "-70", categoryName: "shopping", subcategoryName: "Technology" }),
      txn({ baseAmount: "-1", categoryName: null, subcategoryName: null }),
    ],
    "category",
  );
  assert.equal(groups.length, 2);
  assert.equal(groups[0].categoryName, "Shopping");
  assert.deepEqual(groups[0].parts.map((p) => [p.subcategory, p.value]), [["Technology", 70], ["Apparel", 30]]);
  assert.equal(groups[1].title, "Uncategorized");
});

test("subcategory groups split one category by its subcategories", () => {
  const groups = buildGroups(
    [
      txn({ subcategoryName: "Apparel" }),
      txn({ subcategoryName: "Apparel" }),
      txn({ subcategoryName: "Technology" }),
      txn({ subcategoryName: null }),
    ],
    "subcategory",
  );
  assert.deepEqual(groups.map((g) => [g.title, g.rows.length]), [["Apparel", 2], ["Technology", 1], ["Shopping", 1]]);
});

test("merchant groups fall back to the description, and a repeated key gets its own group", () => {
  const groups = buildGroups(
    [
      txn({ merchantName: "Nike" }),
      txn({ merchantName: null, rawDescription: "ATM 123" }),
      txn({ merchantName: "nike" }),
    ],
    "merchant",
  );
  assert.deepEqual(groups.map((g) => g.title), ["Nike", "ATM 123", "nike"]);
  assert.equal(new Set(groups.map((g) => g.key)).size, 3);
});

test("no grouping returns one group with every row", () => {
  const groups = buildGroups([txn({}), txn({})], "none");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].rows.length, 2);
  assert.deepEqual(buildGroups([], "day"), []);
});

test("the size scale ignores one very large payment", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ baseAmount: String(-(i + 1)) }));
  rows.push({ baseAmount: "-50000" });
  assert.equal(amountScaleFor(rows), 39);
  assert.equal(amountScaleFor([]), 0);
  assert.equal(amountScaleFor([{ baseAmount: "0" }, { baseAmount: "x" }]), 0);
});

test("a range is inclusive in either direction and empty for an unknown id", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(rangeBetween(ids, "b", "d"), ["b", "c", "d"]);
  assert.deepEqual(rangeBetween(ids, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeBetween(ids, "a", "zz"), []);
});

test("category keys match regardless of case and spacing", () => {
  assert.equal(categoryKey(" Shopping "), categoryKey("shopping"));
  assert.equal(categoryKey(null), categoryKey("  "));
});
