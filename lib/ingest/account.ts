import "server-only";
import { and, eq } from "drizzle-orm";

import { db, resilientQuery } from "@/lib/db";
import { accounts } from "@/lib/db/schema";
import { df, ef } from "@/lib/crypto/encryption";
import { logServerError } from "@/lib/safe-error";

/** What a statement says about the account it belongs to. */
export type AccountMeta = {
  institution_name: string | null;
  account_type: "checking" | "savings" | "credit" | "investment" | "unknown";
  card_network: string | null;
  primary_currency: string;
  country_iso: string | null;
  statement_period_start: string | null;
  statement_period_end: string | null;
  masked_last_four: string | null;
  /** The document is a month-to-date view, not a closed statement. */
  interim?: boolean;
  /** The "as of" date printed on a month-to-date view. */
  as_of?: string | null;
};

function normInstitution(s: string | null | undefined): string {
  return (s ?? "").trim().toLowerCase();
}

function lastFourFromStoredMasked(masked: string | null | undefined): string | undefined {
  if (!masked) return undefined;
  const digits = masked.replace(/\D/g, "");
  if (digits.length < 2) return undefined;
  return digits.slice(-4);
}

type AccountPickRow = {
  id: string;
  maskedNumber: string | null;
  cardNetwork: string | null;
  accountType: string;
  institutionName: string | null;
};

/**
 * Multi-tier account matching. Each tier is strictly gated - we never
 * fall through to a looser match if a tighter one was possible.
 *
 * Tier 1: exact type + exact last-four digits (narrow by exact mask / institution / network when ambiguous)
 * Tier 2: exact type + same institution (only when statement has NO last-four)
 * Tier 3: exact type, single candidate (only when statement has NO last-four)
 *
 * Returns undefined → caller MUST create a new account.
 */
function pickAccountForStatement(
  rows: AccountPickRow[],
  meta: {
    account_type: string;
    institution_name?: string | null | undefined;
    card_network?: string | null | undefined;
  },
  statementLastFour: string | undefined,
): AccountPickRow | undefined {
  const sameType = (a: AccountPickRow) => a.accountType === meta.account_type;

  // Tier 1: type + last-four match
  if (statementLastFour) {
    const byDigits = rows.filter(
      (a) => sameType(a) && lastFourFromStoredMasked(a.maskedNumber) === statementLastFour,
    );
    if (byDigits.length === 0) {
      // Last-four present but no match - distinct account; do not fall through.
      return undefined;
    }
    if (byDigits.length === 1) return byDigits[0];

    // Multiple cards can share last-four with different stored mask strings.
    // Never pick an arbitrary sibling - narrow, else create/recheck by exact mask.
    const exactMask = `••••${statementLastFour}`;
    let candidates = byDigits.filter((a) => a.maskedNumber === exactMask);
    if (candidates.length === 0) candidates = byDigits;
    if (candidates.length === 1) return candidates[0];

    const inst = normInstitution(meta.institution_name);
    if (inst) {
      const byInst = candidates.filter((a) => normInstitution(a.institutionName) === inst);
      if (byInst.length === 1) return byInst[0];
      if (byInst.length > 1) candidates = byInst;
    }

    const network = (meta.card_network ?? "").trim().toLowerCase();
    if (network) {
      const byNet = candidates.filter(
        (a) => (a.cardNetwork ?? "").trim().toLowerCase() === network,
      );
      if (byNet.length === 1) return byNet[0];
    }

    return undefined;
  }

  // Below: statement has NO last-four digits

  // Tier 2: type + institution, among accounts that also have no mask
  const inst = normInstitution(meta.institution_name);
  if (inst) {
    const byInstNoMask = rows.filter(
      (a) =>
        sameType(a) &&
        normInstitution(a.institutionName) === inst &&
        !lastFourFromStoredMasked(a.maskedNumber),
    );
    if (byInstNoMask.length === 1) return byInstNoMask[0];
  }

  // Tier 3: sole account of this type (no mask on statement → match unmasked)
  const typedNoMask = rows.filter((a) => sameType(a) && !lastFourFromStoredMasked(a.maskedNumber));
  if (typedNoMask.length === 1) return typedNoMask[0];

  return undefined;
}

/** Insert a masked account; on unique race, resolve the winning row by mask. */
async function insertAccountWithMaskRaceRetry(args: {
  userId: string;
  statementId: number;
  meta: AccountMeta;
  cardNetworkFromAi: string | undefined;
  maskedFromAi: string;
}): Promise<string> {
  const { userId, statementId, meta, cardNetworkFromAi, maskedFromAi } = args;
  const type = meta.account_type as
    | "checking"
    | "savings"
    | "credit"
    | "investment"
    | "loan"
    | "unknown";
  try {
    const [newAccount] = await resilientQuery(() =>
      db
        .insert(accounts)
        .values({
          userId,
          accountName:
            ef(meta.institution_name ?? `${meta.primary_currency} Account`) ??
            `${meta.primary_currency} Account`,
          accountType: type,
          cardNetwork: cardNetworkFromAi,
          primaryCurrency: meta.primary_currency,
          countryIso: meta.country_iso ?? undefined,
          institutionName: ef(meta.institution_name ?? null) ?? undefined,
          maskedNumber: maskedFromAi,
        })
        .returning({ id: accounts.id }),
    );
    return newAccount.id;
  } catch (insertErr: unknown) {
    const isDuplicate = insertErr instanceof Error && insertErr.message.includes("unique");
    if (!isDuplicate) throw insertErr;
    const [existing] = await resilientQuery(() =>
      db
        .select({ id: accounts.id, isActive: accounts.isActive })
        .from(accounts)
        .where(
          and(
            eq(accounts.userId, userId),
            eq(accounts.primaryCurrency, meta.primary_currency),
            eq(accounts.accountType, type),
            eq(accounts.maskedNumber, maskedFromAi),
          ),
        )
        .limit(1),
    );
    if (!existing?.id) {
      logServerError(
        `process-statement/${statementId}`,
        new Error("Duplicate account insert but no matching row found after retry"),
      );
      throw new Error("Account creation race: could not resolve account row");
    }
    // Legacy soft-deletes may still hold the mask; reclaim for this statement.
    if (!existing.isActive) {
      await resilientQuery(() =>
        db
          .update(accounts)
          .set({ isActive: true, updatedAt: new Date() })
          .where(and(eq(accounts.id, existing.id), eq(accounts.userId, userId))),
      );
    }
    return existing.id;
  }
}

