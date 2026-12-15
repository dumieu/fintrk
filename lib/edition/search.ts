import { z } from "zod";
import { formatLocalYmd } from "../time-range-presets";
import { countryDisplayName } from "../transaction-flags";
import type { UserCategory } from "../user-categories-store";
import { transactionFiltersSchema } from "../validations/transaction";

const date = z.iso.date().optional();
const scopeSchema = transactionFiltersSchema.pick({
  search: true, categoryId: true, categoryGroupId: true, flowTheme: true, subcategoryType: true,
  countryIso: true, amountMin: true, amountMax: true, isRecurring: true, warningOnly: true,
}).extend({
  dateFrom: date, dateTo: date, excludeId: z.coerce.number().int().positive().optional(),
  compare: z.literal("year").optional(),
}).refine((s) => !s.compare || (s.dateFrom && s.dateTo))
  .refine((s) => !s.dateFrom || !s.dateTo || s.dateFrom <= s.dateTo)
  .refine((s) => s.amountMin == null || s.amountMax == null || s.amountMin <= s.amountMax);

export type SearchScope = z.infer<typeof scopeSchema>;
type SearchResult = { href: string; preview: string[] } | { error: string };

export function readSearchScope(params: URLSearchParams): SearchScope | null {
  if (params.get("editionSearch") !== "1") return null;
  return scopeSchema.safeParse(Object.fromEntries(params)).data ?? null;
}

export function scopeParams(scope: SearchScope) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(scope)) {
    if (value != null && key !== "compare" && key !== "excludeId") params.set(key, String(value));
  }
  return params;
}

export function searchHref(scope: SearchScope, analytics = false) {
  const params = scopeParams(scope);
  params.set("editionSearch", "1");
  if (scope.compare) params.set("compare", scope.compare);
  if (scope.excludeId) params.set("excludeId", String(scope.excludeId));
  const page = analytics || scope.compare || scope.excludeId ? "analytics" : "transactions";
  return `/${page}?${params}`;
}

const monthNames = "january february march april may june july august september october november december".split(" ");
const monthPattern = new RegExp(`\\b(${monthNames.map((n) => `${n}|${n.slice(0, 3)}`).join("|")}|sept)\\b(?:\\s+(20\\d\\d))?`, "i");
const routes = [
  [/^(?:transactions?|ledger)$/, "/transactions", "Transactions"],
  [/^(?:analytics|insights|spend intelligence)$/, "/analytics", "Analytics"],
  [/^cash ?flow$/, "/cashflow", "Cash flow"],
  [/^net worth$/, "/net-worth", "Net worth"],
  [/^accounts?$/, "/accounts", "Accounts"],
  [/^categories$/, "/categories", "Categories"],
  [/^(?:upload|import)(?: statements?)?$/, "/upload", "Upload"],
] as const;

function entries(categories: UserCategory[]) {
  return categories.flatMap((c) => [
    { id: c.id, name: c.name, group: true },
    ...c.subcategories.map((s) => ({ id: s.id, name: s.name, group: false })),
  ]);
}

function phrase(value: string) {
  return value.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s*&\s*/g, " (?:&|and) ");
}

// Keep longest names first so "Income Tax" is not interpreted as income and "Tax".
function categoryMatcher(categories: UserCategory[]) {
  const names = entries(categories).flatMap((c) => {
    const aliases = [c.name];
    if (/^groceries\b/i.test(c.name)) aliases.push("groceries");
    if (/^restaurants$/i.test(c.name)) aliases.push("dining");
    if (/^base salary$/i.test(c.name)) aliases.push("salary");
    if (/^travel\b/i.test(c.name)) aliases.push("travel");
    return aliases.map((alias) => ({ ...c, alias: alias.trim().toLowerCase() }));
  }).filter((c) => c.alias && !/^others?$/.test(c.alias))
    .sort((a, b) => b.alias.length - a.alias.length || Number(b.group) - Number(a.group));
  return (text: string, exclude: boolean) => {
    if (exclude && !/\b(excluding|except|without|exclude)\b/i.test(text)) return;
    const lower = text.toLowerCase();
    for (const c of names) {
      if (!c.alias.includes("&") && !lower.includes(c.alias)) continue;
      const prefix = exclude ? "(?:excluding|except|without|exclude)\\s+(?:the\\s+)?" : "";
      const pattern = new RegExp(`(?:^|\\s)${prefix}${phrase(c.alias)}(?=\\s|$)`, "i");
      if (pattern.test(text)) return { ...c, pattern };
    }
  };
}

