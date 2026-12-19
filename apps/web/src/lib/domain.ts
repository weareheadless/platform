/**
 * The owner's own domain, from the app: connect, follow, disconnect. The plan pays for it.
 * The Cloudflare side (custom hostname, the dispatcher's hostname map) is packages/sites
 * domains.ts; this file keeps the site row in step with it.
 */
import { connectDomain, disconnectDomain, domainState, normalizeHostname, type DomainState } from "@platform/sites";

import type { D1Database } from "./d1";
import { nowIso } from "./db";
import { type SiteRow, sitesCloudflare } from "./sites";
import { requestSiteProvisioning } from "./tenant-provisioning";

async function save(database: D1Database, siteId: string, state: DomainState | null) {
  await database
    .prepare("UPDATE sites SET domain = ?2, domain_id = ?3, domain_status = ?4, updated_at = ?5 WHERE id = ?1")
    .bind(siteId, state?.hostname ?? null, state?.id ?? null, state?.status ?? null, nowIso())
    .run();
}

/** Start connecting the domain the owner typed; returns the records to add, or a plain error. */
export async function connectSiteDomain(database: D1Database, site: SiteRow, input: string): Promise<{ state?: DomainState; error?: string }> {
  const parsed = normalizeHostname(input);
  if ("error" in parsed) return { error: parsed.error };
  const cf = await sitesCloudflare();
  if (site.domain_id && site.domain && site.domain !== parsed.hostname) await disconnectDomain(cf, site.id, site.domain_id, site.domain);
  try {
    const state = await connectDomain(cf, site.id, parsed.hostname);
    await save(database, site.id, state);
    // The site's public URL changed (a verified custom domain replaces the platform address):
    // queue the CrawlSEO site step to update it.
    await requestSiteProvisioning(database, site.customer_id, site.id).catch((error) => {
      console.error("[domain] tenant provisioning hook", error instanceof Error ? error.message : error);
    });
    return { state };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Where the connection stands now (Cloudflare is asked each time; it is one cheap call). */
export async function refreshSiteDomain(database: D1Database, site: SiteRow): Promise<DomainState | null> {
  if (!site.domain_id) return null;
  const state = await domainState(await sitesCloudflare(), site.id, site.domain_id);
  if (state.status !== site.domain_status) {
    await save(database, site.id, state);
    await requestSiteProvisioning(database, site.customer_id, site.id).catch((error) => {
      console.error("[domain] tenant provisioning hook", error instanceof Error ? error.message : error);
    });
  }
  return state;
}

export async function disconnectSiteDomain(database: D1Database, site: SiteRow): Promise<void> {
  if (site.domain_id && site.domain) await disconnectDomain(await sitesCloudflare(), site.id, site.domain_id, site.domain);
  await save(database, site.id, null);
  await requestSiteProvisioning(database, site.customer_id, site.id).catch((error) => {
    console.error("[domain] tenant provisioning hook", error instanceof Error ? error.message : error);
  });
}
