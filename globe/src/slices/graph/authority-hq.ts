import type { AuthorityHeadquarters } from "../../ports/epistemic-graph.js";

interface IssuingBodyRule {
  /** Strictly case-sensitive acronym matcher (no /i) rejecting lowercase English words & hyphenated chemistry prefixes. */
  readonly acronymPattern?: RegExp;
  /** Case-insensitive full official issuing-body name matcher. */
  readonly fullNamePattern?: RegExp;
  /** When set, acronym matches apply only for matching jurisdiction prefixes (or explicit authorityHint). */
  readonly domesticJurisdictionPrefix?: string;
  readonly hq: AuthorityHeadquarters;
}

const ISSUING_BODY_RULES: readonly IssuingBodyRule[] = [
  {
    acronymPattern: /(?<![A-Za-z0-9-])BIPM(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\bBureau International des Poids et Mesures\b/i,
    hq: { body: "BIPM", city: "Sevres", lon: 2.2206, lat: 48.8294 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])(?:ISO\/IEC|ISO|IEC)(?:[\s-]\d+)?(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\b(?:International Organization for Standardization|International Electrotechnical Commission)\b/i,
    hq: { body: "ISO/IEC", city: "Geneva", lon: 6.1432, lat: 46.2044 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])WHO(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\bWorld Health Organization\b/i,
    hq: { body: "WHO", city: "Geneva", lon: 6.1342, lat: 46.2328 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])(?:ITU|WMO|WTO|WIPO|UNHCR|UNCTAD)(?![A-Za-z0-9]|-[A-Za-z])/,
    hq: { body: "UN Specialized Agency", city: "Geneva", lon: 6.1404, lat: 46.2267 },
  },
  {
    fullNamePattern: /\b(?:United Nations|UN Charter|UN Security Council)\b/i,
    hq: { body: "UN", city: "Geneva", lon: 6.1404, lat: 46.2267 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])NIST(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\bNational Institute of Standards and Technology\b/i,
    hq: { body: "NIST", city: "Gaithersburg", lon: -77.2161, lat: 39.1349 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])(?:IEEE|IETF|RFC\s?\d{3,5})(?![A-Za-z0-9]|-[A-Za-z])/,
    hq: { body: "IEEE/IETF", city: "Washington", lon: -77.0369, lat: 38.9072 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])IMO(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\bInternational Maritime Organization\b/i,
    hq: { body: "IMO", city: "London", lon: -0.1217, lat: 51.4937 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])ICAO(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\bInternational Civil Aviation Organization\b/i,
    hq: { body: "ICAO", city: "Montreal", lon: -73.5639, lat: 45.5008 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])IAEA(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\bInternational Atomic Energy Agency\b/i,
    hq: { body: "IAEA", city: "Vienna", lon: 16.4165, lat: 48.2347 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])(?:UNESCO|OECD)(?![A-Za-z0-9]|-[A-Za-z])/,
    hq: { body: "UNESCO/OECD", city: "Paris", lon: 2.306, lat: 48.8498 },
  },
  {
    acronymPattern: /(?<![A-Za-z0-9-])(?:AEMO|ASIC|APRA|ACCC)(?![A-Za-z0-9]|-[A-Za-z])/,
    fullNamePattern: /\b(?:Commonwealth of Australia|Parliament of Australia)\b/i,
    domesticJurisdictionPrefix: "AU",
    hq: { body: "Commonwealth of Australia", city: "Canberra", lon: 149.1244, lat: -35.3082 },
  },
];

