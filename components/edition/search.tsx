"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, ArrowUpRight, Search, X } from "lucide-react";
import { appHref, useAppBasePath } from "@/lib/app-base-path";
import { interpretSearch, readSearchScope, scopePreview, type SearchScope } from "@/lib/edition/search";
import { drillHref, loadSearchResults, netAmount } from "@/lib/edition/search-results";
import { formatCurrency } from "@/lib/format";
import { useUserCategories } from "@/lib/user-categories-store";

const accent = "text-teal-700 dark:text-teal-300";
const chip = "rounded-full border border-chart-border px-2.5 py-1 text-[11px] text-muted-foreground hover:border-teal-500/50 hover:text-foreground focus-visible:outline-teal-500";

export function EditionSearch({ onNavigate }: { onNavigate: () => void }) {
  const { categories, loaded } = useUserCategories();
  const router = useRouter();
  const base = useAppBasePath();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const result = useMemo(() => query.trim() ? interpretSearch(query, categories) : null, [query, categories]);
  const travel = categories.some((c) => /^travel\b/i.test(c.name));
  const sample = categories.find((c) => c.flowType === "outflow" && !/^travel\b/i.test(c.name));
  const examples = [
    ["Singapore vs last year", `Show me discretionary spending in Singapore${travel ? " excluding travel" : ""}, compared with last year`],
    ["Over $100", "Spending over $100 this month"],
    [sample?.name ?? "Recurring", `${sample?.name ?? "Recurring"} last month`],
  ];

  return (
    <form
      role="search"
      aria-label="Financial search"
      className="min-w-0 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!result || !("href" in result)) return;
        router.push(appHref(base, result.href));
        onNavigate();
      }}
    >
      <div className="flex min-w-0 items-center gap-2 rounded-xl border border-chart-border bg-background px-3 py-2 focus-within:border-teal-500/70 focus-within:ring-2 focus-within:ring-teal-500/10">
        <Search className={`size-4 shrink-0 ${accent}`} aria-hidden />
        <input
          ref={input}
          data-edition-search
          aria-label="Search transactions or open a page"
          placeholder="Ask about your money…"
          autoComplete="off"
          maxLength={240}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        {query && (
          <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); input.current?.focus(); }} className="p-1 text-muted-foreground hover:text-foreground">
            <X className="size-3.5" />
          </button>
        )}
        <button type="submit" aria-label="Open results" disabled={!result || "error" in result}
          className="-mr-1 flex size-7 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white hover:bg-teal-800 disabled:opacity-40 dark:bg-teal-300 dark:text-teal-950">
          <ArrowRight className="size-4" />
        </button>
      </div>
      {!result && (
        <div className="flex flex-wrap gap-1.5">
          {examples.map(([label, value]) => (
            <button key={value} type="button" className={`${chip} max-w-full truncate`} title={value}
              onClick={() => { setQuery(value); input.current?.focus(); }}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div aria-live="polite" className="break-words text-xs leading-relaxed text-muted-foreground empty:hidden">
        {result && ("error" in result ? result.error : (
          <>
            <span className={`font-medium ${accent}`}>{result.href.startsWith("/analytics?") ? "Analysis" : result.href.startsWith("/transactions?") ? "Transactions" : "Open"}</span>
            {" · "}{result.preview.join(" · ")}
            {!loaded && !categories.length && " · Checking categories…"}
          </>
        ))}
      </div>
    </form>
  );
}

type Period = Awaited<ReturnType<typeof loadSearchResults>>[number];

function dateLabel(scope: SearchScope) {
  const fmt = (value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
  if (!scope.dateFrom || !scope.dateTo) return "All dates";
  if (scope.dateFrom === scope.dateTo) return fmt(scope.dateFrom);
  return `${fmt(scope.dateFrom)} to ${fmt(scope.dateTo)}`;
}

function CurrencyResult({ periods, currency }: { periods: Period[]; currency: string }) {
  const base = useAppBasePath();
  const current = periods[0].totals.get(currency);
  const previous = periods[1]?.totals.get(currency);
  const delta = current && previous ? current.amount - previous.amount : null;
  const money = (n: number) => formatCurrency(n, currency);
  return (
    <section className="space-y-3 rounded-2xl border border-chart-border bg-chart-surface p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <h2 className="font-semibold tracking-wide text-muted-foreground">{currency}</h2>
        {delta != null && previous && (
          <span className={`font-medium tabular-nums ${accent}`}>
            {delta > 0 ? "+" : ""}{money(delta)}
            {previous.amount > 0 && ` (${((delta / previous.amount) * 100).toFixed(1)}%)`} vs last year
          </span>
        )}
      </div>
      <div className={`grid gap-6 ${periods.length > 1 ? "sm:grid-cols-2" : ""}`}>
        {periods.map(({ scope, totals }) => {
          const group = totals.get(currency);
          return (
            <div key={scope.dateFrom ?? "all"} className="min-w-0">
              <h3 className="text-xs text-muted-foreground">{dateLabel(scope)}</h3>
              {!group ? <p className="mt-2 text-sm">No matching transactions</p> : (
                <>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
                    <span className="text-2xl font-semibold tracking-tight tabular-nums">{money(group.amount)}</span>
                    <span className="text-xs text-muted-foreground">{group.count.toLocaleString()} {group.count === 1 ? "transaction" : "transactions"}</span>
                  </div>
                  <ul className="mt-4 divide-y divide-chart-border border-t border-chart-border text-sm">
                    {group.rows.map((row) => {
                      const href = drillHref(scope, row);
                      const label = [row.categoryName ?? "Uncategorized", row.subcategoryName].filter(Boolean).join(" / ");
                      const content = (
                        <>
                          <span className="min-w-0 break-words">{label} <span className="text-xs text-muted-foreground">({row.count})</span></span>
                          <span className="ml-auto shrink-0 tabular-nums">{money(netAmount(scope, row))}</span>
                        </>
                      );
                      return (
                        <li key={row.categoryId ?? "none"}>
                          {href ? (
                            <Link href={appHref(base, href)} prefetch={false} className="flex items-center gap-2 py-3 hover:text-teal-700 dark:hover:text-teal-300">
                              {content}<ArrowUpRight aria-hidden className={`size-3.5 shrink-0 ${accent}`} />
                            </Link>
                          ) : <div className="flex items-center gap-2 py-3">{content}</div>}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function SearchReport({ scope }: { scope: SearchScope }) {
  const { categories } = useUserCategories();
  const base = useAppBasePath();
  const [periods, setPeriods] = useState<Period[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadSearchResults(scope, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setPeriods(data); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [scope, attempt]);

  const currencies = [...new Set(periods?.flatMap((p) => [...p.totals.keys()]))];
  const title = scope.flowTheme === "outflow" ? "Net spending" : scope.flowTheme === "inflow" ? "Net income" : "Net movement";
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto bg-app-canvas text-foreground">
      <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-8">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight">{title}{scope.compare ? " vs last year" : ""}</h1>
            <p className="mt-1 break-words text-sm text-muted-foreground">{scopePreview(scope, categories).join(" · ")}</p>
          </div>
          <Link href={appHref(base, "/analytics")} className={`${chip} shrink-0`}>All analytics</Link>
        </header>
        {error ? (
          <p role="alert" className="text-sm">Could not load results. <button className={accent} onClick={() => { setError(false); retry((n) => n + 1); }}>Try again</button></p>
        ) : !periods ? <p role="status" className="text-sm text-muted-foreground">Loading transactions…</p>
          : !currencies.length ? <p role="status" className="text-sm">No matching transactions for {periods.map((p) => dateLabel(p.scope)).join(" or ")}.</p>
          : (
            <>
              {currencies.map((currency) => <CurrencyResult key={currency} currency={currency} periods={periods} />)}
              <p className="text-xs text-muted-foreground">
                Card payments are excluded. {scope.flowTheme === "outflow" && "Refunds reduce spending. "}
                Select a category to see its transactions{currencies.length > 1 ? " across all currencies" : ""}.
              </p>
            </>
          )}
      </div>
    </div>
  );
}

export function EditionAnalytics({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const params = useSearchParams();
  const scope = useMemo(() => enabled ? readSearchScope(params) : null, [enabled, params]);
  return scope ? <SearchReport key={params.toString()} scope={scope} /> : children;
}
