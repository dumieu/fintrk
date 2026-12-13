import { descriptorKey, identityTokens, leadToken, samePayee, substantiveTokens } from "./descriptor";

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
  /** Full payee identity -> row count. A shared 4-word prefix is not enough. */
  identities: Map<string, number>;
};

export type LearningModel = {
  exact: Map<string, Stat>;
  brand: Map<string, Stat>;
  /** token -> descriptor keys containing it, for nearest-merchant lookups. */
  tokenIndex: Map<string, Set<string>>;
  rowCount: number;
  /**
   * A payee word that one business owns. "aia" -> "aia singapore pte lt".
   * Built only from rows whose display name actually contains that word.
   */
  owners: Map<string, string>;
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
    identities: new Map(),
  };
}

const MIN_OWNER_ROWS = 2;
const OWNER_SHARE = 0.8;

/**
 * When one business owns a word printed on the line ("aia") and the display
 * name is a different business, this returns the owner's name. A shortening
 * that shares no owned word ("amazon" for "AMZN") returns null.
 */
export function copiedPayee(
  description: string,
  merchantName: string,
  owners: Map<string, string>,
): string | null {
  const described = substantiveTokens(description);
  const [lead] = described;
  if (!lead) return null;
  const nameTokens = substantiveTokens(merchantName);
  if (nameTokens.includes(lead) || nameTokens.some((token) => described.includes(token))) return null;
  const found = owners.get(lead);
  if (!found || found === merchantName) return null;
  const ownerTokens = substantiveTokens(found);
  if (!ownerTokens.every((token) => described.includes(token))) return null;
  if (nameTokens.some((token) => ownerTokens.includes(token))) return null;
  return found;
}

function payeeOwners(rows: HistoryRow[]): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const merchant = row.merchantName?.trim().toLowerCase();
    if (!merchant) continue;
    const [lead] = substantiveTokens(row.rawDescription);
    const nameTokens = new Set(substantiveTokens(merchant));
    if (lead && nameTokens.has(lead)) {
      const token = lead;
      let bucket = votes.get(token);
      if (!bucket) {
        bucket = new Map();
        votes.set(token, bucket);
      }
      bump(bucket, merchant, 1);
    }
  }
  const owners = new Map<string, string>();
  for (const [token, bucket] of votes) {
    let best = "";
    let bestN = 0;
    let total = 0;
    for (const [merchant, n] of bucket) {
      total += n;
      if (n > bestN) {
        bestN = n;
        best = merchant;
      }
    }
    if (best && bestN >= MIN_OWNER_ROWS && bestN / total >= OWNER_SHARE) owners.set(token, best);
  }
  return owners;
}

/**
 * A name copied off a different payee is dropped, and so is the category that
 * arrived with it. A name the user or a rule set is kept. A shortening with
 * no competing owner ("amazon" for "AMZN") is kept.
 */
export type PayeeCorrection = {
  merchantName: string;
  /** Consensus category of the real payee. Null when that payee has no settled category. */
  categoryId: number | null;
};

/**
 * Rows whose display name belongs to a different business than the one printed
 * on the line. The replacement is the business that owns that printed word.
 * Names the user set by hand are left alone. Shortenings with no competing
 * owner are left alone.
 */
export function payeeCorrections(
  rows: Pick<HistoryRow, "rawDescription" | "merchantName" | "categoryId" | "categorySource">[],
): (PayeeCorrection | null)[] {
  const owners = payeeOwners(rows as HistoryRow[]);
  const categories = new Map<string, Map<number, number>>();
  for (const row of rows) {
    const merchant = row.merchantName?.trim().toLowerCase();
    if (!merchant || row.categoryId == null) continue;
    if (copiedPayee(row.rawDescription, merchant, owners)) continue;
    const nameTokens = new Set(substantiveTokens(merchant));
    if (!substantiveTokens(row.rawDescription).some((token) => nameTokens.has(token))) continue;
    let bucket = categories.get(merchant);
    if (!bucket) {
      bucket = new Map();
      categories.set(merchant, bucket);
    }
    bump(bucket, row.categoryId, 1);
  }
  return rows.map((row) => {
    const merchant = row.merchantName?.trim().toLowerCase();
    if (!merchant || row.categorySource === "user" || row.categorySource === "rule") return null;
    const next = copiedPayee(row.rawDescription, merchant, owners);
    if (!next || next === merchant) return null;
    const bucket = categories.get(next);
    let categoryId: number | null = null;
    if (bucket) {
      let best = -1;
      let bestN = 0;
      let total = 0;
      for (const [id, n] of bucket) {
        total += n;
        if (n > bestN) {
          bestN = n;
          best = id;
        }
      }
      if (bestN >= MIN_OWNER_ROWS && bestN / total >= OWNER_SHARE) categoryId = best;
    }
    return { merchantName: next, categoryId };
  });
}

