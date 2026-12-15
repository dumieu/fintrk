import assert from "node:assert/strict";
import test from "node:test";
import type Stripe from "stripe";

import { hasSettledCharge, requiredInvoices, verifiedProItem } from "./paid-period";

const owner = { customerId: "cus_a", subscriptionId: "sub_a", userId: "user_a" };
const prices = {
  month: { lookup: "fintrk_pro_monthly" },
  year: { lookup: "fintrk_pro_annual" },
};
const ms = (day: string) => Date.parse(`${day}T23:45:12Z`);
const seconds = (day: string) => ms(day) / 1000;

function subscription(from = "2026-02-28", until = "2026-03-31", interval: "month" | "year" = "month") {
  return {
    id: owner.subscriptionId,
    livemode: true,
    status: "active",
    pause_collection: null,
    ended_at: null,
    start_date: seconds("2026-01-24"),
    trial_end: seconds("2026-01-31"),
    billing_cycle_anchor: seconds("2026-01-31"),
    customer: { id: owner.customerId, livemode: true, metadata: { clerkUserId: owner.userId } },
    metadata: { clerkUserId: owner.userId, app: "fintrk", plan: "pro" },
    items: {
      has_more: false,
      data: [{
        id: "si_a",
        subscription: owner.subscriptionId,
        current_period_start: seconds(from),
        current_period_end: seconds(until),
        price: {
          id: "price_a", currency: "usd", livemode: true, metadata: {},
          lookup_key: prices[interval].lookup, recurring: { interval, interval_count: 1 },
        },
      }],
    },
  } as unknown as Stripe.Subscription;
}

function invoice(from: string, until: string, paid = from) {
  const id = `in_${from}`;
  return {
    id,
    livemode: true,
    status: "paid",
    customer: owner.customerId,
    currency: "usd",
    billing_reason: "subscription_cycle",
    parent: { type: "subscription_details", subscription_details: { subscription: owner.subscriptionId } },
    amount_paid: 698, amount_due: 698, amount_remaining: 0, total: 698,
    pre_payment_credit_notes_amount: 0, post_payment_credit_notes_amount: 0,
    status_transitions: { paid_at: seconds(paid) },
    lines: {
      has_more: false,
      data: [{
        invoice: id, amount: 698, currency: "usd",
        parent: {
          type: "subscription_item_details",
          subscription_item_details: { subscription: owner.subscriptionId, subscription_item: "si_a", proration: false },
        },
        pricing: { price_details: { price: "price_a" } },
        period: { start: seconds(from), end: seconds(until) },
      }],
    },
  } as unknown as Stripe.Invoice;
}

const january = () => invoice("2026-01-31", "2026-02-28");
const february = () => invoice("2026-02-28", "2026-03-31");
const annual = () => invoice("2026-01-31", "2027-01-31");

function check(sub: Stripe.Subscription, invoices: Stripe.Invoice[], now = ms("2026-03-15")) {
  const item = verifiedProItem(sub, owner, prices);
  return item && requiredInvoices(sub, item, invoices, now);
}

test("monthly renewal returns half-open UTC milliseconds and restores the 31st", () => {
  const sub = subscription();
  const receipts = [february(), january()];
  const start = ms("2026-02-28");
  const end = ms("2026-03-31");
  assert.equal(check(sub, receipts, start - 1), null);
  assert.deepEqual(check(sub, receipts, start)?.window, { start, end });
  assert.equal(check(sub, receipts, end - 1)?.invoices.length, 2);
  assert.equal(check(sub, receipts, end), null);
});

test("annual coverage unlocks month two, not the trial or the first paid month", () => {
  const sub = subscription("2026-01-31", "2027-01-31", "year");
  assert.equal(check(sub, [annual()], ms("2026-02-28") - 1), null);
  assert.equal(check(sub, [annual()], ms("2026-02-28"))?.invoices.length, 1);
  assert.deepEqual(check(sub, [annual()], ms("2026-04-30"))?.window, {
    start: ms("2026-04-30"), end: ms("2026-05-31"),
  });
  const renewal = subscription("2027-01-31", "2028-01-31", "year");
  const next = invoice("2027-01-31", "2028-01-31");
  const now = ms("2027-02-01");
  assert.equal(check(renewal, [next], now), null);
  assert.equal(check(renewal, [annual(), next], now)?.invoices.length, 2);
});

test("late first payment waits a full calendar month on either plan", () => {
  const threshold = ms("2026-03-05");
  for (const [sub, receipts] of [
    [subscription(), [invoice("2026-01-31", "2026-02-28", "2026-02-05"), february()]],
    [subscription("2026-01-31", "2027-01-31", "year"), [invoice("2026-01-31", "2027-01-31", "2026-02-05")]],
  ] as const) {
    assert.equal(check(sub, [...receipts], threshold - 1), null);
    assert.deepEqual(check(sub, [...receipts], threshold)?.window, {
      start: ms("2026-02-28"), end: ms("2026-03-31"),
    });
  }
});

