import assert from "node:assert/strict";
import test from "node:test";
import { scratchpadHandleLeftPx, scratchpadTopPx } from "./scratchpad-layout";

test("a closed scratchpad peeks from the left edge", () => {
  assert.equal(scratchpadHandleLeftPx({ open: false, panelWidthPx: 400 }), -16);
});

test("an open scratchpad rides its own drawer", () => {
  assert.equal(scratchpadHandleLeftPx({ open: true, panelWidthPx: 400, railSeamPx: 700 }), 400 - 40 + 16);
});

test("a closed scratchpad rides an open Insights panel", () => {
  assert.equal(scratchpadHandleLeftPx({ open: false, panelWidthPx: 400, railSeamPx: 560 }), 560 - 40 + 16);
});

test("the handle sits under another left tile", () => {
  assert.equal(
    scratchpadTopPx({ lowestOtherBottom: 420, viewportHeight: 900 }),
    428,
  );
});
