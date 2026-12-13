/**
 * Where a travel charge happened.
 *
 * A country is returned only when the statement itself proves one:
 * the card terminal's country, a currency used by one country, or a city
 * that belongs to one country. A booking site's office, an airline's home,
 * and the card's own country are not the trip.
 */

import { countryLabel, isCountryLabel } from "@/lib/transaction-flags";

const EXCLUSIVE_CURRENCY: Record<string, string> = {
  AED: "AE",
  AUD: "AU",
  BRL: "BR",
  CAD: "CA",
  CHF: "CH",
  CLP: "CL",
  CNY: "CN",
  CZK: "CZ",
  DKK: "DK",
  EGP: "EG",
  GBP: "GB",
  HKD: "HK",
  HUF: "HU",
  IDR: "ID",
  ILS: "IL",
  INR: "IN",
  JPY: "JP",
  KRW: "KR",
  MXN: "MX",
  MYR: "MY",
  NOK: "NO",
  NZD: "NZ",
  PHP: "PH",
  PLN: "PL",
  QAR: "QA",
  RON: "RO",
  SAR: "SA",
  SEK: "SE",
  THB: "TH",
  TRY: "TR",
  TWD: "TW",
  VND: "VN",
  ZAR: "ZA",
};

/** Printed as a card-terminal country, but also an ordinary word or a company suffix. */
const AMBIGUOUS_TERMINAL = new Set([
  "AG", "AM", "AT", "BE", "BY", "CO", "DO", "ID", "IN", "IS", "LA", "ME", "MY", "NO", "PE", "SA", "SO", "TO",
]);

const TERMINAL_OK = new Set([
  "AD", "AE", "AL", "AR", "AU", "BA", "BD", "BG", "BH", "BR", "CA", "CH", "CL", "CN", "CR", "CY", "CZ", "DE",
  "DK", "EE", "EG", "ES", "FI", "FJ", "FR", "GB", "GE", "GH", "GR", "HK", "HR", "HU", "IE", "IL", "IT", "JM",
  "JO", "JP", "KE", "KH", "KR", "KW", "KZ", "LB", "LK", "LT", "LU", "LV", "MA", "MC", "MD", "MK", "MM", "MN",
  "MT", "MU", "MV", "MX", "NG", "NL", "NP", "NZ", "OM", "PA", "PH", "PK", "PL", "PT", "QA", "RO", "RS", "RU",
  "SE", "SG", "SI", "SK", "TH", "TR", "TW", "UA", "US", "UY", "VN", "ZA",
]);

