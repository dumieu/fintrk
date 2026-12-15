import type Stripe from "stripe";

import { subscriptionIdFromInvoice } from "../stripe-invoice";

type Reference = string | { id: string } | null | undefined;

function id(ref: Reference) {
  return typeof ref === "string" ? ref : ref?.id;
}

type ProPrice = { lookup: string; pinned?: string };

/** The customer must be expanded. Never infer ownership from the subscription alone. */
export function verifiedProItem(
  sub: Stripe.Subscription,
  owner: { userId: string; customerId: string; subscriptionId: string },
  prices: Record<"month" | "year", ProPrice>,
): Stripe.SubscriptionItem | null {
  const customer = sub.customer;
  if (
    sub.id !== owner.subscriptionId || !sub.livemode || sub.status !== "active" ||
    sub.pause_collection !== null || sub.ended_at !== null ||
    typeof customer === "string" || customer.deleted || !customer.livemode ||
    customer.id !== owner.customerId ||
    (customer.metadata.clerkUserId || customer.metadata.user_id) !== owner.userId ||
    (customer.metadata.user_id && customer.metadata.user_id !== owner.userId) ||
    (customer.metadata.app && customer.metadata.app !== "fintrk") ||
    sub.metadata.clerkUserId !== owner.userId ||
    sub.metadata.app !== "fintrk" || sub.metadata.plan !== "pro" ||
    sub.items.has_more || sub.items.data.length !== 1
  ) return null;

  const item = sub.items.data[0];
  const price = item.price;
  const interval = price.recurring?.interval;
  if (
    item.subscription !== sub.id || !price.id || !price.livemode || price.currency !== "usd" ||
    price.recurring?.interval_count !== 1 || (interval !== "month" && interval !== "year")
  ) return null;

  const { lookup, pinned } = prices[interval];
  // Catalog upgrades move the lookup key but leave existing subscribers on tagged prices.
  const grandfathered = price.metadata.app === "fintrk" && price.metadata.fintrk === lookup;
  return price.id === pinned || price.lookup_key === lookup || grandfathered ? item : null;
}

// Work in Stripe seconds until the public window boundary. Clamp each month
// independently from the original UTC anchor so Jan 31 -> Feb 28 -> Mar 31.
function shiftMonth(seconds: number, offset: number): number {
  const date = new Date(seconds * 1000);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + offset + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.getTime() / 1000;
}

function monthIndex(seconds: number) {
  const date = new Date(seconds * 1000);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

/** Only unambiguous recurring service counts, never an invoice total from unrelated lines. */
function matchesService(
  invoice: Stripe.Invoice,
  sub: Stripe.Subscription,
  item: Stripe.SubscriptionItem,
  start: number,
  end: number,
  now: number,
) {
  const paidAt = invoice.status_transitions.paid_at;
  if (
    !invoice.livemode || invoice.status !== "paid" || !paidAt || paidAt < 0 || paidAt > now ||
    !(invoice.amount_paid > 0) || invoice.amount_paid !== invoice.amount_due ||
    invoice.amount_remaining !== 0 || (invoice.amount_paid_off_stripe ?? 0) !== 0 ||
    invoice.post_payment_credit_notes_amount !== 0 || invoice.pre_payment_credit_notes_amount !== 0 ||
    !(invoice.total > 0) || invoice.currency !== item.price.currency ||
    id(invoice.customer) !== id(sub.customer) || subscriptionIdFromInvoice(invoice) !== sub.id ||
    !["subscription_create", "subscription_cycle", "subscription_update"].includes(invoice.billing_reason ?? "") ||
    invoice.lines.has_more || invoice.lines.data.length !== 1
  ) return false;

  const line = invoice.lines.data[0];
  const details = line.parent?.subscription_item_details;
  return line.invoice === invoice.id && line.amount > 0 && line.currency === invoice.currency &&
    line.parent?.type === "subscription_item_details" && details?.proration === false &&
    details.subscription === sub.id && details.subscription_item === item.id &&
    (!line.subscription || id(line.subscription) === sub.id) &&
    id(line.pricing?.price_details?.price) === item.price.id &&
    line.period.start === start && line.period.end === end;
}

/** Identify the exact receipts to verify. One annual receipt can cover both months. */
export function requiredInvoices(
  sub: Stripe.Subscription,
  item: Stripe.SubscriptionItem,
  invoices: Stripe.Invoice[],
  nowMs: number,
) {
  const now = nowMs / 1000;
  const { current_period_start: from, current_period_end: until } = item;
  if (!(from <= now && now < until)) return null;

  const anchor = sub.billing_cycle_anchor;
  const offset = monthIndex(from) - monthIndex(anchor);
  const boundary = (n: number) => shiftMonth(anchor, offset + n);
  const term = item.price.recurring?.interval === "year" ? 12 : 1;
  if (from !== boundary(0) || until !== boundary(term)) return null;

  let month = 0;
  while (month + 1 < term && boundary(month + 1) <= now) month++;
  const start = boundary(month);
  const end = boundary(month + 1);
  const previous = month === 0 ? boundary(-term) : from;
  if (!(previous >= sub.start_date) || previous < (sub.trial_end ?? 0)) return null;

  const receipt = (a: number, b: number) =>
    invoices.find((invoice) => matchesService(invoice, sub, item, a, b, now));
  const current = receipt(from, until);
  const prior = month === 0 ? receipt(previous, from) : current;
  if (!current || !prior) return null;

  // A delayed first collection cannot backdate the month of paid membership.
  const paidAt = prior.status_transitions.paid_at;
  if (!paidAt || shiftMonth(Math.max(previous, paidAt), 1) > now) return null;
  return {
    window: { start: start * 1000, end: end * 1000 },
    invoices: prior === current ? [current] : [prior, current],
  };
}

/** Paid invoices stay paid after refunds and chargebacks. Verify the underlying funds. */
export function hasSettledCharge(invoice: Stripe.Invoice, payments: Stripe.ApiList<Stripe.InvoicePayment>) {
  if (payments.has_more || payments.data.length !== 1) return false;
  const entry = payments.data[0];
  if (
    !entry.livemode || entry.status !== "paid" || id(entry.invoice) !== invoice.id ||
    entry.amount_paid !== invoice.amount_paid || entry.currency !== invoice.currency ||
    !entry.status_transitions.paid_at ||
    entry.status_transitions.paid_at > (invoice.status_transitions.paid_at ?? 0)
  ) return false;

  const payment = entry.payment;
  let charge;
  if (payment.type === "charge") {
    charge = payment.charge;
  } else if (payment.type === "payment_intent") {
    const intent = payment.payment_intent;
    if (!intent || typeof intent === "string" || intent.status !== "succeeded") return false;
    charge = intent.latest_charge;
  }
  return !!charge && typeof charge !== "string" && charge.livemode && charge.status === "succeeded" &&
    charge.paid && charge.captured && charge.amount_captured === invoice.amount_paid &&
    id(charge.customer) === id(invoice.customer) && charge.currency === invoice.currency &&
    charge.disputed === false && charge.refunded === false && charge.amount_refunded === 0;
}
