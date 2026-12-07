/**
 * The two rules that decide whether an account may make another site: how a site id is formed,
 * and how many free sites an account may hold. Both are pure so they can be tested without a
 * database, a Cloudflare account or a Worker.
 */

/** A new site id is a slug of the business name, cut to this many characters, plus four hex. */
export const SITE_ID_SLUG_MAX = 24;

/** Sites without a plan: an account may hold this many before a new one needs a plan. */
export const FREE_SITES_PER_ACCOUNT = 3;

/**
 * The slug part of a site id: the business name, lowercased, accents folded, everything that is
 * not a-z0-9 turned into a single dash, dashes trimmed from the ends and cut to `max`. Returns ""
 * when the name holds no usable character (the caller then uses "site").
 */
export function slugForSiteId(name: string, max: number = SITE_ID_SLUG_MAX): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

/** Four random lowercase hex characters. */
export function randomHex4(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A site id: the business name's slug plus four random hex characters, so two sites with the same
 * name never collide and the id is valid for `SITE_ID` in packages/sites (a-z0-9 and dashes,
 * starting and ending alphanumeric). `hex` is injectable so a test can pin the id.
 */
export function siteIdFromName(name: string, hex: string = randomHex4()): string {
  const slug = slugForSiteId(name);
  const suffix = hex.toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 4).padEnd(4, "0");
  return `${slug || "site"}-${suffix}`;
}

/**
 * Whether making another (free) site must be refused. Sites with an active plan do not count, so
 * `freeSites` is the account's sites that carry no active plan. The operator is never refused.
 */
export function freeSitesReached(freeSites: number, operator: boolean): boolean {
  return !operator && freeSites >= FREE_SITES_PER_ACCOUNT;
}