/** City or country words that belong to one country. Short and ambiguous names are left out. */
const PLACES: Array<[string, string[]]> = [
  ["RO", ["romania", "bucharest", "bucuresti", "cluj", "cluj napoca", "turda", "timisoara", "brasov", "iasi", "constanta", "sibiu", "oradea", "floresti"]],
  ["TR", ["turkey", "turkiye", "istanbul", "ankara", "izmir", "antalya", "nevsehir", "goreme", "derinkuyu", "kayseri", "bodrum", "cappadocia", "urgup", "kusadasi"]],
  ["IT", ["italy", "italia", "rome", "roma", "milan", "milano", "florence", "firenze", "venice", "venezia", "arezzo", "pienza", "frangart", "tortona", "valdichiana", "naples", "napoli", "tuscany", "toscana"]],
  ["JP", ["japan", "tokyo", "osaka", "kyoto", "yokohama", "hiroshima", "sapporo", "nagoya", "fukuoka", "okinawa"]],
  ["FR", ["france", "paris", "lyon", "marseille", "bordeaux", "toulouse", "strasbourg"]],
  ["DE", ["germany", "deutschland", "berlin", "munich", "munchen", "frankfurt", "hamburg", "cologne", "koln", "dusseldorf"]],
  ["GB", ["united kingdom", "england", "scotland", "wales", "london", "manchester", "edinburgh", "glasgow", "liverpool", "bristol"]],
  ["CH", ["switzerland", "geneva", "geneve", "zurich", "zuerich", "bern", "basel", "cointrin", "lucerne", "luzern"]],
  ["TH", ["thailand", "bangkok", "phuket", "chiang mai", "chiangmai", "pattaya"]],
  ["AE", ["united arab emirates", "dubai", "abu dhabi"]],
  ["SG", ["singapore", "sentosa", "vivocity", "changi", "orchard", "marina bay"]],
  ["NZ", ["new zealand", "auckland", "wellington", "queenstown", "christchurch"]],
  ["AU", ["australia", "sydney", "melbourne", "brisbane", "perth", "adelaide"]],
  ["IN", ["india", "mumbai", "delhi", "new delhi", "bengaluru", "bangalore", "chennai", "kolkata", "hyderabad", "goa"]],
  ["MY", ["malaysia", "kuala lumpur", "penang", "langkawi"]],
  ["ID", ["indonesia", "jakarta", "bali", "denpasar", "ubud"]],
  ["HK", ["hong kong"]],
  ["CN", ["china", "beijing", "shanghai", "shenzhen", "guangzhou"]],
  ["TW", ["taiwan", "taipei"]],
  ["KR", ["south korea", "korea", "seoul", "busan"]],
  ["VN", ["vietnam", "hanoi", "ho chi minh", "saigon"]],
  ["PH", ["philippines", "manila", "cebu"]],
  ["QA", ["qatar", "doha"]],
  ["NL", ["netherlands", "holland", "amsterdam", "rotterdam", "utrecht"]],
  ["ES", ["spain", "espana", "madrid", "barcelona", "seville", "sevilla", "valencia", "malaga"]],
  ["PT", ["portugal", "lisbon", "lisboa", "porto"]],
  ["GR", ["greece", "athens", "santorini", "mykonos"]],
  ["AT", ["austria", "vienna", "wien", "salzburg", "innsbruck"]],
  ["BE", ["belgium", "brussels", "bruxelles", "brugge", "bruges"]],
  ["IE", ["ireland", "dublin"]],
  ["US", ["united states", "new york", "los angeles", "san francisco", "chicago", "seattle", "boston", "miami", "las vegas"]],
  ["CA", ["canada", "toronto", "vancouver", "montreal", "calgary"]],
  ["MX", ["mexico", "cancun", "mexico city", "playa del carmen"]],
  ["ZA", ["south africa", "cape town", "johannesburg"]],
  ["EG", ["egypt", "cairo"]],
  ["MA", ["morocco", "marrakech", "marrakesh", "casablanca"]],
  ["KH", ["cambodia", "phnom penh", "siem reap"]],
  ["LK", ["sri lanka", "colombo"]],
  ["MV", ["maldives"]],
  ["NP", ["nepal", "kathmandu"]],
  ["NO", ["norway", "oslo", "bergen"]],
  ["SE", ["sweden", "stockholm", "gothenburg"]],
  ["DK", ["denmark", "copenhagen"]],
  ["FI", ["finland", "helsinki"]],
  ["PL", ["poland", "warsaw", "krakow", "cracow"]],
  ["HU", ["hungary", "budapest"]],
  ["CZ", ["czechia", "czech republic", "prague", "praha"]],
  ["HR", ["croatia", "dubrovnik", "zagreb"]],
  ["IS", ["iceland", "reykjavik"]],
];

const PLACE_COUNTRY = new Map<string, string>();
for (const [country, names] of PLACES) {
  for (const name of names) PLACE_COUNTRY.set(name, country);
}

export type TravelCountryInput = {
  description: string;
  merchantName?: string | null;
  foreignCurrency?: string | null;
  baseCurrency?: string | null;
  /** Country already on the row, usually a model or history guess. */
  currentCountry?: string | null;
  /** Country of the card or the account. Not a trip by itself. */
  homeCountry?: string | null;
  /** True when this row is filed under Travel. False homes are cleared only then. */
  isTravel?: boolean;
};

export type TravelCountryDecision = {
  /** Replace the stored country with this. Null clears a false label. */
  apply: boolean;
  countryIso: string | null;
};

