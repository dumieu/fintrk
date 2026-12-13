import assert from "node:assert/strict";
import test from "node:test";
import { formatNetAmount, netOutflow } from "./net-amount";

test("refunds reduce spend instead of adding to it", () => {
  assert.equal(netOutflow([-100, 30]), 70);
  assert.equal(netOutflow([-3549.88, 2732.76]), 817.12);
});

test("a set that returned more than it spent is a negative net", () => {
  assert.equal(netOutflow([-100, 150]), -50);
  assert.equal(formatNetAmount(-50), "-50.00");
});

test("charges alone equal their positive total", () => {
  assert.equal(netOutflow([-40, -10.5]), 50.5);
  assert.equal(formatNetAmount(50.5), "50.50");
});
