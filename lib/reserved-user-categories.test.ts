import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isImmutableCategoryName } from "./reserved-user-categories";

describe("isImmutableCategoryName", () => {
  it("locks the six top-level names, ignoring case and surrounding space", () => {
    for (const name of ["Travel", " shopping ", "HOUSEHOLD", "Education", "Tax", "Entertainment"]) {
      assert.equal(isImmutableCategoryName(name), true);
    }
  });

  it("leaves other names and subcategories free", () => {
    for (const name of ["Gifts & Donations", "Flights", "Other Misc", "Card Payments", "Healthcare", ""]) {
      assert.equal(isImmutableCategoryName(name), false);
    }
  });
});