let regions: Map<string, string> | undefined;
function countries() {
  if (regions) return regions;
  const names = new Map<string, string>([["uk", "GB"], ["usa", "US"], ["uae", "AE"], ["sg", "SG"]]);
  const display = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const name = display.of(code);
      if (name) names.set(name.toLowerCase(), code);
    }
  }
  regions = new Map([...names].sort(([a], [b]) => b.length - a.length));
  return regions;
}

// The ledger stores signed base amounts to four decimals. Strict bounds advance one unit.
const unit = 0.0001;
const money = "(?:s\\$|\\$|sgd\\s*|usd\\s*)?(\\d+(?:\\.\\d{1,4})?k?)\\b";
const rangePattern = new RegExp(`\\bbetween\\s+${money}\\s+and\\s+${money}`, "i");
const amountPattern = new RegExp(`(?:\\b(over|above|more than|at least|under|below|less than|at most|up to|exactly)|([<>]=?))\\s*${money}`, "i");
function amount(value: string) {
  return /k$/i.test(value) ? parseFloat(value) * 1000 : Number(value);
}

export function interpretSearch(input: string, categories: UserCategory[], now = new Date()): SearchResult {
  const scope: SearchScope = {};
  let quoted = "";
  let text = input.trim().replace(/["“]([^"”]+)["”]/g, (_, value: string) => {
    quoted = `${quoted} ${value}`.trim();
    return " ";
  }).replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/[?,!]/g, " ").replace(/\.$/, "")
    .replace(/\s+/g, " ").trim().replace(/^(?:please )?(?:go to|open|show me|show|find|search for|take me to) /i, "");
  for (const [pattern, href, name] of routes) {
    if (!quoted && pattern.test(text.toLowerCase())) return { href, preview: [name] };
  }
  const take = (pattern: RegExp) => {
    const match = text.match(pattern);
    if (match) text = text.replace(pattern, " ").replace(/\s+/g, " ").trim();
    return match;
  };
  const analytics = take(/\b(?:analytics|insights|breakdown|how much)\b/i);
  if (take(/\b(?:(?:compared?|comparing)\s+(?:with|to)|vs\.?|versus|against)\s+(?:the\s+)?(?:last|previous|prior)\s+year\b|\b(?:yoy|year[- ]over[- ]year)\b/i)) {
    scope.compare = "year";
  }
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const day = (year: number, month: number, n: number) => formatLocalYmd(new Date(year, month, n));
  const today = formatLocalYmd(now);
  const iso = take(/\b(20\d\d-\d\d-\d\d)(?:\s+(?:to|through|and)\s+(20\d\d-\d\d-\d\d))?\b/);
  const range = take(rangePattern);
  const limit = range ? null : take(amountPattern);
  const relative = take(/\b(?:last|past)\s+(\d{1,3})\s+(days?|weeks?|months?)\b/i);
  const month = take(monthPattern);
  const year = take(/\b(20\d\d)\b/);
  if (iso) {
    scope.dateFrom = iso[1];
    scope.dateTo = iso[2] ?? (take(/\bsince\b/i) ? today : iso[1]);
  } else if (relative) {
    const n = Number(relative[1]);
    const period = relative[2].toLowerCase();
    if (period.startsWith("month")) {
      const lastDay = new Date(y, m - n + 1, 0).getDate();
      scope.dateFrom = day(y, m - n, Math.min(d, lastDay) + 1);
    } else {
      scope.dateFrom = day(y, m, d + 1 - n * (period.startsWith("week") ? 7 : 1));
    }
    scope.dateTo = today;
  } else if (month) {
    const index = monthNames.findIndex((name) => name.startsWith(month[1].toLowerCase()));
    const yyyy = Number(month[2] ?? year?.[1] ?? (index > m ? y - 1 : y));
    scope.dateFrom = day(yyyy, index, 1);
    scope.dateTo = yyyy === y && index === m ? today : day(yyyy, index + 1, 0);
  } else if (year || take(/\b(?:last|previous) year\b/i)) {
    const yyyy = Number(year?.[1] ?? y - 1);
    scope.dateFrom = day(yyyy, 0, 1);
    scope.dateTo = yyyy === y ? today : day(yyyy, 12, 0);
  } else if (take(/\b(?:last|previous) month\b/i)) {
    scope.dateFrom = day(y, m - 1, 1);
    scope.dateTo = day(y, m, 0);
  } else if (take(/\b(?:this month|month to date|mtd)\b/i)) {
    scope.dateFrom = day(y, m, 1);
    scope.dateTo = today;
  } else if (take(/\b(?:last|previous) quarter\b/i)) {
    scope.dateFrom = day(y, m - m % 3 - 3, 1);
    scope.dateTo = day(y, m - m % 3, 0);
  } else if (take(/\b(?:this quarter|quarter to date|qtd)\b/i)) {
    scope.dateFrom = day(y, m - m % 3, 1);
    scope.dateTo = today;
  } else if (take(/\byesterday\b/i)) {
    scope.dateFrom = scope.dateTo = day(y, m, d - 1);
  } else if (take(/\btoday\b/i)) {
    scope.dateFrom = scope.dateTo = today;
  } else if (take(/\b(?:this year|year to date|ytd)\b/i) || scope.compare) {
    scope.dateFrom = day(y, 0, 1);
    scope.dateTo = today;
  }

  const matchCategory = categoryMatcher(categories);
  const exclude = matchCategory(text, true);
  if (exclude) {
    take(exclude.pattern);
    scope.excludeId = exclude.id;
  }
  if (/\b(excluding|except|without|exclude)\b/i.test(text)) return { error: "Use one of your category names after “excluding”." };
  const code = text.match(/\bin ([A-Z]{2})\b/);
  if (code && countryDisplayName(code[1]) !== code[1]) {
    scope.countryIso = code[1] === "UK" ? "GB" : code[1];
    take(/\bin ([A-Z]{2})\b/);
  } else {
    const lower = text.toLowerCase();
    for (const [name, iso] of countries()) {
      if (!lower.includes(name)) continue;
      if (take(new RegExp(`(?:^|\\s)(?:in (?:the )?)?${phrase(name)}(?=\\s|$)`, "i"))) {
        scope.countryIso = iso;
        break;
      }
    }
  }
  const category = matchCategory(text, false);
  if (category) {
    take(category.pattern);
    if (category.group) scope.categoryGroupId = category.id;
    else scope.categoryId = category.id;
  }
  const type = take(/\b(?:(?:non|semi)[- ]?)?discretionary\b/i);
  if (type) scope.subcategoryType = type[0].toLowerCase().startsWith("non") ? "non-discretionary"
    : type[0].toLowerCase().startsWith("semi") ? "semi-discretionary" : "discretionary";
  const income = take(/\b(?:income|inflows?|earned|earnings|money in)\b/i);
  const spending = take(/\b(?:spend(?:ing)?|spent|expenses?|outflows?|purchases?|money out)\b/i);
  if (income) scope.flowTheme = "inflow";
  else if (type || spending) scope.flowTheme = "outflow";
  else if (take(/\bsavings\b/i)) scope.flowTheme = "savings";
  const categoryFlow = categories.find((c) => c.id === scope.categoryGroupId ||
    c.subcategories.some((s) => s.id === scope.categoryId))?.flowType;
  if (!scope.flowTheme && (analytics || scope.compare || exclude) && categoryFlow) scope.flowTheme = categoryFlow;
  if (take(/\brecurring\b/i)) scope.isRecurring = "true";
  if (take(/\b(?:flagged|highlighted|warnings?)\b/i)) scope.warningOnly = "true";

  if (limit || range) {
    const op = (limit?.[1] ?? limit?.[2] ?? "").toLowerCase();
    const n = amount(limit?.[3] ?? range![1]);
    let low = unit, high: number | undefined;
    if (range) {
      low = n;
      high = amount(range[2]);
    } else if (op === "exactly") low = high = n;
    else if (["under", "below", "less than", "<"].includes(op)) high = n - unit;
    else if (["at most", "up to", "<="].includes(op)) high = n;
    else low = ["at least", ">="].includes(op) ? n : n + unit;
    const positive = income || categoryFlow === "inflow";
    if (positive) {
      scope.amountMin = +low.toFixed(4);
      if (high != null) scope.amountMax = +high.toFixed(4);
    } else {
      if (high != null) scope.amountMin = -high.toFixed(4);
      scope.amountMax = -low.toFixed(4);
    }
  }
  const rest = text.replace(/\b(?:what|did|do|i|my|all|the|transactions?|payments?|category|subcategory|merchant|between|and|for|at|from|on|in|during|with|only|please)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
  if (quoted || rest) scope.search = [quoted, rest].filter(Boolean).join(" ");
  if (!Object.keys(scope).length && !analytics) return { error: "Try a category, merchant or date." };
  if (!scopeSchema.safeParse(scope).success) return { error: "Check the date, amount range or search length." };
  return { href: searchHref(scope, Boolean(analytics)), preview: scopePreview(scope, categories) };
}

