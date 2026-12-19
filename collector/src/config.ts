/**
 * Configuration for the collector, read from the environment file the systemd unit loads.
 *
 * Nothing here names a customer. A source that cannot derive the customer from the record
 * itself uses a key the config declares (`ARTICLE_REPORT_CUSTOMER_KEY`), so the mapping stays
 * in configuration, not code.
 */

export type Config = {
  ingestUrl: string;
  ingestToken: string;
  crawlseoUrl: string;
  /** Collector's own CrawlSEO token; falls back to PLATFORM_INTERNAL_TOKEN only while unset. */
  crawlseoToken: string;
  newsletterHubspotPortal: string;
  articleReportCustomerKey: string;
  lookbackDays: number;
  liveCheckDays: number;
  backfillDays: number | null;
  editorialDbs: { source: string; path: string }[];
  ciceroBrandsDir: string;
  articleReportPath: string;
  newsletterDbPath: string;
  socialUnit: string;
  /** How far back content items are re-read; longer than runs so the published history is useful. */
  contentDays: number;
  ciceroMediaBase: string;
  /** The newsletter composer's env file, read for its HubSpot token to GET a draft's subject. */
  newsletterHubspotEnv: string;
};

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function optionalNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function csv(name: string, fallback: string[]): string[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const backfillFlag = argv.indexOf("--backfill-days");
  const backfillDays = backfillFlag >= 0 ? Number(argv[backfillFlag + 1]) : null;

  const editorialPairs = csv("EDITORIAL_DBS", [
    "editorial:social=/SOCIAL/editorial/var/editorial.db",
    "editorial:home=/home/admin/editorial/var/editorial.db",
  ]).map((pair) => {
    const [source, path] = pair.split("=");
    if (!source || !path) throw new Error(`EDITORIAL_DBS entry "${pair}" must be source=path`);
    return { source, path };
  });

  return {
    ingestUrl: required("INGEST_URL"),
    ingestToken: required("INGEST_TOKEN"),
    crawlseoUrl: (process.env.CRAWLSEO_URL ?? "").replace(/\/$/, ""),
    crawlseoToken:
      process.env.COLLECTOR_CRAWLSEO_TOKEN || process.env.PLATFORM_INTERNAL_TOKEN || "",
    newsletterHubspotPortal: process.env.NEWSLETTER_HUBSPOT_PORTAL ?? "",
    articleReportCustomerKey: process.env.ARTICLE_REPORT_CUSTOMER_KEY ?? "",
    lookbackDays: optionalNumber("LOOKBACK_DAYS", 14),
    liveCheckDays: optionalNumber("LIVE_CHECK_DAYS", 60),
    backfillDays: backfillDays && Number.isFinite(backfillDays) ? backfillDays : null,
    editorialDbs: editorialPairs,
    ciceroBrandsDir: process.env.CICERO_BRANDS_DIR ?? "/CICERO/brands",
    articleReportPath: process.env.ARTICLE_REPORT_PATH ?? "/REAIupdate/data/weekly_market_article_report.json",
    newsletterDbPath: process.env.NEWSLETTER_DB_PATH ?? "/MCP/data/mcp_catalog.db",
    socialUnit: process.env.SOCIAL_UNIT ?? "social-cycle.service",
    contentDays: optionalNumber("CONTENT_DAYS", 90),
    ciceroMediaBase: process.env.CICERO_MEDIA_BASE ?? "https://preview-origin.helloada.app/cicero-media",
    newsletterHubspotEnv: process.env.NEWSLETTER_HUBSPOT_ENV ?? "",
  };
}

export function sinceDate(config: Config): Date {
  const days = config.backfillDays ?? config.lookbackDays;
  return new Date(Date.now() - days * 86_400_000);
}
