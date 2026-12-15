import "server-only";

import { auth, currentUser } from "@clerk/nextjs/server";
import { headers } from "next/headers";

import { isBillingExemptAccount, isBillingExemptUserId } from "@/lib/billing-exempt";
import { isProMetadata, planFromSessionClaims, readPlanMetadata } from "@/lib/entitlement";

/**
 * FinTRK Pro plan, billed directly through Stripe (see lib/stripe.ts). Plan
 * state lives on the Clerk user's publicMetadata, written by the Stripe webhook
 * (/api/webhooks/stripe). Trialing users count as Pro, so the 7-day trial lifts
 * the wall and it re-engages when the subscription lapses.
 */
export const PRO_PLAN = "pro";

/**
 * Dev escape hatch. Set `FINTRK_BILLING_ENFORCED=false` to disable the paywall
 * locally (still requires a signed-in session). Production leaves this unset.
 */
export function billingEnforced(): boolean {
  return process.env.FINTRK_BILLING_ENFORCED !== "false";
}

/**
 * Public /demo only: honor `x-fintrk-demo` when there is no Clerk session.
 * Signed-in callers must never forge Pro access (or pin identity) via that header.
 */
async function isUnauthenticatedDemoRequest(): Promise<boolean> {
  try {
    const h = await headers();
    if (h.get("x-fintrk-demo") !== "1") return false;
    const { userId } = await auth();
    return !userId;
  } catch {
    return false;
  }
}

/**
 * True when the current request may use the (Pro-only) authenticated app:
 * an active subscription or trial, the public demo, or when enforcement is off.
 * Fast path reads the session claim; falls back to live publicMetadata.
 */
export async function hasProAccess(): Promise<boolean> {
  if (!billingEnforced()) return true;
  if (await isUnauthenticatedDemoRequest()) return true;

  const { userId, sessionClaims } = await auth();
  if (!userId) return false;

  if (isProMetadata(planFromSessionClaims(sessionClaims)) && !isBillingExemptUserId(userId)) return true;

  const known = liveProGrants.get(userId);
  if (known && known > Date.now()) return true;

  let granted = false;
  try {
    const user = await currentUser();
    // Single-account operator bypass (dumieu@gmail.com only). Verified with live email.
    granted = isBillingExemptUserId(userId)
      ? isBillingExemptAccount(user?.id, user?.primaryEmailAddress?.emailAddress ?? null)
      : isProMetadata(user?.publicMetadata);
  } catch {
    return false;
  }
  if (granted) {
    if (liveProGrants.size > 500) liveProGrants.clear();
    liveProGrants.set(userId, Date.now() + LIVE_GRANT_TTL_MS);
  }
  return granted;
}

/**
 * Positive answers from the live Clerk lookup, per warm server instance. Saves a
 * Clerk API round trip on every API call; a lapse is picked up within the TTL.
 */
const liveProGrants = new Map<string, number>();
const LIVE_GRANT_TTL_MS = 5 * 60_000;

export interface PlanState {
  isPro: boolean;
  status: string | null;
  renewsAt: number | null;
  /** Has a Stripe customer => can open the billing portal to manage/cancel. */
  manageable: boolean;
  /** The single operator account. Full access does not depend on Stripe. */
  operator: boolean;
}

/** Full plan snapshot for the billing page (reads live Clerk metadata). */
export async function getPlanState(): Promise<PlanState> {
  try {
    const user = await currentUser();
    if (!user) return { isPro: false, status: null, renewsAt: null, manageable: false, operator: false };
    const meta = readPlanMetadata(user.publicMetadata);
    const stripeCustomerId = (user.privateMetadata as Record<string, unknown> | null)?.[
      "stripeCustomerId"
    ];
    const operator = isBillingExemptAccount(
      user.id,
      user.primaryEmailAddress?.emailAddress ?? null,
    );
    return {
      isPro: operator || isProMetadata(user.publicMetadata),
      status: meta.planStatus ?? null,
      renewsAt: meta.planRenewsAt ?? null,
      manageable: typeof stripeCustomerId === "string" && stripeCustomerId.length > 0,
      operator,
    };
  } catch {
    return { isPro: false, status: null, renewsAt: null, manageable: false, operator: false };
  }
}
