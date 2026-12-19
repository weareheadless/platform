/**
 * The public portfolio projection, served to the marketing site at GET /api/public/portfolio.
 *
 * The declarations come from the platform's own `portfolio_sites` data (a platform-wide
 * catalogue, not per-tenant configuration); the measurements come from CrawlSEO's internal
 * portfolio endpoint through the dashboard's existing client and bearer token. The payload is
 * percentage-only by construction: every field is projected explicitly from the source, so
 * traffic counts, sessions, clicks, impressions and page URLs never leave this module.
 */
import { cached } from "./cache";
import { crawlseoGet } from "./crawlseo";
import { db } from "./db";
import type { D1Database } from "./d1";

export const PACKAGE_FEATURES: Record<string, readonly string[]> = {
  website: ["health", "speed"],
  upgrade: ["health", "speed"],
  new_site: ["health", "speed"],
  quarter: ["health", "speed", "growth", "fixes"],
  growth: ["health", "speed", "growth", "fixes"],
  growth_content: ["health", "speed", "growth", "fixes"],
  automation: ["health", "speed", "growth", "fixes"],
};

export class PublicPortfolioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicPortfolioError";
  }
}

export type PortfolioPoint = { date: string; value: number };

export type PortfolioDeclaration = {
  key: string;
  name: string;
  domain: string;
  url: string;
  package: string;
  launched_at: string | null;
};

export type PublicPortfolioSite = {
  key: string;
  name: string;
  domain: string;
  url: string;
  package: string;
  features: string[];
  state: "live" | "new";
  launchedAt: string | null;
  health: { score: number | null; previous: number | null; series: PortfolioPoint[]; measuredAt: string | null } | null;
  speed: { score: number | null; series: PortfolioPoint[]; measuredAt: string | null } | null;
  growth: { changePct: number | null; index: PortfolioPoint[]; windowDays: number; measuredAt: string | null } | null;
  fixes: { deliveredPct: number | null } | null;
};

export type PublicPortfolio = {
  schemaVersion: "1.0";
  generatedAt: string;
  cadence: { health: "weekly"; speed: "daily"; growth: "daily" };
  totals: { sites: number; health: number | null; speed: number | null; fixes: number | null };
  sites: PublicPortfolioSite[];
};

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const nonEmptyRecord = (value: unknown): UnknownRecord | null => {
  if (!isRecord(value)) return null;
  return Object.keys(value).length ? value : null;
};

/** Domain identity for matching a declaration to a measured row: lower-case host, no www/path. */
export function domainKey(value: unknown): string {
  let text = String(value ?? "").trim().toLowerCase();
  for (const prefix of ["https://", "http://"]) {
    if (text.startsWith(prefix)) text = text.slice(prefix.length);
  }
  if (text.startsWith("www.")) text = text.slice(4);
  return text.split("/", 1)[0]!.replace(/\.+$/, "");
}

/** Python's round() semantics (ties to even), so the projection matches the legacy payload. */
function pythonRound(value: number, digits = 0): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const remainder = scaled - floor;
  const rounded =
    Math.abs(remainder - 0.5) < 1e-9 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled);
  const result = rounded / factor;
  return result === 0 ? 0 : result;
}