const JURISDICTION_CAPITALS: Readonly<Record<string, AuthorityHeadquarters>> = {
  AU: { body: "Australia", city: "Canberra", lon: 149.13, lat: -35.2809 },
  "AU-NSW": { body: "New South Wales", city: "Sydney", lon: 151.2093, lat: -33.8688 },
  "AU-QLD": { body: "Queensland", city: "Brisbane", lon: 153.0251, lat: -27.4698 },
  "AU-VIC": { body: "Victoria", city: "Melbourne", lon: 144.9631, lat: -37.8136 },
  "AU-SA": { body: "South Australia", city: "Adelaide", lon: 138.6007, lat: -34.9285 },
  "AU-WA": { body: "Western Australia", city: "Perth", lon: 115.8605, lat: -31.9505 },
  "AU-TAS": { body: "Tasmania", city: "Hobart", lon: 147.3272, lat: -42.8821 },
  "AU-ACT": { body: "Australian Capital Territory", city: "Canberra", lon: 149.13, lat: -35.2809 },
  "AU-NT": { body: "Northern Territory", city: "Darwin", lon: 130.8456, lat: -12.4634 },
  NZ: { body: "New Zealand", city: "Wellington", lon: 174.7762, lat: -41.2865 },
  US: { body: "United States", city: "Washington", lon: -77.0369, lat: 38.9072 },
  GB: { body: "United Kingdom", city: "London", lon: -0.1276, lat: 51.5072 },
  UK: { body: "United Kingdom", city: "London", lon: -0.1276, lat: 51.5072 },
  EU: { body: "European Union", city: "Brussels", lon: 4.3517, lat: 50.8503 },
  CA: { body: "Canada", city: "Ottawa", lon: -75.6972, lat: 45.4215 },
  JP: { body: "Japan", city: "Tokyo", lon: 139.6917, lat: 35.6895 },
  SG: { body: "Singapore", city: "Singapore", lon: 103.8198, lat: 1.3521 },
  CH: { body: "Switzerland", city: "Bern", lon: 7.4474, lat: 46.948 },
  DE: { body: "Germany", city: "Berlin", lon: 13.405, lat: 52.52 },
  FR: { body: "France", city: "Paris", lon: 2.3522, lat: 48.8566 },
};

const STRICTLY_UNIVERSAL_JURISDICTIONS = new Set(["UNIV", "UNIVERSAL"]);
const NON_GEO_INTERNATIONAL_JURISDICTIONS = new Set(["INTL", "GLOBAL", "MULTILATERAL", ""]);

/**
 * Resolves a record's verified issuing-body headquarters or explicit jurisdiction capital.
 * - UNIV / UNIVERSAL records strictly return null (placeless axioms, never ground-pinned).
 * - Acronym rules are case-sensitive with hyphen-letter guards so ordinary English words ("who")
 *   and chemistry prefixes ("iso-octane", "ISO-thermal") never falsely match.
 * - Domestic regulator acronyms (e.g. ASIC) require domestic jurisdiction or explicit authorityHint.
 */
export function resolveAuthorityHeadquarters(
  title: string,
  jurisdiction: string,
  authorityHint?: string,
): AuthorityHeadquarters | null {
  const normalizedJur = jurisdiction.trim().toUpperCase();
  if (STRICTLY_UNIVERSAL_JURISDICTIONS.has(normalizedJur)) {
    return null;
  }

  const searchSpace = authorityHint ? `${authorityHint} ${title}` : title;
  for (const rule of ISSUING_BODY_RULES) {
    if (rule.fullNamePattern?.test(searchSpace)) {
      return { ...rule.hq };
    }
    if (rule.acronymPattern) {
      if (rule.domesticJurisdictionPrefix) {
        const jurMatches =
          normalizedJur === "" ||
          normalizedJur === rule.domesticJurisdictionPrefix ||
          normalizedJur.startsWith(`${rule.domesticJurisdictionPrefix}-`);
        const hintMatches = Boolean(authorityHint && rule.acronymPattern.test(authorityHint));
        if ((jurMatches || hintMatches) && rule.acronymPattern.test(searchSpace)) {
          return { ...rule.hq };
        }
      } else if (rule.acronymPattern.test(searchSpace)) {
        return { ...rule.hq };
      }
    }
  }

  if (NON_GEO_INTERNATIONAL_JURISDICTIONS.has(normalizedJur)) {
    return null;
  }

  const capital = JURISDICTION_CAPITALS[normalizedJur];
  return capital ? { ...capital } : null;
}