test("leap February is a full calendar month without drifting in March", () => {
  const sub = subscription("2028-02-29", "2028-03-31");
  const receipts = [invoice("2028-01-31", "2028-02-29"), invoice("2028-02-29", "2028-03-31")];
  assert.deepEqual(check(sub, receipts, ms("2028-02-29"))?.window, {
    start: ms("2028-02-29"), end: ms("2028-03-31"),
  });
});

test("no first month, trial overlap, missing month, gap, or truncated subscription period", () => {
  const sub = subscription();
  assert.equal(check(subscription("2026-01-31", "2026-02-28"), [january()], ms("2026-02-20")), null);
  assert.equal(check(sub, [february()]), null);
  assert.equal(check(sub, [january()]), null);
  assert.equal(check(sub, [invoice("2026-01-31", "2026-02-27"), february()]), null);
  assert.equal(check(subscription("2026-02-28", "2026-03-28"), [january(), invoice("2026-02-28", "2026-03-28")]), null);
  sub.trial_end = seconds("2026-02-01");
  assert.equal(check(sub, [january(), february()]), null);
});

test("only the live active subscription and its owned Pro price qualify", () => {
  for (const patch of [
    { status: "trialing" }, { status: "past_due" }, { status: "canceled" },
    { livemode: false }, { id: "sub_other" }, { pause_collection: {} },
    { customer: owner.customerId }, { customer: { deleted: true } },
    { customer: { livemode: true, id: owner.customerId, metadata: { clerkUserId: "other" } } },
    { metadata: { clerkUserId: "other", app: "fintrk", plan: "pro" } },
  ]) {
    assert.equal(check(Object.assign(subscription(), patch), [january(), february()]), null);
  }
  const sub = subscription();
  const price = sub.items.data[0].price;
  price.lookup_key = null;
  assert.equal(check(sub, [january(), february()]), null);
  price.metadata = { app: "fintrk", fintrk: prices.month.lookup };
  assert.ok(check(sub, [january(), february()]));
  price.recurring!.interval_count = 2;
  assert.equal(check(sub, [january(), february()]), null);
});

test("both receipts must be settled, positive, non-proration service for the exact subscription item", () => {
  const invalidate: ((i: Stripe.Invoice) => void)[] = [
    (i) => { i.status = "open"; },
    (i) => { i.status_transitions.paid_at = null; },
    (i) => { i.status_transitions.paid_at = seconds("2026-04-01"); },
    (i) => { i.customer = "cus_other"; },
    (i) => { i.parent!.subscription_details!.subscription = "sub_other"; },
    (i) => { i.amount_paid = i.amount_due = 0; },
    (i) => { i.amount_paid_off_stripe = 698; },
    (i) => { i.amount_remaining = 1; },
    (i) => { i.post_payment_credit_notes_amount = 1; },
    (i) => { i.lines.data[0].amount = 0; },
    (i) => { i.lines.data[0].parent!.subscription_item_details!.proration = true; },
    (i) => { i.lines.data[0].parent!.subscription_item_details!.subscription_item = "si_other"; },
    (i) => { i.lines.data[0].pricing!.price_details!.price = "price_other"; },
    (i) => { i.lines.data[0].period.start++; },
    (i) => { i.lines.data[0].period.end--; },
  ];
  for (const mutate of invalidate) {
    for (const index of [0, 1]) {
      const receipts = [january(), february()];
      mutate(receipts[index]);
      assert.equal(check(subscription(), receipts), null, String(mutate));
    }
  }
});

test("a paid Stripe invoice alone cannot hide a reversal or unverified payment", () => {
  const receipt = january();
  const charge = {
    livemode: true, status: "succeeded", paid: true, captured: true, amount_captured: 698,
    customer: owner.customerId, currency: "usd", disputed: false, refunded: false, amount_refunded: 0,
  };
  const payments = (latest: unknown) => ({
    has_more: false,
    data: [{
      invoice: receipt.id, status: "paid", amount_paid: 698, currency: "usd", livemode: true,
      status_transitions: { paid_at: receipt.status_transitions.paid_at },
      payment: { type: "payment_intent", payment_intent: { status: "succeeded", latest_charge: latest } },
    }],
  }) as unknown as Stripe.ApiList<Stripe.InvoicePayment>;
  assert.ok(hasSettledCharge(receipt, payments(charge)));
  for (const patch of [
    { refunded: true }, { amount_refunded: 1 }, { disputed: true }, { paid: false },
    { captured: false }, { amount_captured: 697 }, { customer: "cus_other" }, { status: "failed" },
  ]) {
    assert.equal(hasSettledCharge(receipt, payments({ ...charge, ...patch })), false);
  }
  assert.equal(hasSettledCharge(receipt, payments("ch_unexpanded")), false);
  const missing = payments(charge);
  missing.data = [];
  assert.equal(hasSettledCharge(receipt, missing), false);
});
