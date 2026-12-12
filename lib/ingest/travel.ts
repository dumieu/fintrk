/**
 * Foreign-currency spend is filed under Travel when the user has that
 * setting on. The Travel subcategory is picked by word overlap with whatever
 * subcategories the user actually has, so renamed or added ones keep working.
 */

/**
 * Synonym thesaurus - groups of related spending-concept words.
 * NOT tied to any category name or slug; purely a word-similarity aid.
 * When a travel subcategory name contains a word from a group, all words
 * in that group become associated with that subcategory.
 */
const SYNONYM_GROUPS: string[][] = [
  ["meal", "food", "restaurant", "grocery", "dining", "cafe", "bar", "nightlife", "delivery", "supermarket", "drink", "coffee", "deli", "bakery", "eat", "bistro", "cuisine"],
  ["flight", "airline", "air", "plane", "aviation", "airport", "boarding"],
  ["accommodation", "hotel", "hostel", "lodging", "stay", "airbnb", "motel", "resort", "inn"],
  ["car", "vehicle", "automobile", "rental", "hire", "lease"],
  ["activity", "tour", "museum", "attraction", "sightseeing", "entertainment", "event", "concert", "hobby", "sport", "fitness", "recreation", "show", "theater", "cinema"],
  ["insurance", "coverage", "policy", "protection"],
  ["transport", "fuel", "gas", "petrol", "parking", "taxi", "uber", "ride", "transit", "train", "bus", "fare", "toll"],
  ["shop", "apparel", "clothing", "retail", "purchase", "store", "mall", "boutique", "technology", "electronics"],
];

const synonymIndex = new Map<string, Set<string>>();
for (const group of SYNONYM_GROUPS) {
  const s = new Set(group);
  for (const w of group) synonymIndex.set(w, s);
}

function tokenize(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
}

function stem(word: string): string {
  if (word.endsWith("ies") && word.length > 4) return word.slice(0, -3) + "y";
  if (word.endsWith("ses") || word.endsWith("zes")) return word.slice(0, -2);
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) return word.slice(0, -1);
  return word;
}

function expandTokens(tokens: string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of tokens) {
    out.add(raw);
    const stemmed = stem(raw);
    out.add(stemmed);
    for (const form of [raw, stemmed]) {
      const group = synonymIndex.get(form);
      if (group) for (const w of group) out.add(w);
    }
  }
  return out;
}

/**
 * Returns a function that maps an original non-travel category suggestion
 * to the best-fitting Travel subcategory by word/synonym overlap.
 * Adapts automatically to whatever subcategories exist under Travel.
 */
export function buildTravelMatcher(
  travelChildren: { name: string; slug: string }[],
  fallbackSlug: string | null,
): (originalSuggestion: string) => string {
  const scored = travelChildren
    .filter((c) => !/\bother\b/i.test(c.name))
    .map((c) => ({
      slug: c.slug,
      keywords: expandTokens([...tokenize(c.name), ...tokenize(c.slug)]),
    }));

  return (originalSuggestion: string): string => {
    const inputTokens = expandTokens(tokenize(originalSuggestion));
    let best: string | null = null;
    let bestScore = 0;
    for (const sub of scored) {
      let score = 0;
      for (const w of inputTokens) {
        if (sub.keywords.has(w)) score++;
      }
      if (score > bestScore) {
        bestScore = score;
        best = sub.slug;
      }
    }
    return best ?? fallbackSlug ?? "other";
  };
}

function normalizedIso(code: string | null | undefined): string {
  return (code ?? "").trim().toUpperCase();
}

export function isTravelOverrideMatch(
  txn: { foreign_currency?: string | null; base_currency: string },
  detectTravel: "Yes" | "No",
  userMainCurrency: string | null,
): boolean {
  if (detectTravel !== "Yes") return false;
  const foreign = normalizedIso(txn.foreign_currency);
  const base = normalizedIso(txn.base_currency);
  const main = normalizedIso(userMainCurrency);
  const hasNonUsdForeign = foreign !== "" && foreign !== "USD";
  const baseDiffersFromMain = main !== "" && base !== "" && base !== main;
  return hasNonUsdForeign || baseDiffersFromMain;
}
