import assert from "node:assert/strict";
import test from "node:test";
import { project, type NetWorthItem, type NetWorthSettings } from "../net-worth";
import { parseScenario } from "./scenario";

const plan: NetWorthSettings = Object.freeze({
  currency: "USD", currentAge: 40, birthMonth: null, birthYear: null,
  retirementAge: 65, annualIncome: 90_000, incomeGrowthRate: 0,
  monthlyContribution: 1_500, monthlyContributionPost: 0,
  annualDrawdownPre: 0, annualDrawdown: 60_000,
  postRetirementIncome: 0, postRetirementIncomeStartAge: 67,
  defaultGrowthRate: 0, inflationRate: 0, showInflationAdjusted: false,
});

test("compound request maps to the real Atlas engine without mutating the plan", () => {
  const question = "What if I retire three years earlier and spend $2,000 more monthly?";
  const result = parseScenario(question, plan);
  assert.ok("patch" in result);
  assert.deepEqual(result.patch, { retirementAge: 62, annualDrawdown: 84_000 });
  const items: NetWorthItem[] = [{
    kind: "asset", category: "investments", label: "Fund", currency: "USD", amount: 300_000, growthRate: null,
  }];
  const before = project(items, plan);
  const after = project(items, { ...plan, ...result.patch });
  // No growth or pension: three fewer years of saving and three years of expenses by 65.
  assert.equal(before.series[25].netWorth, 750_000);
  assert.equal(after.series[25].netWorth, 444_000);
  assert.equal(before.depletionAge, 77);
  assert.equal(after.depletionAge, 70);
  assert.deepEqual(parseScenario(question, plan), result);
});

test("absolute values, relative savings and spending use their own units", () => {
  assert.deepEqual(parseScenario("Retire at age 60, save an extra $500 a month and spend $4.5k/month in retirement", plan), {
    patch: { retirementAge: 60, monthlyContribution: 2_000, annualDrawdown: 54_000 },
  });
  assert.deepEqual(parseScenario("  WHAT if I spend $1,000 per month less and I retire 2 years later? ", plan), {
    patch: { annualDrawdown: 48_000, retirementAge: 67 },
  });
  assert.deepEqual(parseScenario("Invest 24k annually & spend 5000 less a year", plan), {
    patch: { monthlyContribution: 2_000, annualDrawdown: 55_000 },
  });
  assert.deepEqual(parseScenario("save 1.5k less monthly and retire at 40", plan), {
    patch: { monthlyContribution: 0, retirementAge: 40 },
  });
});

test("market assumptions match lever units and preserve unchanged clauses", () => {
  assert.deepEqual(parseScenario("Retire at 65 and set growth to 8% plus 4% inflation", plan), {
    patch: { retirementAge: 65, defaultGrowthRate: 0.08, inflationRate: 0.04 },
  });
  assert.deepEqual(parseScenario("returns at 20%; inflation 10%", plan), {
    patch: { defaultGrowthRate: 0.2, inflationRate: 0.1 },
  });
});

test("relative values use the current plan and its currency, never an implicit exchange rate", () => {
  const custom = { ...plan, retirementAge: 59, currency: "EUR", monthlyContribution: 900 };
  assert.deepEqual(parseScenario("Retire a year sooner, save €200 extra per month and inflation rises to 5%", custom), {
    patch: { retirementAge: 58, monthlyContribution: 1_100, inflationRate: 0.05 },
  });
  assert.ok("error" in parseScenario("Retire at 60 and spend $5,000 monthly", custom));
  assert.ok("error" in parseScenario("Retire at 60", { ...custom, currentAge: 61 }));
  assert.ok("error" in parseScenario("Save €200 monthly", { ...custom, currentAge: 100 }));
});

test("ambiguous, unsupported, duplicate and out-of-range requests fail as a unit", () => {
  for (const request of [
    "", "retire at 65", "retire at 39", "retire 36 years later", "retire zero years earlier",
    "retire at 60 and buy a condo", "retire at 62 or 64", "retire at 60 and retire one year later",
    "spend $2,00 more monthly", "spend $500", "spend $6k less monthly", "spend 2k monthly before retirement",
    "save €400 monthly", "save 2k more monthly less", "save 1k after retirement", "save 2k monthly after retirement",
    "invest 1000001/month", "save 1000 annually", "save -100 monthly", "save 10% more",
    "retire at 60 and inflation 11%", "growth 21%", "inflation 3.5%", "don't retire at 60",
  ]) assert.ok("error" in parseScenario(request, plan), request);
});
