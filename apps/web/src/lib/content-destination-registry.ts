/**
 * The one destination registry for content jobs: the site's hosting chooses the adapter.
 *
 * A destination reference is the site row (or the binding that names it). Its hosting is the
 * only thing that decides where a job delivers:
 *
 * - `platform` → EmDash (a draft post on that site; publishing is the owner's press);
 * - `wix` → Wix Headless CMS (the existing adapter);
 * - `worker` → no content destination (a data app with no CMS).
 *
 * There is no tenant flag and no per-tenant adapter choice. The reference must still be one the
 * customer owns (`destinationAuthorised`); anything else is null, never another tenant's site.
 */
import { destinationAuthorised, type DestinationAdapter, type DestinationTarget } from "./content-destinations";
import { first } from "./db";
import type { D1Database } from "./d1";
import { emdashDestinationFor } from "./emdash-content-destination";
import { siteHosting } from "./publish-grants";
import { wixDestinationFor } from "./wix-content-destination";

type SiteRow = { id: string; provider: string; hosting: string | null };

async function siteFor(database: D1Database, customerId: string, reference: string): Promise<SiteRow | null> {
  const byId = await first<SiteRow>(
    database
      .prepare("SELECT id, provider, hosting FROM sites WHERE customer_id = ?1 AND id = ?2 LIMIT 1")
      .bind(customerId, reference),
  );
  if (byId) return byId;
  // A Wix site binding issued by the other app carries the site row id as its value.
  return first<SiteRow>(
    database
      .prepare(
        `SELECT s.id, s.provider, s.hosting
           FROM sites s JOIN bindings b ON b.customer_id = s.customer_id AND b.value = s.id
          WHERE b.customer_id = ?1 AND b.system = 'wix_site' AND b.value = ?2 LIMIT 1`,
      )
      .bind(customerId, reference),
  );
}

export async function contentDestinationFor(
  database: D1Database,
  customerId: string,
  target: DestinationTarget,
): Promise<DestinationAdapter | null> {
  if (!customerId || !target.reference) return null;
  if (!(await destinationAuthorised(database, customerId, target.reference))) return null;
  const site = await siteFor(database, customerId, target.reference);
  if (!site) return null;
  const hosting = siteHosting({ provider: site.provider, hosting: site.hosting });
  if (hosting === "platform") return emdashDestinationFor(database, customerId, target);
  if (hosting === "wix") return wixDestinationFor(database, customerId, target);
  return null;
}
