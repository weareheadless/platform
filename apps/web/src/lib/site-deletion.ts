/**
 * Deleting a site: its Worker, database and media bucket (deleteSite), and its rows here. The
 * subscription row is kept as history, and a site with an active plan is refused, so a plan is
 * cancelled before the site can go. Returns the account's next site, or null when none is left.
 */
import { deleteSite } from "@platform/sites";

import { isPaying, readSiteSubscription } from "./billing";
import type { D1Database } from "./d1";
import { first } from "./db";
import { readSiteById, sitesCloudflare } from "./sites";
import { deleteSnapshotObjects } from "./snapshots";

export type DeletedSite = { nextSiteId: string | null };

export async function deleteSiteForCustomer(database: D1Database, customerId: string, siteId: string): Promise<DeletedSite> {
  const site = await readSiteById(database, siteId);
  if (!site || site.customer_id !== customerId) throw new Error("that site was not found");
  if (isPaying(await readSiteSubscription(database, siteId))) throw new Error("cancel its plan first");

  await deleteSite(await sitesCloudflare(), siteId);
  // The snapshot files, read while the rows are still there (the rows go next).
  await deleteSnapshotObjects(database, siteId);
  await database.batch([
    database.prepare("DELETE FROM chat_messages WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_publishes WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_snapshots WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_domains_bought WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM sites WHERE id = ?1").bind(siteId),
  ]);

  const next = await first<{ id: string }>(database.prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(customerId));
  return { nextSiteId: next?.id ?? null };
}
