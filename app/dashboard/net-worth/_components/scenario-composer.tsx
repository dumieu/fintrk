"use client";

import { useId, useRef, useState } from "react";
import { ArrowRight, GitFork, Undo2 } from "lucide-react";
import { parseScenario } from "@/lib/edition/scenario";
import { formatCurrencyInteger } from "@/lib/format";
import { MAX_PROJECTION_AGE, type NetWorthSettings, type ProjectionResult } from "@/lib/net-worth";

type Props = {
  plan: NetWorthSettings;
  baseline: ProjectionResult;
  preview: NetWorthSettings | null;
  projection: ProjectionResult;
  onPreview: (settings: NetWorthSettings) => void;
  onUndo: () => void;
};

export function ScenarioComposer({ plan, baseline, preview, projection, onPreview, onUndo }: Props) {
  const [question, setQuestion] = useState("");
  const [error, setError] = useState("");
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const retire = plan.retirementAge - 3 >= Math.max(30, plan.currentAge)
    ? "Retire three years earlier"
    : `Retire at ${Math.min(MAX_PROJECTION_AGE, plan.currentAge + 5)}`;
  const symbol = plan.currency === "USD" ? "$" : "";
  const examples = [
    `${retire} and spend ${symbol}2,000 more monthly`,
    `Save ${symbol}500 more a month`,
    "Growth 7% and inflation 4%",
  ];

  function run(text: string) {
    setQuestion(text);
    const result = parseScenario(text, plan);
    if ("error" in result) {
      setError(result.error);
      input.current?.focus();
      return;
    }
    setError("");
    onPreview({ ...plan, ...result.patch });
  }

  return (
    <section aria-label="What if" className="mt-4 rounded-2xl border border-emerald-600/20 bg-chart-surface px-3 py-2.5 sm:px-4 dark:border-emerald-400/20">
      {preview ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              <GitFork aria-hidden className="size-4 rotate-90" />
              Preview only <span className="font-normal text-muted-foreground">Nothing saved</span>
            </p>
            <button
              type="button"
              onClick={onUndo}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-500/20 dark:text-emerald-300"
            >
              <Undo2 aria-hidden className="size-3.5" /> Undo preview
            </button>
          </div>
          <Comparison plan={plan} baseline={baseline} preview={preview} projection={projection} />
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); run(question); }}>
          <div className="flex items-center gap-2 border-b border-chart-border pb-2 transition-colors focus-within:border-emerald-500/70 sm:gap-3">
            <GitFork aria-hidden className="hidden size-4 shrink-0 rotate-90 text-emerald-700 sm:block dark:text-emerald-300" />
            <input
              ref={input}
              value={question}
              onChange={(e) => { setQuestion(e.target.value); setError(""); }}
              maxLength={240}
              autoComplete="off"
              aria-label="What if scenario"
              aria-invalid={!!error}
              aria-describedby={hintId}
              placeholder="What if I retire at 60?"
              className="min-w-0 flex-1 bg-transparent py-1 text-base font-medium tracking-tight text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
            />
            <button
              type="submit"
              disabled={!question.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50 dark:bg-emerald-400 dark:text-emerald-950 dark:hover:bg-emerald-300"
            >
              Preview <ArrowRight aria-hidden className="hidden size-3.5 sm:block" />
            </button>
          </div>
          <div id={hintId} className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            {error && <p role="alert" className="mb-1 break-words text-rose-700 dark:text-rose-300">{error}</p>}
            Try retirement age, savings before retirement, retirement spending, growth or inflation. Use monthly or yearly amounts in {plan.currency}. Preview only.
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {examples.map((text) => (
              <button
                type="button"
                key={text}
                onClick={() => run(text)}
                className="py-0.5 text-left text-[11px] font-medium text-teal-800 underline-offset-4 hover:underline dark:text-teal-300"
              >
                {text}
              </button>
            ))}
          </div>
        </form>
      )}
    </section>
  );
}

