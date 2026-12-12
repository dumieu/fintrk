import { NextRequest, NextResponse } from "next/server";
import { requireAppAuth } from "@/lib/auth-resilient";
import { db, resilientQuery } from "@/lib/db";
import { transactions, accounts, statements, userCategories, merchantWarningRules, merchantLabelRules, doubleChargeWatchlistExclusions, transactionIgnores } from "@/lib/db/schema";
import { eq, and, gte, lte, ilike, or, desc, asc, sql, count, isNull, isNotNull, ne, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { transactionFiltersSchema, updateCategorySchema, deleteTransactionsSchema, patchTransactionSchema } from "@/lib/validations/transaction";
import { logServerError } from "@/lib/safe-error";
import { ef, df } from "@/lib/crypto/encryption";
import { ensureTransactionWarningFlagColumn } from "@/lib/ensure-transaction-warning-flag";
import { ensureTransactionIgnoresTable } from "@/lib/ensure-transaction-ignores";
import { excludeCardPaymentsSql, excludeIgnoredSql } from "@/lib/db/excluded-transactions";
import { eqTransactionMerchantKey, transactionMerchantKey } from "@/lib/transaction-merchant-key";
import {
  findDoubleChargeSuspects,
  summarizeDoubleChargeMerchants,
  doubleChargeMerchantKey,
  type DoubleChargeCandidate,
  type DoubleChargeMerchantSummary,
  type DoubleChargeSuspectMeta,
} from "@/lib/double-charge-suspects";
import { ensureDoubleChargeWatchlistTable } from "@/lib/ensure-double-charge-watchlist";
import { ensureIngestSchema } from "@/lib/ingest/ensure-schema";
import { recordDeletions, recordUserAction, type ActedRow } from "@/lib/ingest/automations";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Reject category ids that do not belong to the session user. */
async function ownedCategoryId(
  userId: string,
  categoryId: number,
): Promise<boolean> {
  const [row] = await resilientQuery(() =>
    db
      .select({ id: userCategories.id })
      .from(userCategories)
      .where(and(eq(userCategories.id, categoryId), eq(userCategories.userId, userId)))
      .limit(1),
  );
  return Boolean(row);
}

/** The fields the pattern engine needs about a row the user is acting on. */
async function actedRow(
  userId: string,
  transactionId: string,
): Promise<(ActedRow & { categoryId: number | null; label: string | null }) | null> {
  const [row] = await resilientQuery(() =>
    db
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        rawDescription: transactions.rawDescription,
        merchantName: transactions.merchantName,
        baseAmount: transactions.baseAmount,
        categoryId: transactions.categoryId,
        label: transactions.label,
      })
      .from(transactions)
      .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
      .limit(1),
  );
  return row ?? null;
}

