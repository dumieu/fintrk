import assert from "node:assert/strict";
import test from "node:test";

import { fitFloatingCard } from "./smart-tooltip-position";

test("the card stays inside the viewport at every anchor", () => {
  const vw = 1280;
  const vh = 800;
  const width = 412;
  const height = 560;
  for (let x = -40; x <= vw + 40; x += 40) {
    for (let y = -40; y <= vh + 40; y += 40) {
      const box = fitFloatingCard({
        anchorLeft: x,
        anchorRight: x + 28,
        clientY: y,
        width,
        height,
        viewportWidth: vw,
        viewportHeight: vh,
      });
      assert.ok(box.left >= 10, `left ${box.left} at ${x},${y}`);
      assert.ok(box.top >= 10, `top ${box.top} at ${x},${y}`);
      assert.ok(box.left + box.width <= vw - 10, `right ${box.left + box.width} at ${x},${y}`);
      assert.ok(box.top + box.height <= vh - 10, `bottom ${box.top + box.height} at ${x},${y}`);
    }
  }
});

test("a bar on the right edge flips the card to the left", () => {
  const box = fitFloatingCard({
    anchorLeft: 1100,
    anchorRight: 1140,
    clientY: 240,
    width: 412,
    height: 480,
    viewportWidth: 1280,
    viewportHeight: 900,
  });
  assert.ok(box.left + box.width <= 1100);
  assert.equal(box.width, 412);
  assert.equal(box.height, 480);
});

test("a bar on the left edge keeps the card on the right", () => {
  const box = fitFloatingCard({
    anchorLeft: 48,
    anchorRight: 80,
    clientY: 240,
    width: 412,
    height: 480,
    viewportWidth: 1280,
    viewportHeight: 900,
  });
  assert.ok(box.left >= 80);
});

test("a card taller than the screen is shrunk and pinned to the top", () => {
  const box = fitFloatingCard({
    anchorLeft: 400,
    anchorRight: 440,
    clientY: 700,
    width: 412,
    height: 2000,
    viewportWidth: 1100,
    viewportHeight: 700,
  });
  assert.equal(box.top, 10);
  assert.equal(box.height, 680);
  assert.ok(box.top + box.height <= 690);
  assert.ok(box.left + box.width <= 1090);
});

test("a card wider than the screen is pinned to the left margin", () => {
  const box = fitFloatingCard({
    anchorLeft: 200,
    anchorRight: 240,
    clientY: 200,
    width: 900,
    height: 300,
    viewportWidth: 500,
    viewportHeight: 800,
  });
  assert.equal(box.left, 10);
  assert.equal(box.width, 480);
  assert.ok(box.top + box.height <= 790);
});
