import { descriptorKey, descriptorTokens, leadToken } from "./descriptor";

/**
 * Learns how this user files their own transactions, from the ledger itself.
 *
 * Nothing is trained or stored: the model is rebuilt from recent rows on each
 * import, so an edit made a minute ago already counts. Recent months weigh
 * more than old ones, and a choice the user made by hand outranks anything a
 * model guessed.
 */

export type HistoryRow = {
  rawDescription: string;
  merchantName: string | null;
  categoryId: number | null;
  /** "user" | "rule" | "learned" | "ai" | null (rows from before this was tracked). */
  categorySource: string | null;
  label: string | null;
  /** Decrypted note text, or null. */
  note: string | null;
  amount: number;
  isRecurring: boolean;
  countryIso: string | null;
  postedDate: string;
};

export type Learned = {
  merchantName: string | null;
  categoryId: number | null;
  /** 0..1. `categoryId` is set only at or above {@link ACCEPT_CONFIDENCE}. */
  confidence: number;
  /** "exact": this descriptor was seen before. "brand": only its first word was. */
  basis: "exact" | "brand" | null;
  /** The category came from the user's own edits, not from earlier model output. */
  byUser: boolean;
  label: string | null;
  note: string | null;
  isRecurring: boolean | null;
  countryIso: string | null;
};

export const ACCEPT_CONFIDENCE = 0.6;

const HALF_LIFE_DAYS = 183;
const RECENT_WINDOW = 12;
const CONSENSUS_SHARE = 0.8;
const BRAND_MIN_ROWS = 3;
const BRAND_MIN_AGREEMENT = 0.9;
const NOTE_MAX_CARRY = 240;

type CategoryVote = { weight: number; userWeight: number; userRows: number; rows: number };

type Stat = {
  rows: number;
  merchants: Map<string, number>;
  /** Category votes split by direction: a refund can be filed differently from a purchase. */
  out: Map<number, CategoryVote>;
  in: Map<number, CategoryVote>;
  recent: { date: string; label: string | null; note: string | null }[];
  recurringYes: number;
  recurringNo: number;
  countries: Map<string, number>;
};

export type LearningModel = {
  exact: Map<string, Stat>;
  brand: Map<string, Stat>;
  /** token -> descriptor keys containing it, for nearest-merchant lookups. */
  tokenIndex: Map<string, Set<string>>;
  rowCount: number;
};

function emptyStat(): Stat {
  return {
    rows: 0,
    merchants: new Map(),
    out: new Map(),
    in: new Map(),
    recent: [],
    recurringYes: 0,
    recurringNo: 0,
    countries: new Map(),
  };
}

function bump<K>(map: Map<K, number>, key: K, by: number) {
  map.set(key, (map.get(key) ?? 0) + by);
}

function top<K>(map: Map<K, number>): { key: K; share: number } | null {
  let best: K | undefined;
  let bestWeight = -1;
  let total = 0;
  for (const [key, weight] of map) {
    total += weight;
    if (weight > bestWeight) {
      bestWeight = weight;
      best = key;
    }
  }
  if (best === undefined || total <= 0) return null;
  return { key: best, share: bestWeight / total };
}

function addRow(stat: Stat, row: HistoryRow, weight: number) {
  stat.rows++;
  const merchant = row.merchantName?.trim().toLowerCase();
  if (merchant) bump(stat.merchants, merchant, weight);

  if (row.categoryId != null) {
    const votes = row.amount < 0 ? stat.out : stat.in;
    const vote = votes.get(row.categoryId) ?? { weight: 0, userWeight: 0, userRows: 0, rows: 0 };
    vote.weight += weight;
    vote.rows++;
    if (row.categorySource === "user" || row.categorySource === "rule") {
      vote.userWeight += weight;
      vote.userRows++;
    }
    votes.set(row.categoryId, vote);
  }

  stat.recent.push({
    date: row.postedDate,
    label: row.label?.trim() || null,
    note: row.note?.trim() || null,
  });
  if (row.isRecurring) stat.recurringYes += weight;
  else stat.recurringNo += weight;
  if (row.countryIso) bump(stat.countries, row.countryIso.toUpperCase(), weight);
}

export function buildLearningModel(rows: HistoryRow[], now: Date = new Date()): LearningModel {
  const exact = new Map<string, Stat>();
  const brand = new Map<string, Stat>();
  const tokenIndex = new Map<string, Set<string>>();
  const nowMs = now.getTime();

  for (const row of rows) {
    const key = descriptorKey(row.rawDescription);
    if (!key) continue;
    const posted = Date.parse(row.postedDate);
    const ageDays = Number.isFinite(posted) ? Math.max(0, (nowMs - posted) / 86400000) : 365;
    const weight = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);

    let stat = exact.get(key);
    if (!stat) {
      stat = emptyStat();
      exact.set(key, stat);
      for (const token of descriptorTokens(row.rawDescription).slice(0, 4)) {
        const keys = tokenIndex.get(token) ?? new Set<string>();
        keys.add(key);
        tokenIndex.set(token, keys);
      }
    }
    addRow(stat, row, weight);

    const lead = leadToken(row.rawDescription);
    if (lead) {
      let brandStat = brand.get(lead);
      if (!brandStat) {
        brandStat = emptyStat();
        brand.set(lead, brandStat);
      }
      addRow(brandStat, row, weight);
    }
  }

  for (const stat of exact.values()) {
    stat.recent.sort((a, b) => b.date.localeCompare(a.date));
    stat.recent.length = Math.min(stat.recent.length, RECENT_WINDOW);
  }
  return { exact, brand, tokenIndex, rowCount: rows.length };
}

