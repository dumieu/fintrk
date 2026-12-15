import { buildPacePlan, shiftMonthKey, type MonthPace } from "../analytics/month-pace";
import type { Edition, Entry, Finding, Priority } from "./types";

export function money(n: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency, maximumFractionDigits: 0, minimumFractionDigits: 0,
  }).format(n);
}

export function period(month: string) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short", year: "numeric", timeZone: "UTC",
  });
}

function total(rows: Entry[]) {
  return Math.round(rows.reduce((sum, row) => sum + row.amount, 0) * 100) / 100;
}

function largest(rows: Entry[]) {
  return [...rows].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 40).map(r => r.id);
}

function merchantHighlights(rows: Entry[]) {
  const groups = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const group = groups.get(row.category) ?? new Map<string, number>();
    const name = row.merchant.trim().replace(/\s+/g, " ");
    group.set(name, (group.get(name) ?? 0) + row.amount);
    groups.set(row.category, group);
  }
  const highlights = [];
  for (const [category, group] of groups) {
    const positive = [...group].filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1]);
    if (!positive[0]?.[0] || positive.length !== group.size) continue;
    const [name, amount] = positive[0];
    const share = Math.round(100 * amount / positive.reduce((sum, [, n]) => sum + n, 0));
    const text = positive.length === 1 ? `${name} was the only merchant in ${category}.`
      : `${name} accounted for ${share}% of ${category} across ${positive.length} merchants.`;
    highlights.push({ category, text });
  }
  return highlights;
}

export function paceFinding(pace: MonthPace, target: number | null, currency: string, rows: Entry[]): Finding | null {
  if (!pace.asOfDay || pace.daysLeft <= 0 || pace.historyMonths < 2) return null;
  const plan = buildPacePlan(pace, target);
  if (plan.perDay == null || plan.goal <= 0) return null;
  const fmt = (v: number) => money(v, currency);
  const gap = pace.projection.value - plan.goal;
  const limit = plan.source === "target" ? "target" : "usual spend";
  const cut = pace.categories.filter(c => c.kind === "discretionary" && c.ahead > 0)
    .sort((a, b) => b.ahead - a.ahead)[0];
  const lever = cut && gap > 0 ? ` Review ${cut.name} first: ${fmt(cut.ahead)} projected ahead.` : "";
  return {
    id: "pace", month: pace.month, kind: "pace", category: null, amount: gap,
    title: Math.abs(gap) < .5 ? `Tracking in line with ${limit}` : `Tracking ${fmt(Math.abs(gap))} ${gap > 0 ? "above" : "below"} ${limit}`,
    detail: `Through day ${pace.asOfDay}, estimated finish ${fmt(pace.projection.low)} to ${fmt(pace.projection.high)} against ${fmt(plan.goal)} ${limit} (${pace.confidence} confidence).`,
    action: plan.room < 0
      ? `Even without more everyday spending, expected commitments exceed the goal by ${fmt(-plan.room)}. Review upcoming bills.`
      : `After expected bills and one-offs, allow ${fmt(Math.floor(plan.perDay))}/day for the remaining ${plan.daysLeft} days from this snapshot.${lever}`,
    ids: largest(rows.filter(r => r.date.startsWith(pace.month))),
    series: pace.series.actual.filter((v): v is number => v !== null),
  };
}

export function priorityFinding(priority: Priority, month: string, entries: Entry[]): Finding | null {
  if (priority.month >= month) return null;
  const rows = entries.filter(r => r.category === priority.category && r.date.startsWith(month));
  // Absence of a category can also mean a missing account, not a successful cut.
  if (!rows.length) return null;
  const spent = total(rows);
  const gap = spent - priority.target;
  const delta = spent - priority.baseline;
  const fmt = (v: number) => money(v, priority.currency);
  const change = Math.abs(delta) < .5 ? "about the same as" : `${fmt(Math.abs(delta))} ${delta > 0 ? "more" : "less"} than`;
  const tracked = entries.filter(r => r.category === priority.category &&
    r.date.slice(0, 7) > priority.month && r.date.slice(0, 7) <= month);
  const count = new Set(tracked.map(r => r.date.slice(0, 7))).size;
  const cumulative = total(tracked) - count * priority.baseline;
  const trend = count > 1 && Math.abs(cumulative) >= .5
    ? ` Across ${count} months with recorded activity, you spent ${fmt(Math.abs(cumulative))} ${cumulative > 0 ? "more" : "less"} than repeating that baseline.`
    : "";
  return {
    id: "priority", kind: "priority", month, category: priority.category, amount: gap,
    title: Math.abs(gap) < .5 ? `${priority.category}: on target` : `${priority.category}: ${fmt(Math.abs(gap))} ${gap > 0 ? "over" : "under"} your limit`,
    detail: `${fmt(spent)} recorded against ${fmt(priority.target)}. That's ${change} ${period(priority.month)}, when you set this priority.${trend}`,
    action: gap >= 0 ? `Review the largest charges before changing the limit.` : `Check for missing statements before treating this as a saving.`,
    ids: largest(tracked), series: [priority.baseline, spent],
  };
}

export function pickLeads(findings: Finding[], month: string, order: string[] = []) {
  const eligible = findings.filter(f => f.month === month || f.kind === "pace");
  const sorted = [...eligible].sort((a, b) => {
    const rank = (f: Finding) => f.kind === "priority" ? -1 : order.includes(f.id) ? order.indexOf(f.id) : order.length;
    return rank(a) - rank(b);
  });
  const unique = sorted.filter((f, i) => sorted.findIndex(other => other.kind === f.kind) === i);
  return [...new Set([...unique, ...sorted])].slice(0, 3).map(f => f.id);
}