export function scopePreview(scope: SearchScope, categories: UserCategory[]) {
  const items = entries(categories);
  const name = (id: number) => items.find((c) => c.id === id)?.name ?? "Category";
  const preview: string[] = [];
  if (scope.flowTheme) preview.push({
    outflow: "Spending", inflow: "Income", savings: "Savings", misc: "Misc", unknown: "Unknown flow",
  }[scope.flowTheme]);
  if (scope.subcategoryType) preview.push(scope.subcategoryType);
  if (scope.countryIso) preview.push(countryDisplayName(scope.countryIso));
  if (scope.categoryGroupId) preview.push(name(scope.categoryGroupId));
  if (scope.categoryId) preview.push(name(scope.categoryId));
  if (scope.excludeId) preview.push(`Excluding ${name(scope.excludeId)}`);
  if (scope.isRecurring) preview.push("Recurring");
  if (scope.warningOnly) preview.push("Highlighted");
  if (scope.amountMin != null || scope.amountMax != null) {
    const out = scope.amountMax != null && scope.amountMax <= 0;
    const low = out ? -scope.amountMax! : scope.amountMin;
    const high = out ? (scope.amountMin == null ? null : -scope.amountMin) : scope.amountMax;
    const lower = low == null || low === unit ? "" : Math.round(low * 10000) % 100 === 1
      ? `> ${+(low - unit).toFixed(4)}` : `≥ ${low}`;
    const upper = high == null ? "" : Math.round(high * 10000) % 100 === 99
      ? `< ${+(high + unit).toFixed(4)}` : `≤ ${high}`;
    preview.push(`${out ? "Paid" : "Received"} ${[lower, upper].filter(Boolean).join(" · ")} (base)`);
  }
  if (scope.dateFrom) preview.push(scope.dateFrom === scope.dateTo ? scope.dateFrom : `${scope.dateFrom} to ${scope.dateTo}`);
  if (scope.compare) preview.push("vs same dates last year");
  if (scope.search) preview.push(`“${scope.search}”`);
  return preview;
}