function iso(value: string | null | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

/** Account currency that belongs to one country. Used only to spot a false home label. */
const HOME_OF_BASE: Record<string, string> = { SGD: "SG" };

function homeCountryOf(input: TravelCountryInput): string {
  return iso(input.homeCountry) || HOME_OF_BASE[iso(input.baseCurrency)] || "";
}

function blob(input: TravelCountryInput): string {
  return `${input.merchantName ?? ""}\n${input.description}`;
}

/** Drop the office city of a booking site, Uber, or Sixt. The trip is not there. */
function withoutCompanyOffice(text: string): string {
  let out = text;
  if (/\bbooking(?:\.com)?\b|\bbkg\b/i.test(out)) {
    out = out.replace(/\bamsterdam\b/gi, " ").replace(/\blondon\b/gi, " ");
  }
  if (/\buber/i.test(out)) out = out.replace(/\bamsterdam\b/gi, " ");
  if (/\bsixt\b/i.test(out)) out = out.replace(/\bpullach\b/gi, " ");
  return out;
}

function exclusiveCountry(currency: string | null | undefined, baseCurrency: string | null | undefined): string | null {
  const code = iso(currency);
  const base = iso(baseCurrency);
  if (!code || code === base) return null;
  return EXCLUSIVE_CURRENCY[code] ?? null;
}

/** Visa/Mastercard print the terminal country as the last two letters: "FRANGART IT". */
function terminalCountry(description: string): string | null {
  const tokens = description.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  if (tokens.length < 2) return null;
  const code = tokens[tokens.length - 1] ?? "";
  const city = tokens[tokens.length - 2] ?? "";
  if (!/^[A-Z]{2}$/.test(code) || city.length < 3) return null;
  if (AMBIGUOUS_TERMINAL.has(code)) {
    const place = PLACE_COUNTRY.get(city.toLowerCase());
    return place === code ? code : null;
  }
  return TERMINAL_OK.has(code) ? code : null;
}

function mentionedCountries(text: string): Set<string> {
  const found = new Set<string>();
  const lower = withoutCompanyOffice(text).toLowerCase();
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  const tokenSet = new Set(tokens);
  for (const [name, country] of PLACE_COUNTRY) {
    if (name.includes(" ")) {
      if (lower.includes(name)) found.add(country);
      continue;
    }
    if (tokenSet.has(name)) {
      found.add(country);
      continue;
    }
    // Card files glue the city onto the merchant: "STIKAYSERI", "YERALTINEVSEHIR".
    if (name.length >= 6 && tokens.some((token) => token.endsWith(name) && token.length - name.length <= 4)) {
      found.add(country);
    }
  }
  return found;
}

/** Countries that are the seller's office, not the trip, when nothing else locates it. */
function companyOfficeCountries(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  if (/\bbooking(?:\.com)?\b|\bbkg\b/.test(lower)) {
    out.add("NL");
    out.add("GB");
    out.add("US");
  }
  if (/\buber/.test(lower)) out.add("NL");
  if (/\bsixt\b/.test(lower) && /\bpullach\b/.test(lower)) out.add("DE");
  if (/\bairbnb\b/.test(lower)) {
    out.add("US");
    out.add("IE");
  }
  if (/\brentalcars(?:\.com)?\b/.test(lower)) out.add("GB");
  if (/\b(?:singaporeair|singapore airlines|singapore air)\b/.test(lower)) out.add("SG");
  if (/\bturkish\s*air/.test(lower)) out.add("TR");
  if (/\blufthansa\b/.test(lower)) out.add("DE");
  if (/\bqantas\b/.test(lower)) out.add("AU");
  if (/\bjetstar\b/.test(lower)) out.add("AU");
  if (/\bemirates\b/.test(lower)) out.add("AE");
  if (/\bqatar\s*air/.test(lower)) out.add("QA");
  if (/\betihad\b/.test(lower)) out.add("AE");
  if (/\bcathay\b/.test(lower)) out.add("HK");
  if (/\bryanair\b/.test(lower)) out.add("IE");
  if (/\beasyjet\b/.test(lower)) out.add("GB");
  if (/\bscoot\b/.test(lower)) out.add("SG");
  if (/\bairasia\b|\bair\s*asia\b/.test(lower)) out.add("MY");
  if (/\bbritish\s+airways\b/.test(lower)) out.add("GB");
  return out;
}

/** A fare or a booking site. Its office and its billing currency are not the trip. */
function sellerKind(text: string): "airline" | "agent" | "local" {
  const lower = text.toLowerCase();
  if (
    /\b(?:qatar\s*air|singapore\s*air|turkish\s*air|lufthansa|jetstar|qantas|emirates|etihad|cathay|ryanair|easyjet|scoot|airasia|air\s*asia|british\s+airways)/.test(
      lower,
    )
  ) {
    return "airline";
  }
  if (/\b(?:booking(?:\.com)?|bkg\b|airbnb|rentalcars|expedia|agoda|skyscanner|viator|headout|klook|getyourguide)\b/.test(lower)) {
    return "agent";
  }
  return "local";
}

function locate(input: TravelCountryInput): string | null {
  const text = blob(input);
  const kind = sellerKind(text);
  const acceptor = terminalCountry(input.description);
  // An airline's fare currency is the seller's, not where the passenger went.
  const priced = kind === "airline" ? null : exclusiveCountry(input.foreignCurrency, input.baseCurrency);
  // A website's city is the company's office. A shop counter names the city on its own.
  const website = /\bwww\.|\.com\b/i.test(text);
  const places = kind === "local" && !website ? mentionedCountries(text) : new Set<string>();

  if (acceptor && priced && acceptor !== priced) return null;
  if (acceptor) {
    if (places.size > 0 && !places.has(acceptor)) return null;
    return acceptor;
  }
  if (priced) {
    if (places.size > 0 && !places.has(priced)) return null;
    return priced;
  }
  if (places.size === 1) return [...places][0] ?? null;
  return null;
}

export function decideTravelCountry(input: TravelCountryInput): TravelCountryDecision {
  const found = locate(input);
  if (found) return { apply: true, countryIso: found };

  if (!input.isTravel) return { apply: false, countryIso: null };

  const current = iso(input.currentCountry);
  if (!current) return { apply: false, countryIso: null };

  const home = homeCountryOf(input);
  const kind = sellerKind(blob(input));
  const foreign = iso(input.foreignCurrency);
  const base = iso(input.baseCurrency);
  const pricedAbroad = foreign !== "" && foreign !== base;
  const office = companyOfficeCountries(blob(input));

  if (office.has(current)) return { apply: true, countryIso: null };
  if ((kind === "airline" || kind === "agent") && home && current === home) {
    return { apply: true, countryIso: null };
  }
  if (home && current === home && pricedAbroad) return { apply: true, countryIso: null };
  return { apply: false, countryIso: null };
}

/**
 * A model's country, after the same proof rules. The statement wins when it
 * names a country. A guess that is only the seller's office or the card's
 * home is dropped. Otherwise the guess stands.
 */
export function countryFromModel(input: TravelCountryInput, proposed: string | null): string | null {
  const code = (proposed ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  const decision = decideTravelCountry({ ...input, currentCountry: code, isTravel: true });
  if (decision.apply) return decision.countryIso;
  return code;
}

/**
 * Label to store on a travel row. A country name fills an empty label and
 * replaces an older country name. A country name is removed when this row
 * has no country. A label the user wrote ("Work") stays. A merchant rule
 * is locked and stays.
 */
export function travelRowLabel(input: {
  isTravel: boolean;
  countryIso: string | null;
  label: string | null;
  labelLocked: boolean;
}): string | null {
  if (!input.isTravel || input.labelLocked) return input.label;
  const next = countryLabel(input.countryIso);
  if (next) {
    if (input.label && !isCountryLabel(input.label)) return input.label;
    return next;
  }
  // A country copied from another charge does not belong on a row with no country.
  if (input.label && isCountryLabel(input.label)) return null;
  return input.label;
}
