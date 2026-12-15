import "server-only";

import { clerkClient } from "@clerk/nextjs/server";

import { isBillingExemptAccount, isBillingExemptUserId } from "@/lib/billing-exempt";
import { readPlanMetadata } from "@/lib/entitlement";
import { logServerError } from "@/lib/safe-error";
import {
  getStripe,
  PRICE_ENV_ANNUAL,
  PRICE_ENV_MONTHLY,
  PRICE_LOOKUP_ANNUAL,
  PRICE_LOOKUP_MONTHLY,
  PRO_PLAN,
} from "@/lib/stripe";
import { operatorEditionWindow } from "./cadence";
import { hasSettledCharge, requiredInvoices, verifiedProItem } from "./paid-period";

/** Current paid subscription month in UTC milliseconds, [start, end). No demo or trial access. */
export async function paidEditionWindow(userId: string): Promise<{ start: number; end: number } | null> {
  if (!userId) return null;
  if (isBillingExemptUserId(userId)) return operatorWindow(userId);

  try {
    const user = await (await clerkClient()).users.getUser(userId);
    const { plan, planStatus } = readPlanMetadata(user.publicMetadata);
    const { stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId } = user.privateMetadata;
    if (
      user.id !== userId || plan !== PRO_PLAN || planStatus !== "active" ||
      typeof customerId !== "string" || !customerId.startsWith("cus_") ||
      typeof subscriptionId !== "string" || !subscriptionId.startsWith("sub_")
    ) return null;

    const stripe = getStripe();
    const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ["customer"] });
    const item = verifiedProItem(sub, { userId, customerId, subscriptionId }, {
      month: { lookup: PRICE_LOOKUP_MONTHLY, pinned: process.env[PRICE_ENV_MONTHLY]?.trim() },
      year: { lookup: PRICE_LOOKUP_ANNUAL, pinned: process.env[PRICE_ENV_ANNUAL]?.trim() },
    });
    if (!item) return null;

    const invoices = await stripe.invoices.list({
      customer: customerId,
      subscription: subscriptionId,
      status: "paid",
      limit: 12,
    });
    const required = requiredInvoices(sub, item, invoices.data, Date.now());
    if (!required) return null;

    const settled = await Promise.all(required.invoices.map(async (invoice) => {
      const payments = await stripe.invoicePayments.list({
        invoice: invoice.id,
        status: "paid",
        limit: 2,
        expand: ["data.payment.payment_intent.latest_charge", "data.payment.charge"],
      });
      return hasSettledCharge(invoice, payments);
    }));

    return settled.every(Boolean) && Date.now() < required.window.end ? required.window : null;
  } catch (err) {
    logServerError("edition_billing", err);
    return null;
  }
}

/** Live email must still match. Stripe is never consulted for this one account. */
async function operatorWindow(userId: string) {
  try {
    const user = await (await clerkClient()).users.getUser(userId);
    const email = user.primaryEmailAddress?.emailAddress ?? null;
    if (!isBillingExemptAccount(user.id, email)) return null;
    return operatorEditionWindow(Date.now());
  } catch (err) {
    logServerError("edition_billing", err);
    return null;
  }
}