export async function GET(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;
    await ensureTransactionWarningFlagColumn();
    await ensureTransactionIgnoresTable();

    const params = Object.fromEntries(request.nextUrl.searchParams);
    const parsed = transactionFiltersSchema.safeParse(params);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid filters" }, { status: 400, headers: NO_STORE });
    }

    const f = parsed.data;
    // Ignored transactions are removed from the ledger and every total/count below.
    const conditions = [eq(transactions.userId, userId), excludeIgnoredSql()];

    if (f.flowTheme) {
      const catRows = await resilientQuery(() =>
        db
          .select({ id: userCategories.id })
          .from(userCategories)
          .where(and(
            eq(userCategories.userId, userId),
            eq(userCategories.flowType, f.flowTheme as "inflow" | "outflow" | "savings" | "misc"),
          )),
      );
      const allowedIds = catRows.map((r) => r.id);
      if (allowedIds.length === 0) {
        conditions.push(sql`1 = 0`);
      } else {
        conditions.push(inArray(transactions.categoryId, allowedIds));
      }
    }

    if (f.subcategoryType) {
      const typeRows = await resilientQuery(() =>
        db
          .select({ id: userCategories.id })
          .from(userCategories)
          .where(and(
            eq(userCategories.userId, userId),
            eq(
              userCategories.subcategoryType,
              f.subcategoryType as "discretionary" | "semi-discretionary" | "non-discretionary",
            ),
          )),
      );
      const typeIds = typeRows.map((r) => r.id);
      if (typeIds.length === 0) {
        conditions.push(sql`1 = 0`);
      } else {
        conditions.push(inArray(transactions.categoryId, typeIds));
      }
    }

    if (f.accountId) conditions.push(eq(transactions.accountId, f.accountId));
    if (f.categoryId) conditions.push(eq(transactions.categoryId, f.categoryId));
    if (f.dateFrom) conditions.push(gte(transactions.postedDate, f.dateFrom));
    if (f.dateTo) conditions.push(lte(transactions.postedDate, f.dateTo));
    if (f.countryIso) conditions.push(eq(transactions.countryIso, f.countryIso));

    if (f.accountKind === "credit_card") {
      conditions.push(eq(accounts.accountType, "credit"));
    } else if (f.accountKind === "debit_card") {
      conditions.push(
        and(
          eq(accounts.accountType, "checking"),
          isNotNull(accounts.cardNetwork),
          ne(accounts.cardNetwork, "unknown"),
          ne(accounts.cardNetwork, ""),
          sql`trim(both from ${accounts.cardNetwork}) <> ''`,
        )!,
      );
    } else if (f.accountKind === "checking") {
      conditions.push(
        and(
          eq(accounts.accountType, "checking"),
          or(
            isNull(accounts.cardNetwork),
            eq(accounts.cardNetwork, "unknown"),
            eq(accounts.cardNetwork, ""),
            sql`trim(both from ${accounts.cardNetwork}) = ''`,
          ),
        )!,
      );
    }

    const acctDigits = f.accountNumber?.replace(/\D/g, "") ?? "";
    if (acctDigits.length > 0) {
      conditions.push(ilike(accounts.maskedNumber, `%${acctDigits}%`));
    }
    if (f.amountMin !== undefined) conditions.push(gte(transactions.baseAmount, f.amountMin.toString()));
    if (f.amountMax !== undefined) conditions.push(lte(transactions.baseAmount, f.amountMax.toString()));
    if (f.isRecurring !== undefined) conditions.push(eq(transactions.isRecurring, f.isRecurring === "true"));
    if (f.warningOnly === "true") conditions.push(eq(transactions.warningFlag, true));

    let doubleChargeById: Map<string, DoubleChargeSuspectMeta> | null = null;
    let doubleChargeSuspectMerchants: DoubleChargeMerchantSummary[] | undefined;
    let doubleChargeCandidatesById: Map<string, DoubleChargeCandidate> | null = null;
    if (f.doubleChargeSuspects === "true") {
      await ensureDoubleChargeWatchlistTable();
      const exclusionRows = await resilientQuery(() =>
        db
          .select({ merchantKey: doubleChargeWatchlistExclusions.merchantKey })
          .from(doubleChargeWatchlistExclusions)
          .where(eq(doubleChargeWatchlistExclusions.userId, userId)),
      );
      const excludedMerchantKeys = new Set(exclusionRows.map((r) => r.merchantKey));

      const candidateRows = await resilientQuery(() =>
        db
          .select({
            id: transactions.id,
            postedDate: transactions.postedDate,
            merchantName: transactions.merchantName,
            rawDescription: transactions.rawDescription,
            baseAmount: transactions.baseAmount,
            accountId: transactions.accountId,
            referenceId: transactions.referenceId,
            isRecurring: transactions.isRecurring,
            statementId: transactions.statementId,
          })
          .from(transactions)
          .where(and(eq(transactions.userId, userId), excludeCardPaymentsSql(), excludeIgnoredSql())),
      );
      const candidates = candidateRows as DoubleChargeCandidate[];
      doubleChargeCandidatesById = new Map(candidates.map((r) => [r.id, r]));
      doubleChargeById = findDoubleChargeSuspects(candidates, { excludedMerchantKeys });
      doubleChargeSuspectMerchants = summarizeDoubleChargeMerchants(candidates, doubleChargeById);

      let suspectIds = [...doubleChargeById.keys()];
      if (f.doubleChargeMerchant) {
        const merchantFilter = f.doubleChargeMerchant;
        suspectIds = suspectIds.filter((id) => {
          const row = candidates.find((r) => r.id === id);
          if (!row) return false;
          return doubleChargeMerchantKey(row.merchantName, row.rawDescription) === merchantFilter;
        });
      }
      if (suspectIds.length === 0) {
        conditions.push(sql`1 = 0`);
      } else {
        conditions.push(inArray(transactions.id, suspectIds));
      }
    }

    if (f.search) {
      // note is encrypted at rest, so it is excluded from substring search.
      conditions.push(
        or(
          ilike(transactions.rawDescription, `%${f.search}%`),
          ilike(transactions.merchantName, `%${f.search}%`),
          ilike(transactions.referenceId, `%${f.search}%`),
          ilike(transactions.label, `%${f.search}%`),
        )!,
      );
    }

    const where = and(...conditions);
    const totalsWhere = and(...conditions, excludeCardPaymentsSql());
    const needsAccountJoin = Boolean(f.accountKind || acctDigits.length > 0);

    const txnCategory = alias(userCategories, "txn_category");
    const parentCategory = alias(userCategories, "parent_category");

    const sortCol = {
      posted_date: transactions.postedDate,
      base_amount: transactions.baseAmount,
      merchant_name: transactions.merchantName,
      category: txnCategory.name,
    }[f.sortBy] ?? transactions.postedDate;

    const orderFn = f.sortDir === "asc" ? asc : desc;
    const offset = (f.page - 1) * f.limit;

    const amountAggQuery = () =>
      (needsAccountJoin
        ? db
          .select({
            currency: transactions.baseCurrency,
            creditSum: sql<string>`coalesce(sum(case when cast(${transactions.baseAmount} as numeric) < 0 then cast(${transactions.baseAmount} as numeric) else 0 end), 0)::text`,
            debitSum: sql<string>`coalesce(sum(case when cast(${transactions.baseAmount} as numeric) > 0 then cast(${transactions.baseAmount} as numeric) else 0 end), 0)::text`,
          })
          .from(transactions)
          .leftJoin(accounts, and(eq(transactions.accountId, accounts.id), eq(accounts.userId, userId)))
          .where(totalsWhere)
          .groupBy(transactions.baseCurrency)
        : db
          .select({
            currency: transactions.baseCurrency,
            creditSum: sql<string>`coalesce(sum(case when cast(${transactions.baseAmount} as numeric) < 0 then cast(${transactions.baseAmount} as numeric) else 0 end), 0)::text`,
            debitSum: sql<string>`coalesce(sum(case when cast(${transactions.baseAmount} as numeric) > 0 then cast(${transactions.baseAmount} as numeric) else 0 end), 0)::text`,
          })
          .from(transactions)
          .where(totalsWhere)
          .groupBy(transactions.baseCurrency));

    const statementCountQuery = () =>
      needsAccountJoin
        ? db
            .select({
              statementCount: sql<number>`coalesce(count(distinct ${transactions.statementId}), 0)::int`,
            })
            .from(transactions)
            .leftJoin(accounts, and(eq(transactions.accountId, accounts.id), eq(accounts.userId, userId)))
            .where(where)
        : db
            .select({
              statementCount: sql<number>`coalesce(count(distinct ${transactions.statementId}), 0)::int`,
            })
            .from(transactions)
            .where(where);

    const [data, totalResult, amountTotals, statementCountResult] = await Promise.all([
      resilientQuery(() =>
        db
          .select({
            id: transactions.id,
            postedDate: transactions.postedDate,
            rawDescription: transactions.rawDescription,
            referenceId: transactions.referenceId,
            merchantName: transactions.merchantName,
            baseAmount: transactions.baseAmount,
            baseCurrency: transactions.baseCurrency,
            foreignAmount: transactions.foreignAmount,
            foreignCurrency: transactions.foreignCurrency,
            implicitFxRate: transactions.implicitFxRate,
            implicitFxSpreadBps: transactions.implicitFxSpreadBps,
            categoryId: transactions.categoryId,
            categoryConfidence: transactions.categoryConfidence,
            categoryName: sql<string | null>`
              COALESCE(
                CASE WHEN ${parentCategory.id} IS NOT NULL THEN ${parentCategory.name} END,
                ${txnCategory.name}
              )
            `.as("categoryName"),
            subcategoryName: sql<string | null>`
              CASE WHEN ${parentCategory.id} IS NOT NULL THEN ${txnCategory.name} ELSE NULL END
            `.as("subcategoryName"),
            countryIso: transactions.countryIso,
            isRecurring: transactions.isRecurring,
            warningFlag: transactions.warningFlag,
            aiConfidence: transactions.aiConfidence,
            balanceAfter: transactions.balanceAfter,
            note: transactions.note,
            label: transactions.label,
            accountId: transactions.accountId,
            statementId: transactions.statementId,
            accountType: accounts.accountType,
            accountCardNetwork: accounts.cardNetwork,
            accountMaskedNumber: accounts.maskedNumber,
            accountInstitutionName: accounts.institutionName,
            accountName: accounts.accountName,
            statementFileName: statements.fileName,
            statementPeriodStart: statements.periodStart,
            statementPeriodEnd: statements.periodEnd,
          })
          .from(transactions)
          .leftJoin(accounts, and(eq(transactions.accountId, accounts.id), eq(accounts.userId, userId)))
          .leftJoin(statements, eq(transactions.statementId, statements.id))
          .leftJoin(
            txnCategory,
            and(eq(transactions.categoryId, txnCategory.id), eq(txnCategory.userId, userId)),
          )
          .leftJoin(
            parentCategory,
            and(eq(txnCategory.parentId, parentCategory.id), eq(parentCategory.userId, userId)),
          )
          .where(where)
          .orderBy(orderFn(sortCol), orderFn(transactions.id))
          .limit(f.limit)
          .offset(offset),
      ),
      resilientQuery(() =>
        needsAccountJoin
          ? db
            .select({ total: count() })
            .from(transactions)
            .leftJoin(accounts, and(eq(transactions.accountId, accounts.id), eq(accounts.userId, userId)))
            .where(where)
          : db.select({ total: count() }).from(transactions).where(where),
      ),
      resilientQuery(amountAggQuery),
      resilientQuery(statementCountQuery),
    ]);

    const total = totalResult[0]?.total ?? 0;
    const statementCount = Number(statementCountResult[0]?.statementCount ?? 0);

    return NextResponse.json(
      {
        data: data.map((row) => {
          const suspect = doubleChargeById?.get(row.id);
          const src = doubleChargeCandidatesById?.get(row.id);
          return {
            ...row,
            note: df(row.note),
            accountInstitutionName: df(row.accountInstitutionName),
            accountName: df(row.accountName),
            ...(suspect
              ? {
                  doubleChargeSuspect: {
                    ...suspect,
                    merchantKey: src
                      ? doubleChargeMerchantKey(src.merchantName, src.rawDescription)
                      : doubleChargeMerchantKey(row.merchantName, row.rawDescription),
                    displayName:
                      src?.merchantName?.trim() ||
                      row.merchantName?.trim() ||
                      src?.rawDescription?.trim().slice(0, 64) ||
                      row.rawDescription.trim().slice(0, 64),
                  },
                }
              : {}),
          };
        }),
        total,
        statementCount,
        ...(doubleChargeSuspectMerchants ? { doubleChargeSuspectMerchants } : {}),
        page: f.page,
        pages: Math.ceil(total / f.limit),
        amountTotals: amountTotals.map((row) => ({
          currency: row.currency,
          creditSum: row.creditSum,
          debitSum: row.debitSum,
        })),
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    logServerError("api/transactions/GET", err);
    return NextResponse.json({ error: "Failed to load transactions" }, { status: 500, headers: NO_STORE });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;
    await ensureTransactionWarningFlagColumn();

    const body = await request.json();
    const parsed = patchTransactionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
    }

    // Category writes carry who chose it; that column comes with the import engine.
    if (parsed.data.categoryId !== undefined) await ensureIngestSchema();
    // The row as it was, so a hand edit can be learned from after it is saved.
    const before =
      parsed.data.categoryId !== undefined ||
      parsed.data.label !== undefined ||
      parsed.data.merchantName !== undefined
        ? await actedRow(userId, parsed.data.transactionId)
        : null;

    const setPayload: {
      updatedAt: Date;
      note?: string | null;
      label?: string | null;
      merchantName?: string | null;
      warningFlag?: boolean;
      categoryId?: number;
      categorySource?: string;
    } = { updatedAt: new Date() };
    let bulkNoteCount = 0;
    let bulkLabelCount = 0;
    let bulkWarningCount = 0;
    // Plaintext note echoed back to the client (DB stores the encrypted form).
    let notePlain: string | null = null;

    if (parsed.data.note !== undefined) {
      const t = parsed.data.note.trim();
      notePlain = t === "" ? null : t;
      setPayload.note = ef(notePlain);

      if (parsed.data.noteApplyScope === "merchant" && parsed.data.noteMerchantName) {
        const mName = parsed.data.noteMerchantName.trim().toLowerCase();
        if (mName) {
          const bulkResult = await resilientQuery(() =>
            db.update(transactions)
              .set({ note: setPayload.note, updatedAt: new Date() })
              .where(and(
                eq(transactions.userId, userId),
                eqTransactionMerchantKey(mName),
              ))
              .returning({ id: transactions.id }),
          );
          bulkNoteCount = bulkResult.length;
        }
      }
    }
    if (parsed.data.label !== undefined) {
      const t = parsed.data.label.trim().slice(0, 20);
      setPayload.label = t === "" ? null : t;

      if (parsed.data.labelApplyScope === "merchant" && parsed.data.labelMerchantName) {
        const mName = parsed.data.labelMerchantName.trim().toLowerCase();
        if (mName) {
          if (setPayload.label) {
            await resilientQuery(() =>
              db
                .insert(merchantLabelRules)
                .values({ userId, merchantName: mName, label: setPayload.label! })
                .onConflictDoUpdate({
                  target: [merchantLabelRules.userId, merchantLabelRules.merchantName],
                  set: { label: setPayload.label!, updatedAt: new Date() },
                }),
            );
          } else {
            await resilientQuery(() =>
              db
                .delete(merchantLabelRules)
                .where(and(
                  eq(merchantLabelRules.userId, userId),
                  eq(merchantLabelRules.merchantName, mName),
                )),
            );
          }

          const bulkResult = await resilientQuery(() =>
            db.update(transactions)
              .set({ label: setPayload.label, updatedAt: new Date() })
              .where(and(
                eq(transactions.userId, userId),
                eqTransactionMerchantKey(mName),
              ))
              .returning({ id: transactions.id }),
          );
          bulkLabelCount = bulkResult.length;
        }
      }
    }

    let bulkMerchantCount = 0;

    if (parsed.data.merchantName !== undefined) {
      const newName = parsed.data.merchantName.trim().toLowerCase() || null;
      setPayload.merchantName = newName;

      if (parsed.data.applyToAllMerchants && parsed.data.oldMerchantName) {
        const oldName = parsed.data.oldMerchantName.trim().toLowerCase();
        if (oldName && newName && oldName !== newName) {
          const bulkResult = await resilientQuery(() =>
            db.update(transactions)
              .set({ merchantName: newName, updatedAt: new Date() })
              .where(and(
                eq(transactions.userId, userId),
                eqTransactionMerchantKey(oldName),
              ))
              .returning({ id: transactions.id }),
          );
          bulkMerchantCount = bulkResult.length;
        }
      }
    }

    let bulkCategoryCount = 0;

    if (parsed.data.categoryId !== undefined) {
      const ok = await ownedCategoryId(userId, parsed.data.categoryId);
      if (!ok) {
        return NextResponse.json({ error: "Category not found" }, { status: 404, headers: NO_STORE });
      }
      setPayload.categoryId = parsed.data.categoryId;
      setPayload.categorySource = "user";
      const scope = parsed.data.categoryApplyScope ?? "this";

      if (scope === "merchant" && parsed.data.categoryMerchantName) {
        const mName = parsed.data.categoryMerchantName.trim().toLowerCase();
        if (mName) {
          const bulkResult = await resilientQuery(() =>
            db.update(transactions)
              .set({ categoryId: parsed.data.categoryId!, categorySource: "user", updatedAt: new Date() })
              .where(and(
                eq(transactions.userId, userId),
                eqTransactionMerchantKey(mName),
              ))
              .returning({ id: transactions.id }),
          );
          bulkCategoryCount = bulkResult.length;
        }
      } else if (scope === "label" && parsed.data.categoryLabel) {
        const lbl = parsed.data.categoryLabel.trim();
        if (lbl) {
          const bulkResult = await resilientQuery(() =>
            db.update(transactions)
              .set({ categoryId: parsed.data.categoryId!, categorySource: "user", updatedAt: new Date() })
              .where(and(
                eq(transactions.userId, userId),
                eq(transactions.label, lbl),
              ))
              .returning({ id: transactions.id }),
          );
          bulkCategoryCount = bulkResult.length;
        }
      }
    }

    if (parsed.data.warningFlag !== undefined) {
      const [targetTxn] = await resilientQuery(() =>
        db
          .select({
            id: transactions.id,
            merchantName: transactions.merchantName,
            rawDescription: transactions.rawDescription,
          })
          .from(transactions)
          .where(and(eq(transactions.id, parsed.data.transactionId), eq(transactions.userId, userId)))
          .limit(1),
      );
      if (!targetTxn) {
        return NextResponse.json({ error: "Transaction not found" }, { status: 404, headers: NO_STORE });
      }

      const merchantName = transactionMerchantKey(targetTxn.merchantName, targetTxn.rawDescription);
      setPayload.warningFlag = parsed.data.warningFlag;

      if (merchantName) {
        if (parsed.data.warningFlag) {
          await resilientQuery(() =>
            db
              .insert(merchantWarningRules)
              .values({ userId, merchantName })
              .onConflictDoNothing({
                target: [merchantWarningRules.userId, merchantWarningRules.merchantName],
              }),
          );
        } else {
          await resilientQuery(() =>
            db
              .delete(merchantWarningRules)
              .where(and(
                eq(merchantWarningRules.userId, userId),
                eq(merchantWarningRules.merchantName, merchantName),
              )),
          );
        }

        const bulkResult = await resilientQuery(() =>
          db
            .update(transactions)
            .set({ warningFlag: parsed.data.warningFlag, updatedAt: new Date() })
            .where(and(
              eq(transactions.userId, userId),
              eqTransactionMerchantKey(merchantName),
            ))
            .returning({ id: transactions.id }),
        );
        bulkWarningCount = bulkResult.length;
      }
    }

    const onlyWarningUpdate =
      parsed.data.warningFlag !== undefined &&
      parsed.data.note === undefined &&
      parsed.data.label === undefined &&
      parsed.data.merchantName === undefined &&
      parsed.data.categoryId === undefined;

    const updated =
      onlyWarningUpdate && bulkWarningCount > 0
        ? [{ id: parsed.data.transactionId }]
        : await resilientQuery(() =>
          db.update(transactions)
            .set(setPayload)
            .where(and(eq(transactions.id, parsed.data.transactionId), eq(transactions.userId, userId)))
            .returning({ id: transactions.id }),
        );

    if (updated.length === 0) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404, headers: NO_STORE });
    }

    // One-off edits are evidence of a habit. Edits the user already applied to
    // every match need no follow-up question.
    if (before) {
      const d = parsed.data;
      if (d.categoryId !== undefined && (d.categoryApplyScope ?? "this") === "this" && before.categoryId !== d.categoryId) {
        await recordUserAction(userId, "category", [before], String(d.categoryId));
      }
      if (d.label !== undefined && d.labelApplyScope !== "merchant" && setPayload.label && before.label !== setPayload.label) {
        await recordUserAction(userId, "label", [before], setPayload.label);
      }
      if (
        d.merchantName !== undefined &&
        !d.applyToAllMerchants &&
        setPayload.merchantName &&
        (before.merchantName ?? "").trim().toLowerCase() !== setPayload.merchantName
      ) {
        await recordUserAction(userId, "rename", [before], setPayload.merchantName);
      }
    }

    return NextResponse.json(
      {
        success: true,
        ...(parsed.data.note !== undefined ? { note: notePlain, bulkNoteCount } : {}),
        ...(parsed.data.label !== undefined ? { label: setPayload.label ?? null, bulkLabelCount } : {}),
        ...(parsed.data.merchantName !== undefined ? { merchantName: setPayload.merchantName ?? null, bulkMerchantCount } : {}),
        ...(parsed.data.categoryId !== undefined ? { categoryId: parsed.data.categoryId, bulkCategoryCount } : {}),
        ...(parsed.data.warningFlag !== undefined ? { warningFlag: setPayload.warningFlag ?? false, bulkWarningCount } : {}),
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    logServerError("api/transactions/PATCH", err);
    return NextResponse.json({ error: "Failed to update transaction" }, { status: 500, headers: NO_STORE });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const body = await request.json();
    const parsed = updateCategorySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
    }

    const ok = await ownedCategoryId(userId, parsed.data.categoryId);
    if (!ok) {
      return NextResponse.json({ error: "Category not found" }, { status: 404, headers: NO_STORE });
    }

    await ensureIngestSchema();
    const ids = [...new Set(parsed.data.transactionIds)];
    const changed: ActedRow[] = [];
    let updated = 0;
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500);
      const owned = and(eq(transactions.userId, userId), inArray(transactions.id, batch));
      const rows = await resilientQuery(() =>
        db
          .select({
            id: transactions.id,
            accountId: transactions.accountId,
            rawDescription: transactions.rawDescription,
            merchantName: transactions.merchantName,
            baseAmount: transactions.baseAmount,
            categoryId: transactions.categoryId,
          })
          .from(transactions)
          .where(owned),
      );
      if (rows.length === 0) continue;
      await resilientQuery(() =>
        db
          .update(transactions)
          .set({ categoryId: parsed.data.categoryId, categorySource: "user", updatedAt: new Date() })
          .where(owned),
      );
      updated += rows.length;
      // Rows already in this category are not new evidence of a habit.
      changed.push(...rows.filter((r) => r.categoryId !== parsed.data.categoryId));
    }
    await recordUserAction(userId, "category", changed, String(parsed.data.categoryId));

    return NextResponse.json({ updated }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/transactions/PUT", err);
    return NextResponse.json({ error: "Failed to update transactions" }, { status: 500, headers: NO_STORE });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const gate = await requireAppAuth();
    if (!gate.ok) return gate.response;
    const { userId } = gate;

    const body = await request.json();
    const parsed = deleteTransactionsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
    }

    await ensureTransactionIgnoresTable();

    // Item-scoped ignores have no FK; clear them before deleting txns.
    await resilientQuery(() =>
      db
        .delete(transactionIgnores)
        .where(
          and(
            eq(transactionIgnores.userId, userId),
            inArray(transactionIgnores.transactionId, parsed.data.transactionIds),
          ),
        ),
    );

    const removed = await resilientQuery(() =>
      db.delete(transactions)
        .where(and(eq(transactions.userId, userId), inArray(transactions.id, parsed.data.transactionIds)))
        .returning({
          id: transactions.id,
          accountId: transactions.accountId,
          statementId: transactions.statementId,
          postedDate: transactions.postedDate,
          rawDescription: transactions.rawDescription,
          merchantName: transactions.merchantName,
          baseAmount: transactions.baseAmount,
          dedupeSignature: transactions.dedupeSignature,
          occurrenceIndex: transactions.occurrenceIndex,
          referenceId: transactions.referenceId,
        }),
    );

    // Deleted rows must stay deleted when the same statement is uploaded again.
    await recordDeletions(userId, removed);

    return NextResponse.json({ deleted: removed.length }, { headers: NO_STORE });
  } catch (err) {
    logServerError("api/transactions/DELETE", err);
    return NextResponse.json({ error: "Failed to delete transactions" }, { status: 500, headers: NO_STORE });
  }
}