/** File names like ACC_TXN / CC_TXN say what kind of account an export is from. */
export function applyFileNameAccountType(meta: AccountMeta, fileName: string): AccountMeta {
  const upper = fileName.toUpperCase();
  // ACC_TXN first: it contains "CC_TXN".
  const isAccount = /\bACC[_\s]?TXN\b|ACCOUNT[_\s]?TXN|ACCOUNT[_\s]?STATEMENT/i.test(upper);
  const isCard = !isAccount && /\bCC[_\s]?TXN\b|CARD[_\s]?TXN|CREDIT[_\s]?CARD/i.test(upper);
  if (isAccount && (meta.account_type === "credit" || meta.account_type === "unknown")) {
    return { ...meta, account_type: "checking" };
  }
  if (isCard && (meta.account_type === "checking" || meta.account_type === "unknown")) {
    return { ...meta, account_type: "credit" };
  }
  return meta;
}

/** Find the account this statement belongs to, or create it. */
export async function resolveAccount(
  userId: string,
  statementId: number,
  meta: AccountMeta,
): Promise<string> {
  const lastFourDigits = (() => {
    const raw = meta.masked_last_four;
    if (raw == null) return undefined;
    const digits = String(raw).replace(/\D/g, "");
    if (digits.length < 2) return undefined;
    return digits.slice(-4);
  })();
  const maskedFromAi = lastFourDigits ? `••••${lastFourDigits}` : undefined;
  const cardNetworkFromAi = meta.card_network ?? undefined;

  const currencyAccountsRaw = await resilientQuery(() =>
    db
      .select({
        id: accounts.id,
        maskedNumber: accounts.maskedNumber,
        cardNetwork: accounts.cardNetwork,
        accountType: accounts.accountType,
        institutionName: accounts.institutionName,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          eq(accounts.primaryCurrency, meta.primary_currency),
          eq(accounts.isActive, true),
        ),
      ),
  );

  // institution_name is encrypted at rest; decrypt before account matching.
  const currencyAccounts = currencyAccountsRaw.map((a) => ({
    ...a,
    institutionName: df(a.institutionName),
  }));

  const picked = pickAccountForStatement(currencyAccounts, meta, lastFourDigits);
  if (picked) {
    const updates: Record<string, string> = {};
    if (maskedFromAi && !picked.maskedNumber) updates.maskedNumber = maskedFromAi;
    if (cardNetworkFromAi && !picked.cardNetwork) updates.cardNetwork = cardNetworkFromAi;
    if (meta.institution_name && !picked.institutionName) {
      updates.institutionName = ef(meta.institution_name) ?? meta.institution_name;
    }
    if (Object.keys(updates).length > 0) {
      await resilientQuery(() =>
        db
          .update(accounts)
          .set({ ...updates, updatedAt: new Date() })
          .where(and(eq(accounts.id, picked.id), eq(accounts.userId, userId))),
      ).catch((err) => logServerError(`process-statement/${statementId}/account-update`, err));
    }
    return picked.id;
  }

  // Race recheck is only safe with a masked number (unique key). Without one,
  // a bare type+currency recheck would steal an unrelated sibling account.
  if (maskedFromAi) {
    const recheck = await resilientQuery(() =>
      db
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            eq(accounts.userId, userId),
            eq(accounts.primaryCurrency, meta.primary_currency),
            eq(accounts.accountType, meta.account_type),
            eq(accounts.maskedNumber, maskedFromAi),
          ),
        )
        .limit(1),
    );
    if (recheck.length > 0) return recheck[0]!.id;
    return insertAccountWithMaskRaceRetry({ userId, statementId, meta, cardNetworkFromAi, maskedFromAi });
  }

  const [newAccount] = await resilientQuery(() =>
    db
      .insert(accounts)
      .values({
        userId,
        accountName:
          ef(meta.institution_name ?? `${meta.primary_currency} Account`) ??
          `${meta.primary_currency} Account`,
        accountType: meta.account_type,
        cardNetwork: cardNetworkFromAi,
        primaryCurrency: meta.primary_currency,
        countryIso: meta.country_iso ?? undefined,
        institutionName: ef(meta.institution_name ?? null) ?? undefined,
        maskedNumber: undefined,
      })
      .returning({ id: accounts.id }),
  );
  return newAccount!.id;
}
