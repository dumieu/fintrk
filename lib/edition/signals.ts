import type { Entry, Finding } from "./types";

const round = (n: number) => Math.round(n * 100) / 100;
const total = (rows: Entry[]) => rows.reduce((sum, row) => sum + row.amount, 0);
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const period = (row: Entry) => row.date.slice(0, 7);
const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
const day = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86400000;
const merchant = (row: Entry) => row.merchant.trim().replace(/\s+/g, " ").toLowerCase();
const category = (row: Entry) => row.category || "Uncategorized";
const purchased = (row: Entry) => row.amount > 0;
const bySize = (a: Entry, b: Entry) => Math.abs(b.amount) - Math.abs(a.amount);
const name = (row: Entry) => row.merchant.trim().slice(0, 38) || "Unnamed merchant";

function group<T>(items: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const bucket = groups.get(id);
    if (bucket) bucket.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

type Money = (amount: number) => string;
type Emit = (score: number, key: string, rows: Entry[], finding: Omit<Finding, "id" | "ids">) => void;

// Compare against the same months for both category and merchant deltas.
// A missing category is zero; a missing statement month breaks the baseline.
function explainMonth(months: string[], buckets: Map<string, Entry[]>, latest: boolean, money: Money, emit: Emit) {
  const month = months.at(-1)!;
  const current = group(buckets.get(month)!, category);
  const prior = months.slice(0, -1);
  const earlier = prior.flatMap(m => buckets.get(m)!);
  const history = group(earlier, category);
  const baseline = (rows: Entry[]) => total(rows) / (prior.length || 1);
  const overall = baseline(earlier.filter(purchased));
  const comparisons = [...current].map(([key, rows]) => {
    const before = history.get(key) ?? [];
    const usual = baseline(before);
    const now = total(rows);
    const delta = now - usual;
    const monthly = group(before, period);
    const series = [...prior.map(m => total(monthly.get(m) ?? [])), now];
    const spread = prior.length ? mean(series.slice(0, -1).map(n => Math.abs(n - usual))) : 0;
    const spike = prior.length >= 2 && now > 0 &&
      delta > Math.max(usual * 0.25, spread * 1.5, overall * 0.02) &&
      total(rows.filter(purchased)) > baseline(before.filter(purchased));
    return { key, rows, before, now, usual, delta, series, spike };
  });
  const spikes = comparisons.filter(c => c.spike).sort((a, b) => b.delta - a.delta);
  const top = comparisons.sort((a, b) => b.now - a.now)[0];
  const selected = spikes.length ? spikes.slice(0, latest ? 3 : 1) : [top];
  for (const { key, rows, before, now, usual, delta, series, spike } of selected) {
    if (now <= 0) continue;
    const past = group(before, merchant);
    const drivers = [...group(rows, merchant)].map(([id, charges]) => ({
      row: charges.sort(bySize)[0],
      value: total(charges) - (spike ? baseline(past.get(id) ?? []) : 0),
    })).filter(d => round(d.value) > 0).sort((a, b) => b.value - a.value).slice(0, 2);
    const attribution = drivers.map(d => `${name(d.row)} ${spike ? "+" : ""}${money(d.value)}`).join(", ");
    const comparison = prior.length ? ` vs ${money(usual)} avg over ${prior.length} prior ${prior.length === 1 ? "month" : "months"}` : "";
    const largest = [...rows].sort(bySize);
    const evidence = [...drivers.map(d => d.row), ...largest.slice(0, 30), ...before.sort(bySize), ...largest.slice(30)];
    emit(spike ? 80 : 5, `category:${key}`, evidence, {
      month, kind: "detective", category: key, series, amount: spike ? delta : now,
      title: spike ? `${key} rose ${money(delta)}` : `${key} led at ${money(now)}`,
      detail: `${money(now)} net${comparison}.${attribution ? ` ${attribution}.` : ""}`,
      action: spike ? "Check the largest increases for one-offs." : "Review the largest purchases.",
    });
  }
}

// Do not treat all subscriptions as substitutes. Only compare a specific
// service family or the same merchant billing different accounts.
function service(row: Entry) {
  const text = `${row.merchant} ${row.category} ${row.subcategory}`;
  if (/\b(spotify|apple music|tidal|deezer|music streaming)\b/i.test(text)) return "music";
  if (/\b(netflix|disney\+?|hulu|prime video|hbo|apple tv|video streaming)\b/i.test(text)) return "video";
  if (/\b(icloud|google one|dropbox|onedrive|cloud storage)\b/i.test(text)) return "cloud storage";
  if (/\b(streaming)\b/i.test(text)) return "streaming";
  if (/\b(gym|fitness membership)\b/i.test(text)) return "gym";
  return "";
}

function subscriptions(rows: Entry[], month: string, money: Money, emit: Emit) {
  const active: Entry[][] = [];
  for (const charges of group(rows, r => JSON.stringify([merchant(r), r.accountId])).values()) {
    const last = charges.at(-1)!;
    if (!merchant(last) || period(last) !== month) continue;
    const plan = service(last) || /subscription|membership/i.test(`${last.category} ${last.subcategory}`);
    if (!plan && (!last.recurring || /\b(utilities|mortgage|tax|loan|rent|repayment|salary)\b/i.test(`${last.category} ${last.subcategory}`))) continue;
    // One unreversed charge per month. Stop at a gap or irregular cycle.
    const cycles: Entry[] = [];
    for (const bucket of [...group(charges, period).values()].reverse()) {
      const row = bucket[0];
      if (bucket.length !== 1 || !purchased(row) || index(month) - index(period(row)) !== cycles.length) break;
      if (cycles.length && Math.abs(day(cycles[0].date) - day(row.date) - 30) > 6) break;
      cycles.unshift(row);
      if (cycles.length === 6) break;
    }
    if (cycles.length < 2) continue;
    active.push(cycles);
    if (cycles.length < 3) continue;
    const similar = (r: Entry, price: number) => Math.abs(r.amount - price) <= price * 0.03;
    const higher = similar(cycles.at(-2)!, last.amount) ? 2 : 1;
    const previous = cycles.slice(-higher - 2, -higher);
    if (previous.length !== 2 || !similar(previous[0], previous[1].amount)) continue;
    const old = total(previous) / 2;
    const change = last.amount - old;
    if (change < old * 0.05 || change < 0.01) continue;
    emit(88, `rise:${last.id}`, [...previous, ...cycles.slice(-higher)], {
      month, kind: "leak", category: last.category, amount: change, series: cycles.map(r => r.amount),
      title: `${name(last)} rose ${money(change)} a month`,
      detail: `${money(last.amount)} latest vs ${money(old)} across two earlier bills. ${money(change * 12)} more a year if it holds.`,
      action: "Check the plan, discounts and exchange rate.",
    });
  }

  const latest = (cycles: Entry[]) => cycles.at(-1)!;
  const vendors = group(active, c => merchant(latest(c)));
  const groups = group(active, c => {
    const row = latest(c);
    return vendors.get(merchant(row))!.length > 1 ? `vendor:${merchant(row)}` : service(row);
  });
  for (const [key, plans] of groups) {
    if (!key || plans.length < 2) continue;
    const same = key.startsWith("vendor:");
    const bills = plans.map(latest);
    const previous = plans.map(c => c.at(-2)!);
    const names = bills.slice(0, 3).map(name).join(", ");
    emit(72, `overlap:${key}`, [...bills, ...previous], {
      month, kind: "leak", category: same ? bills[0].category : null, amount: total(bills),
      series: [total(previous), total(bills)],
      title: same ? `${name(bills[0])} billed ${bills.length} accounts` : `Possible overlap: ${bills.length} ${key} plans`,
      detail: `${money(total(bills))} combined this month. ${same ? "Each account" : names} billed two months running.`,
      action: "Check who uses each plan before canceling.",
    });
  }
}

function awaitingRefund(note: string) {
  const text = note.replace(/’/g, "'");
  if (/\b(no|not|never|don't|didn't|won't|denied|declined|received|refunded|posted|resolved|completed|cancelled|canceled|if|maybe|got|arrived|credited|paid|rejected)\b|\?/i.test(text)) return false;
  return /\b(?:expect(?:ing|ed)?|awaiting|waiting (?:for|on)|pending|promised|due|missing|outstanding)\s+(?:(?:a|the|my|full)\s+){0,2}refund\b|\brefund\s+(?:(?:is|still|was)\s+)*(?:expected|pending|due|promised|overdue|missing|outstanding)\b/i.test(text);
}

function otherLeaks(rows: Entry[], months: string[], money: Money, emit: Emit) {
  const month = months.at(-1)!;
  const bankFees = rows.filter(r => /\b(?:(?:late payment|overdraft|card annual|annual card|bank|atm|account maintenance|cash advance|insufficient funds|returned payment|foreign transaction) fees?|finance charges?|overdraft interest)\b/i.test(
    `${r.subcategory} ${r.merchant}`,
  ));
  const charged = bankFees.filter(r => period(r) === month);
  const netFees = total(charged);
  const feeSeries = months.map(m => total(bankFees.filter(r => period(r) === m)));
  const usual = feeSeries.length > 1 ? mean(feeSeries.slice(0, -1)) : 0;
  if (months.length >= 3 && netFees > Math.max(0, usual * 1.25)) {
    emit(84, "bank-fees", charged, {
      month, kind: "leak", category: null, amount: netFees, series: feeSeries,
      title: `${money(netFees)} in unusual bank charges`,
      detail: `Net charges averaged ${money(usual)} over the previous ${months.length - 1} recorded months.`,
      action: "Check the fee description and ask the issuer whether it can be waived.",
    });
  }
  const fees = rows.filter(r => purchased(r) && Number.isFinite(r.fxFee) && (r.fxFee ?? 0) > 0);
  const current = fees.filter(r => period(r) === month);
  const cost = (charges: Entry[]) => charges.reduce((sum, r) => sum + r.fxFee!, 0);
  if (round(cost(current)) > 0) {
    const biggest = current.sort((a, b) => b.fxFee! - a.fxFee!)[0];
    emit(76, "fx", current, {
      month, kind: "leak", category: null, amount: cost(current),
      series: months.map(m => cost(fees.filter(r => period(r) === m))),
      title: `${money(cost(current))} in estimated FX fees`,
      detail: `${current.length} foreign currency ${current.length === 1 ? "charge" : "charges"}. Largest estimate: ${money(biggest.fxFee!)} at ${name(biggest)}.`,
      action: "Compare the card's FX markup with a lower-fee card.",
    });
  }
  const end = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0) / 86400000;
  // Any later same-merchant credit makes the outstanding balance ambiguous.
  const credits = new Map<string, string>();
  for (const row of rows) {
    if (row.amount < 0) credits.set(merchant(row), row.date);
  }
  for (const row of rows) {
    const age = end - day(row.date);
    if (!purchased(row) || !merchant(row) || (credits.get(merchant(row)) ?? "") >= row.date || age < 14 || !row.note || !awaitingRefund(row.note)) continue;
    emit(92, `refund:${row.id}`, [row], {
      month, kind: "leak", category: row.category, amount: row.amount, series: [row.amount],
      title: `Check the refund from ${name(row)}`,
      detail: `Your note flagged a ${money(row.amount)} purchase. At month end, ${age} days had passed without a later credit under that merchant name.`,
      action: "Check the return receipt and any differently named credits.",
    });
  }
}

function drift(rows: Entry[], months: string[], money: Money, emit: Emit) {
  if (months.length < 6) return;
  const window = months.slice(-6);
  const month = window[5];
  for (const [key, charges] of group(rows.filter(r => !r.recurring && period(r) >= window[0]), category)) {
    if (/\b(travel|tax|debt|fees|insurance|rent|mortgage)\b/i.test(key)) continue;
    const buckets = group(charges, period);
    const purchases = window.map(m => (buckets.get(m) ?? []).filter(purchased));
    if (purchases.some(p => !p.length)) continue;
    const series = purchases.map(total);
    const before = purchases.slice(0, 3).flat();
    const after = purchases.slice(3).flat();
    if (Math.min(before.length, after.length) < 6) continue;
    const old = total(before) / 3;
    const delta = total(after) / 3 - old;
    if (delta < 0.2 * old || series.slice(3).filter(n => n > old * 1.1).length < 2) continue;
    // Suppress apparent growth when refunds erase at least half of it.
    const netChange = total(charges.filter(r => period(r) >= window[3])) - total(charges.filter(r => period(r) < window[3]));
    if (netChange / 3 < delta / 2) continue;
    const ticket = (list: Entry[]) => total(list) / list.length;
    // Split the interaction equally, so both effects sum to the monthly change.
    const frequency = (after.length - before.length) / 3 * (ticket(before) + ticket(after)) / 2;
    const moreOften = frequency > delta / 2;
    emit(78, `drift:${key}`, [...after.slice(-20), ...before.slice(-20)], {
      month, kind: "drift", category: key, amount: delta, series,
      title: `${key}: ${moreOften ? "more frequent purchases" : "larger purchases"}`,
      detail: `Last 3 months vs prior 3: ${money(delta)} more per month before refunds. ${before.length} to ${after.length} purchases, ${money(ticket(before))} to ${money(ticket(after))} each.`,
      action: moreOften ? "Try cutting one purchase a week." : "Set a per-purchase limit.",
    });
  }
}

type EventTag = "travel" | "move" | "renovation";
const anchors: Record<EventTag, RegExp> = {
  travel: /\b(travel|trip|vacation|holiday|airlines?|airways|flights?|airbnb|hotels?|accommodation|booking\.com|car rental)\b/i,
  move: /\b(movers?|moving|relocation|removals|u-haul|rental deposit|security deposit|new home)\b/i,
  renovation: /\b(renovations?|remodel(?:ing)?|contractors?|flooring|tiling|carpentry|painters?|plumbing|interior design)\b/i,
};
const home = /\b(furnishings?|furniture|decor|ikea|hardware|appliances?|home depot|home improvement|paint|mattress)\b/i;
const local = /\b(dining|restaurants?|cafe|groceries|food|transit|transport|taxi|rideshare|museum)\b/i;
const context = (r: Entry) => [r.category, r.subcategory, r.merchant, ...r.labels].join(" ");

function events(rows: Entry[], money: Money, emit: Emit) {
  const purchases = rows.filter(r => purchased(r) && !r.recurring);
  const used = new Set<Entry>();
  const tags = Object.keys(anchors) as EventTag[];
  const tagged = purchases.map(row => {
    const text = context(row);
    return { row, tag: tags.find(t => anchors[t].test(text)), home: home.test(text), local: local.test(text) };
  });
  const countries = [...group(tagged.filter(t => t.row.country && !t.tag), t => t.row.country!).entries()]
    .sort((a, b) => b[1].length - a[1].length);
  const usualCountry = countries[0]?.[1].length >= 5 && countries[0][1].length > (countries[1]?.[1].length ?? 0) * 1.5
    ? countries[0][0] : null;
  for (const tag of tags) {
    const travel = tag === "travel";
    const candidates = tagged.filter(t => t.tag === tag || (!t.tag && (travel ? t.local : t.home)));
    const title = { travel: "Possible trip", move: "Possible move", renovation: "Possible renovation" }[tag];
    for (let start = 0; start < candidates.length; start++) {
      const first = candidates[start];
      if (used.has(first.row)) continue;
      const country = first.row.country;
      const away = travel && usualCountry && country && country !== usualCountry;
      if (travel && !first.tag && !away) continue;
      const cluster: Entry[] = [];
      let explicit = 0;
      for (let i = start; i < candidates.length; i++) {
        const item = candidates[i];
        if (day(item.row.date) - day(first.row.date) > (travel ? 12 : 21)) break;
        if (used.has(item.row)) continue;
        if (travel && !item.tag && (!away || item.row.country !== country)) continue;
        if (travel && away && item.row.country && item.row.country !== country) continue;
        if (item.tag) explicit++;
        cluster.push(item.row);
      }
      if (cluster.length < 2 || group(cluster, merchant).size < 2) continue;
      if (!explicit && !(away && cluster.length >= 3 && group(cluster, r => r.date).size >= 2 && group(cluster, category).size >= 2)) continue;
      cluster.forEach(r => used.add(r));
      const last = cluster.at(-1)!;
      const accounts = group(cluster, r => r.accountId).size;
      const largest = [...cluster].sort(bySize);
      const examples = [...group(largest, merchant).values()].slice(0, 3).map(c => c[0]);
      emit(explicit ? 70 : 52, `${tag}:${first.row.id}`, [...examples, ...largest], {
        month: period(last), kind: "event", category: null, amount: total(cluster),
        series: [...group(cluster, r => r.date).values()].map(total),
        title: `${title}${away ? ` in ${country}` : ""}: ${money(total(cluster))}`,
        detail: `${first.row.date} to ${last.date}: ${cluster.length} purchases on ${accounts} ${accounts === 1 ? "account" : "accounts"}. ${examples.map(name).join(", ")}.`,
        action: "Verify the grouping and label related purchases.",
      });
    }
  }

  // A large purchase is exceptional only relative to this ledger's history.
  const seen: Entry[] = [];
  const refunds = group(rows.filter(r => r.amount < 0), merchant);
  for (const [month, charges] of group(purchases, period)) {
    if (seen.length >= 8) {
      const sorted = seen.map(r => r.amount).sort((a, b) => a - b);
      const mid = (sorted.length - 1) / 2;
      const median = (sorted[Math.floor(mid)] + sorted[Math.ceil(mid)]) / 2;
      const cutoff = Math.max(median * 6, sorted[Math.ceil(sorted.length * 0.9) - 1] * 1.5);
      const largest = [...charges].sort(bySize).find(r => !used.has(r) && r.amount >= cutoff &&
        !seen.some(s => merchant(s) === merchant(r) && s.amount >= r.amount * 0.8) &&
        !refunds.get(merchant(r))?.some(s => s.date >= r.date));
      if (largest) {
        emit(55, `purchase:${largest.id}`, [largest], {
          month, kind: "event", category: largest.category, amount: largest.amount,
          series: [...group(seen, period).values()].map(list => list.reduce((max, r) => Math.max(max, r.amount), 0)).concat(largest.amount),
          title: `Exceptional purchase: ${name(largest)}`,
          detail: `${money(largest.amount)} on ${largest.date} vs a ${money(median)} prior median for non-recurring purchases.`,
          action: "Check whether to budget for this again.",
        });
      }
    }
    seen.push(...charges);
  }
}

/** Pure, deterministic, as of the last day of the requested closed month. */
export function detectFindings(entries: Entry[], month: string, currency: string): Finding[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return [];
  const rows = entries.filter(r => {
    const age = index(month) - index(period(r));
    return age >= 0 && age <= 14 && Number.isFinite(r.amount) && r.amount !== 0 && Number.isFinite(day(r.date));
  }).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const buckets = group(rows, period);
  if (!buckets.has(month)) return [];
  const fmt = new Intl.NumberFormat("en-US", {
    style: "currency", currency: /^[a-z]{3}$/i.test(currency) ? currency : "USD", minimumFractionDigits: 0, maximumFractionDigits: 2,
  });
  const money: Money = n => fmt.format(round(n));
  const ranked: { score: number; finding: Finding }[] = [];
  const emit: Emit = (weight, key, evidence, finding) => {
    const { kind, month: when } = finding;
    const amount = round(finding.amount);
    const score = weight + Math.min(30, Math.log1p(amount) * 3) - (when === month ? 0 : 110 + index(month) - index(when));
    const ids = [...new Set(evidence.map(r => r.id))].slice(0, 40);
    ranked.push({ score, finding: { ...finding, id: `${when}:${kind}:${key}`, ids, amount, series: finding.series.map(round) } });
  };
  let months: string[] = [];
  for (const key of buckets.keys()) {
    if (months.length && index(key) !== index(months.at(-1)!) + 1) months = [];
    months = [...months.slice(-6), key];
    explainMonth(months, buckets, key === month, money, emit);
  }
  subscriptions(rows, month, money, emit);
  otherLeaks(rows, months, money, emit);
  drift(rows, months, money, emit);
  events(rows, money, emit);
  ranked.sort((a, b) => b.score - a.score || a.finding.id.localeCompare(b.finding.id));
  // Preserve one hover explanation per historical month even on busy ledgers.
  const historical = ({ finding: f }: typeof ranked[number]) => f.month !== month && f.kind === "detective";
  let remaining = 50 - ranked.filter(historical).length;
  return ranked.filter(item => historical(item) || remaining-- > 0).map(item => item.finding);
}
