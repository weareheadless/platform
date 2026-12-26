/**
 * Deleting a site: its Worker, database and media bucket (deleteSite), and its rows here. The
 * subscription row is kept as history, and a site with an active plan is refused, so a plan is
 * cancelled before the site can go. Returns the account's next site, or null when none is left.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { deleteSite } from "@platform/sites";

import { isPaying, readSiteSubscription } from "./billing";
import type { D1Database } from "./d1";
import { all, first } from "./db";
import { siteHosting } from "./publish-grants";
import { readSiteById, sitesCloudflare } from "./sites";
import { onSiteDeleted } from "./tenant-provisioning";

export type DeletedSite = { nextSiteId: string | null };

/**
 * Delete a site's snapshot files from the bucket, before its rows go. Whole-site snapshots are
 * retired and none are taken any more; this removes the files older sites still have. Best
 * effort: a bucket that cannot be reached or an object that will not delete is logged and left.
 */
async function deleteSnapshotObjects(database: D1Database, siteId: string): Promise<void> {
  const rows = await all<{ object_key: string }>(database.prepare("SELECT object_key FROM site_snapshots WHERE site_id = ?1").bind(siteId));
  if (!rows.length) return;
  try {
    const { env } = await getCloudflareContext({ async: true });
    const store = (env as unknown as { SITE_SNAPSHOTS?: { delete(key: string): Promise<unknown> } }).SITE_SNAPSHOTS;
    if (!store) throw new Error("The SITE_SNAPSHOTS binding is missing");
    await Promise.all(rows.map((row) => store.delete(row.object_key).catch((error) => console.error("[site-deletion] delete snapshot", row.object_key, error))));
  } catch (error) {
    console.error("[site-deletion] could not reach the snapshots bucket to delete a site's files", siteId, error);
  }
}

export async function deleteSiteForCustomer(database: D1Database, customerId: string, siteId: string): Promise<DeletedSite> {
  const site = await readSiteById(database, siteId);
  if (!site || site.customer_id !== customerId) throw new Error("that site was not found");
  if (isPaying(await readSiteSubscription(database, siteId))) throw new Error("cancel its plan first");
  const before = await first<{ n: number }>(database.prepare("SELECT COUNT(*) AS n FROM sites WHERE customer_id = ?1").bind(customerId));

  // Only a platform-hosted site has a Worker, database and bucket here; a Wix site lives in
  // Wix and a worker-hosted site lives in its own Worker (registered, not provisioned), so only
  // platform hosting is deleted through the platform's Cloudflare client.
  if (siteHosting(site) === "platform") await deleteSite(await sitesCloudflare(), siteId);
  // The snapshot files, read while the rows are still there (the rows go next).
  await deleteSnapshotObjects(database, siteId);
  // A deleted site's review and working hosts stop answering immediately, not after their 30-minute expiry.
  const reviews = await database
    .prepare("SELECT id FROM site_reviews WHERE site_id = ?1")
    .bind(siteId)
    .all<{ id: string }>()
    .then((answer) => answer.results ?? [])
    .catch(() => []);
  if (reviews.length || site.code_repo) {
    await import("./review-host")
      .then(async ({ forgetReviewHosts, forgetWorkingHost }) => {
        if (reviews.length) await forgetReviewHosts(reviews.map((row) => row.id));
        if (site.code_repo) await forgetWorkingHost(siteId);
      })
      .catch((error) => console.warn("[review-host] could not delete a deleted site's hosts", error));
  }
  await database.batch([
    database.prepare("DELETE FROM chat_messages WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_publishes WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_snapshots WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_connections WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_writes WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_agents WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_releases WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_reviews WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM publish_operations WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM code_proposals WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM pending_changes WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM photo_downloads WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM feed_stories WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM hub_runs WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_uptime WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM hub_sweep WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM research_ratings WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_domains_bought WHERE site_id = ?1").bind(siteId),
    database.prepare("DELETE FROM site_staged_bytes WHERE site_id = ?1").bind(siteId),
    // The site's own business profile; an account-level profile (site_id NULL) stays with the customer.
    database
      .prepare("DELETE FROM intake_messages WHERE profile_id IN (SELECT id FROM business_profiles WHERE site_id = ?1)")
      .bind(siteId),
    database.prepare("DELETE FROM business_profiles WHERE site_id = ?1").bind(siteId),
    // The site's ingest_* rows are not deleted here: its evidence and media provenance remain
    // readable/citable for 90 days and are then purged with their R2 payloads by the retention
    // sweep, keyed by this tombstone (docs/INGESTION-API.md §9). Deleting the rows now would
    // leave those R2 objects behind.
    database
      .prepare(
        "INSERT INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES (?1, ?2, ?3) " +
          "ON CONFLICT(site_id) DO UPDATE SET customer_id = excluded.customer_id, deleted_at = excluded.deleted_at",
      )
      .bind(siteId, customerId, new Date().toISOString()),
    database.prepare("DELETE FROM sites WHERE id = ?1").bind(siteId),
  ]);
  // Remove its CrawlSEO site, binding and provisioning rows (best effort on the external call).
  await onSiteDeleted(database, customerId, siteId, before?.n ?? 1).catch((error) => {
    console.error("[site-deletion] tenant provisioning cleanup", error instanceof Error ? error.message : error);
  });

  const next = await first<{ id: string }>(database.prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(customerId));
  return { nextSiteId: next?.id ?? null };
}