function Comparison({ plan, baseline, preview, projection }: Omit<Props, "onPreview" | "onUndo" | "preview"> & { preview: NetWorthSettings }) {
  const money = (value: number) => formatCurrencyInteger(value, plan.currency);
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  const age = (value: number) => `${value}`;
  const changes: string[] = [];
  function compare(key: keyof NetWorthSettings, label: string, format = money) {
    const from = plan[key];
    const to = preview[key];
    if (typeof from === "number" && typeof to === "number" && from !== to) {
      changes.push(`${label} ${format(from)} → ${format(to)}`);
    }
  }
  compare("retirementAge", "Retire at", age);
  compare("annualDrawdown", "Retirement spending/yr");
  compare("monthlyContribution", "Savings/mo");
  compare("defaultGrowthRate", "Default growth", percent);
  compare("inflationRate", "Inflation", percent);
  compare("annualIncome", "Income/yr");
  compare("incomeGrowthRate", "Raises", percent);
  compare("postRetirementIncome", "Pension/yr");
  compare("postRetirementIncomeStartAge", "Pension starts", age);
  compare("monthlyContributionPost", "Side income/mo");
  compare("annualDrawdownPre", "Early withdrawals/yr");

  // Compare at a shared age, not two different retirement dates. Stop at
  // the first year of a shortfall so two depleted balances don't hide it.
  const later = Math.max(plan.currentAge, plan.retirementAge, preview.retirementAge);
  const checkpoint = Math.min(
    MAX_PROJECTION_AGE, later + 10,
    (baseline.depletionAge ?? MAX_PROJECTION_AGE) + 1,
    (projection.depletionAge ?? MAX_PROJECTION_AGE) + 1,
  );
  const field = preview.showInflationAdjusted ? "realNetWorth" : "netWorth";
  const before = Math.round(baseline.series[checkpoint - plan.currentAge][field]);
  const after = Math.round(projection.series[checkpoint - plan.currentAge][field]);
  const years = Math.max(0, preview.retirementAge - plan.currentAge) - Math.max(0, plan.retirementAge - plan.currentAge);
  const spend = preview.annualDrawdown - plan.annualDrawdown;
  const savings = preview.monthlyContribution - plan.monthlyContribution;
  const direction = (delta: number) => `${money(Math.abs(delta))} ${delta < 0 ? "less" : "more"}`;
  const reasons = [
    years && `retire ${Math.abs(years)} ${Math.abs(years) === 1 ? "year" : "years"} ${years < 0 ? "earlier" : "later"}`,
    spend && `budget ${direction(spend)} a year in retirement at today's prices`,
    savings && `save ${direction(savings)} a month before retirement`,
  ].filter(Boolean) as string[];
  const reason = reasons.length ? `You ${new Intl.ListFormat("en").format(reasons)}. `
    : plan.defaultGrowthRate !== preview.defaultGrowthRate ? "The new growth rate applies only to assets without their own rate. "
    : plan.inflationRate !== preview.inflationRate ? "Inflation changes how spending and pension income grow over time. "
    : "";
  const shortfall = (p: ProjectionResult) => p.depletionAge == null ? `none by ${MAX_PROJECTION_AGE}` : `age ${p.depletionAge}`;

  return (
    <div role="status" className="space-y-2 text-xs tabular-nums text-foreground">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-medium text-muted-foreground">
        {changes.map((text) => <span key={text}>{text}</span>)}
      </div>
      <p className="text-[13px] leading-relaxed">
        {reason}
        At {checkpoint}, projected net worth {preview.showInflationAdjusted ? "in today's money" : "in nominal terms"} is{" "}
        <strong>{after === before ? "unchanged" : `${money(Math.abs(after - before))} ${after < before ? "lower" : "higher"}`}</strong>
        {after !== before && " than in your plan"}.
      </p>
      <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-chart-border pt-2 text-[11px]">
        <span>Net worth at {checkpoint} <b>{money(before)} → {money(after)}</b></span>
        <span>First retirement shortfall <b>{shortfall(baseline)} → {shortfall(projection)}</b></span>
      </div>
    </div>
  );
}
