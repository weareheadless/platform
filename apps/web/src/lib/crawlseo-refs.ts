/**
 * How the platform names its tenants to CrawlSEO: by its own ids, never by CrawlSEO's.
 *
 * A customer's project is `platform:<customerId>`, the external id CrawlSEO stores on the project
 * the platform registered. One of its sites is `platform:<customerId>:<siteId>`, where the siteId
 * is CrawlSEO's `siteRef`. `platform:<customerId>` where a site is expected means the project's
 * oldest live site: a customer with no site row of its own (its site lives elsewhere and is not
 * registered yet) still has SEO and opportunities at project level.
 *
 * Whether CrawlSEO holds the tenant is the provisioning record, not a copied id: the
 * `crawlseo_project` step is done once the project exists, and `crawlseo_site:<siteId>` once the
 * site carries its siteRef.
 */

import type { D1Database } from "./d1";

export const PLATFORM_REF_PREFIX = "platform:";

export function crawlseoProjectRef(customerId: string): string {
  return `${PLATFORM_REF_PREFIX}${customerId}`;
}

export function crawlseoSiteRef(customerId: string, siteId: string | null): string {
  return siteId ? `${PLATFORM_REF_PREFIX}${customerId}:${siteId}` : `${PLATFORM_REF_PREFIX}${customerId}`;
}

/** The platform ids in a ref, or null when the value is not one (for example a CrawlSEO id). */
export function parseCrawlseoRef(raw: string | null | undefined): { customerId: string; siteId: string | null } | null {
  const value = (raw ?? "").trim();
  if (!value.startsWith(PLATFORM_REF_PREFIX)) return null;
  const rest = value.slice(PLATFORM_REF_PREFIX.length);
  const colon = rest.indexOf(":");
  const customerId = colon === -1 ? rest : rest.slice(0, colon);
  const siteId = colon === -1 ? null : rest.slice(colon + 1);
  if (!customerId || siteId === "") return null;
  return { customerId, siteId };
}

export type CrawlseoRefs = {
  /** `platform:<customerId>` once CrawlSEO holds the project, else null. */
  project: string | null;
  /**
   * The ref for one dashboard site, or for the account when no site is named. A registered site
   * is its own ref. An account with no registered site is reached at project level. Several
   * registered sites and no (or an unregistered) site named is no mapping, never a first pick.
   */
  site(siteId?: string | null): string | null;
};

type StepRow = { step: string; state: string };

export function crawlseoRefsFrom(customerId: string, steps: StepRow[]): CrawlseoRefs {
  const done = steps.filter((row) => row.state === "done").map((row) => row.step);
  const project = done.includes("crawlseo_project") ? crawlseoProjectRef(customerId) : null;
  const registered = done.filter((step) => step.startsWith("crawlseo_site:")).map((step) => step.slice("crawlseo_site:".length));
  return {
    project,
    site(siteId) {
      if (!project) return null;
      const named = siteId?.trim() || null;
      if (named && registered.includes(named)) return crawlseoSiteRef(customerId, named);
      if (registered.length === 0) return crawlseoSiteRef(customerId, null);
      if (!named && registered.length === 1) return crawlseoSiteRef(customerId, registered[0]!);
      return null;
    },
  };
}

/** Read the account's CrawlSEO refs from its provisioning record. */
export async function readCrawlseoRefs(database: D1Database, customerId: string): Promise<CrawlseoRefs> {
  const rows = await database
    .prepare(
      `SELECT step, state FROM tenant_provisioning
        WHERE customer_id = ?1 AND (step = 'crawlseo_project' OR substr(step, 1, 14) = 'crawlseo_site:')`,
    )
    .bind(customerId)
    .all<StepRow>();
  return crawlseoRefsFrom(customerId, rows.results ?? []);
}

/** SQL fragment: the customer row `alias` has a CrawlSEO project. */
export function hasCrawlseoProjectSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM tenant_provisioning tp WHERE tp.customer_id = ${alias}.id AND tp.step = 'crawlseo_project' AND tp.state = 'done')`;
}