function decideCategory(
  stat: Stat,
  amount: number,
): { categoryId: number; confidence: number; byUser: boolean } | null {
  let votes = amount < 0 ? stat.out : stat.in;
  let directionPenalty = 1;
  if (votes.size === 0) {
    votes = amount < 0 ? stat.in : stat.out;
    directionPenalty = 0.85;
  }
  if (votes.size === 0) return null;

  let totalWeight = 0;
  let totalRows = 0;
  let userWeight = 0;
  let userRows = 0;
  for (const v of votes.values()) {
    totalWeight += v.weight;
    totalRows += v.rows;
    userWeight += v.userWeight;
    userRows += v.userRows;
  }

  // Two hand-made choices, or a hand-made share of a small history, speak for the user.
  if (userRows >= 2 || (userRows >= 1 && userRows / totalRows >= 0.3)) {
    let best = -1;
    let bestWeight = -1;
    for (const [id, v] of votes) {
      if (v.userWeight > bestWeight) {
        bestWeight = v.userWeight;
        best = id;
      }
    }
    return {
      categoryId: best,
      confidence: 0.97 * (bestWeight / userWeight) * directionPenalty,
      byUser: true,
    };
  }

  let best = -1;
  let bestWeight = -1;
  for (const [id, v] of votes) {
    if (v.weight > bestWeight) {
      bestWeight = v.weight;
      best = id;
    }
  }
  let confidence = 0.88 * (bestWeight / totalWeight) * directionPenalty;
  // One hand-made exception among many model rows: keep the majority, flag the doubt.
  if (userRows === 1 && (votes.get(best)?.userRows ?? 0) === 0) confidence = Math.min(confidence, 0.6);
  return { categoryId: best, confidence, byUser: false };
}

function consensus(values: (string | null)[], total: number): string | null {
  const counts = new Map<string, number>();
  for (const v of values) if (v) bump(counts, v, 1);
  const best = top(counts);
  if (!best) return null;
  const count = counts.get(best.key) ?? 0;
  return count >= 2 && count / total >= CONSENSUS_SHARE ? best.key : null;
}

const NOTHING: Learned = {
  merchantName: null,
  categoryId: null,
  confidence: 0,
  basis: null,
  byUser: false,
  label: null,
  note: null,
  isRecurring: null,
  countryIso: null,
};

/** What history says about one incoming line. Never guesses past the evidence. */
export function learnedFor(
  model: LearningModel,
  line: { description: string; amount: number },
): Learned {
  const exact = model.exact.get(descriptorKey(line.description));
  if (exact) {
    const decided = decideCategory(exact, line.amount);
    const accepted = decided && decided.confidence >= ACCEPT_CONFIDENCE ? decided : null;
    const merchant = top(exact.merchants);
    const note = consensus(exact.recent.map((r) => r.note), exact.recent.length);
    return {
      merchantName: merchant?.key ?? null,
      categoryId: accepted?.categoryId ?? null,
      confidence: decided?.confidence ?? 0,
      basis: "exact",
      byUser: accepted?.byUser ?? false,
      label: consensus(exact.recent.map((r) => r.label), exact.recent.length),
      note: note && note.length <= NOTE_MAX_CARRY ? note : null,
      isRecurring:
        exact.rows >= 2 ? exact.recurringYes > exact.recurringNo : exact.recurringYes > 0 ? true : null,
      countryIso: top(exact.countries)?.key ?? null,
    };
  }

  // Same first word, new tail ("starbucks vivocity" after "starbucks raffles").
  const lead = leadToken(line.description);
  const brand = lead ? model.brand.get(lead) : undefined;
  if (brand && brand.rows >= BRAND_MIN_ROWS) {
    const decided = decideCategory(brand, line.amount);
    const merchant = top(brand.merchants);
    const agreement = decided ? decided.confidence / (decided.byUser ? 0.97 : 0.88) : 0;
    if (decided && agreement >= BRAND_MIN_AGREEMENT && merchant && merchant.share >= BRAND_MIN_AGREEMENT) {
      return {
        ...NOTHING,
        merchantName: merchant.key,
        categoryId: decided.categoryId,
        confidence: 0.8 * agreement,
        basis: "brand",
        byUser: decided.byUser,
        countryIso: null,
      };
    }
  }
  return NOTHING;
}

/**
 * Merchants from history that share words with a line. Handed to the model as
 * naming examples, so a new store of a known chain reuses the user's own name.
 */
export function nearestKnownMerchants(
  model: LearningModel,
  description: string,
  limit: number,
): { merchantName: string; categoryId: number | null }[] {
  const tokens = descriptorTokens(description).slice(0, 4);
  const scores = new Map<string, number>();
  tokens.forEach((token, position) => {
    const keys = model.tokenIndex.get(token);
    if (!keys || keys.size > 400) return;
    for (const key of keys) bump(scores, key, position === 0 ? 2 : 1);
  });

  const out: { merchantName: string; categoryId: number | null }[] = [];
  const seen = new Set<string>();
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  for (const [key] of ranked) {
    const stat = model.exact.get(key);
    const merchant = stat ? top(stat.merchants)?.key : null;
    if (!stat || !merchant || seen.has(merchant)) continue;
    seen.add(merchant);
    const votes = new Map<number, number>();
    for (const [id, v] of stat.out) bump(votes, id, v.weight);
    for (const [id, v] of stat.in) bump(votes, id, v.weight);
    out.push({ merchantName: merchant, categoryId: top(votes)?.key ?? null });
    if (out.length >= limit) break;
  }
  return out;
}
