/** Regional indicator emoji from ISO 3166-1 alpha-2 (e.g. SG → 🇸🇬). */
export function flagEmoji(iso2: string | null | undefined): string {
  if (!iso2 || iso2.length !== 2) return "";
  const upper = iso2.toUpperCase();
  const base = 0x1f1e6;
  const chars: string[] = [];
  for (let i = 0; i < 2; i++) {
    const c = upper.charCodeAt(i);
    if (c < 65 || c > 90) return "";
    chars.push(String.fromCodePoint(base + (c - 65)));
  }
  return chars.join("");
}

export function countryDisplayName(iso2: string | null | undefined, locale = "en"): string {
  if (!iso2 || iso2.length !== 2) return "";
  try {
    const name = new Intl.DisplayNames([locale], { type: "region" }).of(iso2.toUpperCase());
    return name ?? iso2.toUpperCase();
  } catch {
    return iso2.toUpperCase();
  }
}

/** Names a person might type for a country, besides the display name. */
const COUNTRY_ALIASES = [
  "turkey",
  "turkiye",
  "türkiye",
  "czech republic",
  "czechia",
  "uae",
  "uk",
  "usa",
  "hong kong",
  "south korea",
  "north korea",
  "ivory coast",
  "cote d'ivoire",
];

let countryNames: Set<string> | null = null;

function countryNameSet(): Set<string> {
  if (countryNames) return countryNames;
  const names = new Set<string>(COUNTRY_ALIASES);
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const label = countryLabel(String.fromCharCode(a) + String.fromCharCode(b));
      if (label) names.add(label.toLowerCase());
    }
  }
  countryNames = names;
  return names;
}

/** Country name that fits the 20-character label field. Null when the code is not a country. */
export function countryLabel(iso2: string | null | undefined): string | null {
  const code = (iso2 ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  const name = countryDisplayName(code);
  if (!name || name.toUpperCase() === code || name.length > 20) return null;
  return name;
}

/** True when this label is a country name, so a newer country can replace it. */
export function isCountryLabel(value: string | null | undefined): boolean {
  const name = (value ?? "").trim().toLowerCase();
  if (!name) return false;
  return countryNameSet().has(name);
}

export function transactionTypeLabel(isRecurring: boolean, hasForeignCurrency: boolean): string {
  const parts: string[] = [];
  if (isRecurring) parts.push("Recurring");
  if (hasForeignCurrency) parts.push("Foreign currency");
  if (parts.length === 0) return "Standard";
  return parts.join(" · ");
}