function teachable(row: HistoryRow, owners: Map<string, string>): HistoryRow {
  if (!row.merchantName) return row;
  if (row.categorySource === "user" || row.categorySource === "rule") return row;
  if (!copiedPayee(row.rawDescription, row.merchantName, owners)) return row;
  return { ...row, merchantName: null, categoryId: null, label: null, note: null };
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
  const identity = identityTokens(row.rawDescription).join(" ");
  bump(stat.identities, identity, 1);
}

export function buildLearningModel(rows: HistoryRow[], now: Date = new Date()): LearningModel {
  const exact = new Map<string, Stat>();
  const brand = new Map<string, Stat>();
  const tokenIndex = new Map<string, Set<string>>();
  const nowMs = now.getTime();
  const owners = payeeOwners(rows);

  for (const row of rows) {
    const key = descriptorKey(row.rawDescription);
    if (!key) continue;
    const teaching = teachable(row, owners);
    const posted = Date.parse(row.postedDate);
    const ageDays = Number.isFinite(posted) ? Math.max(0, (nowMs - posted) / 86400000) : 365;
    const weight = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);

    let stat = exact.get(key);
    if (!stat) {
      stat = emptyStat();
      exact.set(key, stat);
      for (const token of identityTokens(row.rawDescription).slice(0, 4)) {
        const keys = tokenIndex.get(token) ?? new Set<string>();
        keys.add(key);
        tokenIndex.set(token, keys);
      }
    }
    addRow(stat, teaching, weight);

    const lead = leadToken(row.rawDescription);
    if (lead) {
      let brandStat = brand.get(lead);
      if (!brandStat) {
        brandStat = emptyStat();
        brand.set(lead, brandStat);
      }
      addRow(brandStat, teaching, weight);
    }
  }

  for (const stat of exact.values()) {
    stat.recent.sort((a, b) => b.date.localeCompare(a.date));
    stat.recent.length = Math.min(stat.recent.length, RECENT_WINDOW);
  }
  return { exact, brand, tokenIndex, rowCount: rows.length, owners };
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
  const lineId = identityTokens(line.description).join(" ");
  const exact = model.exact.get(descriptorKey(line.description));
  if (exact && exact.rows > 0 && (exact.identities.get(lineId) ?? 0) / exact.rows >= CONSENSUS_SHARE) {
    const own = exact.identities.get(lineId) ?? 0;
    const decided = decideCategory(exact, line.amount);
    const accepted = decided && decided.confidence >= ACCEPT_CONFIDENCE ? decided : null;
    const merchant = top(exact.merchants);
    const named = merchant && merchant.share >= CONSENSUS_SHARE ? merchant.key : null;
    // A name with no shared word is allowed only when this bucket is one line
    // ("AMZN MKTP" filed as "amazon") and no other business owns a word on it.
    const copied = named ? copiedPayee(line.description, named, model.owners) : null;
    const safeName =
      named && !copied && (samePayee(line.description, named) || own === exact.rows) ? named : null;
    if (safeName || accepted) {
      const note = consensus(exact.recent.map((r) => r.note), exact.recent.length);
      return {
        merchantName: safeName,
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
  }

  // Same first word, new tail ("starbucks vivocity" after "starbucks raffles").
  const lead = leadToken(line.description);
  const brand = lead ? model.brand.get(lead) : undefined;
  if (brand && brand.rows >= BRAND_MIN_ROWS) {
    const decided = decideCategory(brand, line.amount);
    const merchant = top(brand.merchants);
    const agreement = decided ? decided.confidence / (decided.byUser ? 0.97 : 0.88) : 0;
    if (
      decided &&
      agreement >= BRAND_MIN_AGREEMENT &&
      merchant &&
      merchant.share >= BRAND_MIN_AGREEMENT &&
      samePayee(line.description, merchant.key) &&
      !copiedPayee(line.description, merchant.key, model.owners)
    ) {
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
  const tokens = identityTokens(description).slice(0, 4);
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
    if (!stat || !merchant || seen.has(merchant) || !samePayee(description, merchant)) continue;
    seen.add(merchant);
    const votes = new Map<number, number>();
    for (const [id, v] of stat.out) bump(votes, id, v.weight);
    for (const [id, v] of stat.in) bump(votes, id, v.weight);
    out.push({ merchantName: merchant, categoryId: top(votes)?.key ?? null });
    if (out.length >= limit) break;
  }
  return out;
}