export function buildBrief(input: {
  entries: Entry[]; month: string; currency: string; income: number | null; findings: Finding[];
  priority: Priority | null; pace: MonthPace | null; target: number | null; created: number;
}): Edition {
  const { entries, month, currency, income, priority, created } = input;
  const rows = entries.filter(e => e.date.startsWith(month));
  const spend = total(rows);
  const fmt = (v: number) => money(v, currency);
  const history = Array.from({ length: 12 }, (_, i) => {
    const key = shiftMonthKey(month, i - 11);
    const slice = entries.filter(e => e.date.startsWith(key));
    const spend = slice.length ? total(slice) : null;
    const merchant = (e: Entry) => e.merchant.trim().toLowerCase().replace(/\s+/g, " ");
    const credited = new Set(slice.filter(e => e.amount < 0).map(merchant));
    const top = slice.filter(e => !e.recurring && e.amount > 0 && !credited.has(merchant(e)))
      .sort((a, b) => b.amount - a.amount)[0];
    const largest = top && spend != null && top.amount < spend && top.amount >= spend * .05
      ? { name: top.merchant, amount: top.amount } : undefined;
    return { month: key, spend, largest, highlights: merchantHighlights(slice) };
  });
  const categories = [...new Set(rows.map(e => e.category))].map(name => ({
    name, amount: total(rows.filter(e => e.category === name)),
  })).filter(c => c.amount > 0).sort((a, b) => b.amount - a.amount);
  const findings = [...input.findings];
  const lead = categories[0];
  if (lead && !findings.some(f => f.month === month && f.category === lead.name && f.kind === "detective")) {
    const group = rows.filter(e => e.category === lead.name);
    const top = [...group].sort((a, b) => b.amount - a.amount)[0];
    findings.push({
      id: "concentration", month, kind: "detective", category: lead.name, amount: lead.amount,
      title: `${lead.name} was the largest category`,
      detail: `${fmt(lead.amount)} net. The largest single charge was ${fmt(top.amount)} at ${top.merchant}.`,
      action: `Check whether that charge belongs in a normal month's plan.`,
      ids: largest(group), series: [],
    });
  }
  const previous = history.at(-2);
  if (previous?.spend != null && lead) {
    const prior = entries.filter(e => e.date.startsWith(previous.month));
    const delta = spend - previous.spend;
    const drivers = [...new Set([...rows, ...prior].map(e => e.category))].map(category => {
      const relevant = (r: Entry) => r.category === category;
      return { category, change: total(rows.filter(relevant)) - total(prior.filter(relevant)) };
    }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
    const driver = drivers[0];
    const rest = delta - driver.change;
    const move = (n: number) => `${n >= 0 ? "+" : "-"}${fmt(Math.abs(n))}`;
    if (Math.abs(driver.change) >= 1) findings.push({
      id: "offset", month, kind: "detective", category: driver.category, amount: delta,
      title: `What the total hides: ${move(driver.change)} in ${driver.category}`,
      detail: `Against ${period(previous.month)}, all other categories combined moved ${move(rest)}. The net change was ${move(delta)}.`,
      action: "Compare the charges across both months before adjusting your budget.",
      ids: largest([...rows, ...prior].filter(e => e.category === driver.category)),
      series: history.flatMap(h => h.spend == null ? [] : [h.spend]),
    });
  }
  const pace = input.pace && paceFinding(input.pace, input.target, currency, entries);
  if (pace) findings.unshift(pace);
  const followUp = priority && priority.currency === currency && priorityFinding(priority, month, entries);
  if (followUp) findings.unshift(followUp);
  return { created, month, currency, spend, income, history, categories, findings, leads: pickLeads(findings, month), questions: {} };
}

// The model can select evidence and pose questions, never supply figures, links or instructions.
export function editorialCandidates(edition: Edition) {
  return edition.findings.filter(f => f.month === edition.month || f.kind === "pace").slice(0, 16);
}

// Keep descriptions, names, free text, dates of purchases and ledger IDs on our side.
export function editorialInput(edition: Edition) {
  const themes = new Map([
    ["rise", "recurring price increase"], ["overlap", "potentially overlapping plans"],
    ["bank-fees", "unusual bank fees"], ["fx", "estimated exchange fees"],
    ["refund", "expected refund not matched"], ["travel", "possible trip"],
    ["move", "possible relocation"], ["renovation", "possible renovation"],
    ["purchase", "exceptional purchase"], ["offset", "offsetting category changes"],
    ["priority", "gap to confirmed category limit"], ["pace", "gap to projected spending goal"],
  ]);
  return editorialCandidates(edition).map(({ id, kind, series, amount, title }, index) => {
    const key = id.split(":", 3)[2] ?? id;
    const theme = kind === "drift"
      ? title.endsWith("more frequent purchases") ? "purchase frequency increased" : "larger purchases"
      : themes.get(key) ?? (title.includes(" rose ") ? "category spike" : "largest category");
    return { index, kind, theme, amount: Math.round(amount), trend: series.slice(-7).map(Math.round) };
  });
}

export function applyEditorial(edition: Edition, raw: string): Edition {
  const candidates = editorialCandidates(edition);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed?.picks)) return edition;
  const order: string[] = [];
  const questions: Record<string, string> = {};
  for (const item of parsed.picks) {
    if (!Number.isInteger(item?.index)) continue;
    const finding = candidates[item.index];
    if (!finding || order.includes(finding.id)) continue;
    order.push(finding.id);
    const text = item.question;
    if (typeof text === "string" && /^[A-Z][\p{L} ,’'-]{10,95}\?$/u.test(text)) questions[finding.id] = text;
  }
  return { ...edition, questions, leads: pickLeads(edition.findings, edition.month, order) };
}