function round1(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return pythonRound(value, 1);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function publicSeries(value: unknown): PortfolioPoint[] {
  if (!Array.isArray(value)) return [];
  const points: PortfolioPoint[] = [];
  for (const point of value) {
    if (!isRecord(point) || typeof point.date !== "string" || typeof point.value !== "number") continue;
    points.push({ date: point.date, value: point.value });
  }
  return points;
}

/** Normalize raw declaration entries the same way the legacy config did. */
export function declarationsFromEntries(entries: unknown): PortfolioDeclaration[] {
  if (!Array.isArray(entries)) return [];
  const sites: PortfolioDeclaration[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const domain = domainKey(entry.domain);
    const packageName = String(entry.package ?? "").trim().toLowerCase();
    if (!domain || !Object.prototype.hasOwnProperty.call(PACKAGE_FEATURES, packageName)) continue;
    if (entry.visible !== true) continue;
    const key = entry.key ? String(entry.key).trim() : domain;
    const name = entry.name ? String(entry.name).trim() : domain;
    const url = entry.url ? String(entry.url).trim() : `https://${domain}`;
    const launched = entry.launched_at ? String(entry.launched_at).trim() : "";
    sites.push({ key, name, domain, url, package: packageName, launched_at: launched || null });
  }
  return sites;
}

type DeclarationRow = {
  key: string;
  name: string;
  domain: string;
  url: string;
  package: string;
  launched_at: string | null;
};

/** The platform's declared public sites, read from D1. */
export async function readPortfolioDeclarations(database: D1Database): Promise<PortfolioDeclaration[]> {
  try {
    const result = await database
      .prepare(
        "SELECT key, name, domain, url, package, launched_at FROM portfolio_sites " +
          "WHERE visible = 1 ORDER BY sort_order, key",
      )
      .all<DeclarationRow>();
    return declarationsFromEntries(result.results.map((row) => ({ ...row, visible: true })));
  } catch {
    throw new PublicPortfolioError("the public portfolio is unavailable");
  }
}

function publicSite(declared: PortfolioDeclaration, measured: UnknownRecord): PublicPortfolioSite {
  const features = PACKAGE_FEATURES[declared.package];
  if (!features) throw new PublicPortfolioError("a declared site has an unknown package");
  const health = nonEmptyRecord(measured.health);
  const speed = nonEmptyRecord(measured.speed);
  const growth = nonEmptyRecord(measured.growth);
  const opportunities = nonEmptyRecord(measured.opportunities);
  const site: PublicPortfolioSite = {
    key: declared.key,
    name: declared.name,
    domain: declared.domain,
    url: declared.url,
    package: declared.package,
    features: [...features],
    state: measured.state === "live" || measured.state === "new" ? measured.state : "new",
    launchedAt: declared.launched_at || stringOrNull(measured.launchedAt),
    health: null,
    speed: null,
    growth: null,
    fixes: null,
  };
  if (health) {
    site.health = {
      score: numberOrNull(health.score),
      previous: numberOrNull(health.previous),
      series: publicSeries(health.series),
      measuredAt: stringOrNull(health.measuredAt),
    };
  }
  if (speed) {
    site.speed = {
      score: numberOrNull(speed.score),
      series: publicSeries(speed.series),
      measuredAt: stringOrNull(speed.measuredAt),
    };
  }
  if (growth) {
    site.growth = {
      changePct: round1(growth.changePct),
      index: publicSeries(growth.index),
      windowDays: typeof growth.windowDays === "number" && growth.windowDays ? growth.windowDays : 28,
      measuredAt: stringOrNull(growth.measuredAt),
    };
  }
  if (opportunities) {
    const accepted = Number(opportunities.accepted || 0);
    const delivered = Number(opportunities.delivered || 0);
    site.fixes = {
      deliveredPct: accepted
        ? pythonRound((delivered / accepted) * 100)
        : typeof opportunities.deliveredPct === "number"
          ? opportunities.deliveredPct
          : null,
    };
  }
  for (const feature of ["health", "speed", "growth", "fixes"] as const) {
    if (!features.includes(feature)) site[feature] = null;
  }
  return site;
}

function totals(sites: PublicPortfolioSite[], sourceSites: Map<string, UnknownRecord>): PublicPortfolio["totals"] {
  const health = sites
    .map((site) => site.health?.score)
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score));
  const speed = sites
    .map((site) => site.speed?.score)
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score));
  let accepted = 0;
  let delivered = 0;
  for (const site of sites) {
    if (!site.features.includes("fixes")) continue;
    const measured = sourceSites.get(site.domain);
    const opportunities = nonEmptyRecord(measured?.opportunities) ?? {};
    accepted += Number(opportunities.accepted || 0);
    delivered += Number(opportunities.delivered || 0);
  }
  return {
    sites: sites.length,
    health: health.length ? pythonRound(health.reduce((sum, value) => sum + value, 0) / health.length) : null,
    speed: speed.length ? pythonRound(speed.reduce((sum, value) => sum + value, 0) / speed.length) : null,
    fixes: accepted ? pythonRound((delivered / accepted) * 100) : null,
  };
}

function generatedAt(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

/** Build the public projection from declarations and one source read. */
export function buildPortfolio(declared: PortfolioDeclaration[], source: unknown): PublicPortfolio {
  if (!isRecord(source)) throw new PublicPortfolioError("the portfolio source returned an invalid payload");
  const measuredSites = Array.isArray(source.sites) ? source.sites.filter(isRecord) : [];
  const byDomain = new Map<string, UnknownRecord>();
  for (const row of measuredSites) {
    const domain = domainKey(row.domain);
    if (domain) byDomain.set(domain, row);
  }
  const sites = declared.map((site) => publicSite(site, byDomain.get(site.domain) ?? { state: "new" }));
  const sourceGeneratedAt = stringOrNull(source.generatedAt);
  return {
    schemaVersion: "1.0",
    generatedAt: sourceGeneratedAt ?? generatedAt(),
    cadence: { health: "weekly", speed: "daily", growth: "daily" },
    totals: totals(sites, byDomain),
    sites,
  };
}

/** The measured source, read through the dashboard's existing CrawlSEO client and bearer. */
export async function fetchPortfolioSource(domains: string[]): Promise<unknown> {
  const query = new URLSearchParams({ domains: domains.join(",") }).toString();
  try {
    return await crawlseoGet<unknown>(`/api/internal/portfolio?${query}`);
  } catch {
    throw new PublicPortfolioError("the portfolio source is unavailable");
  }
}

export type PublicPortfolioDeps = {
  readDeclarations?: () => Promise<PortfolioDeclaration[]>;
  fetchSource?: (domains: string[]) => Promise<unknown>;
};

async function buildPublicPortfolio(deps: PublicPortfolioDeps): Promise<PublicPortfolio> {
  const readDeclarations = deps.readDeclarations ?? (async () => readPortfolioDeclarations(await db()));
  const declared = await readDeclarations();
  if (!declared.length) throw new PublicPortfolioError("no site is declared visible");
  const fetchSource = deps.fetchSource ?? fetchPortfolioSource;
  let source: unknown;
  try {
    source = await fetchSource(declared.map((site) => site.domain));
  } catch (error) {
    if (error instanceof PublicPortfolioError) throw error;
    throw new PublicPortfolioError("the portfolio source is unavailable");
  }
  return buildPortfolio(declared, source);
}

/**
 * The cached public payload. Fresh for five minutes; past that an older copy is served while a
 * refresh runs behind the response, and a failing source leaves the last good copy in place.
 */
export async function publicPortfolio(deps: PublicPortfolioDeps = {}): Promise<PublicPortfolio> {
  try {
    return await cached("public-portfolio", 300, () => buildPublicPortfolio(deps), 7 * 24 * 60 * 60);
  } catch (error) {
    if (error instanceof PublicPortfolioError) throw error;
    throw new PublicPortfolioError("the public portfolio is unavailable");
  }
}
