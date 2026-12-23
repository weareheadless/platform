/**
 * Operator only: delete one site through the owner's own deletion path, without the dashboard.
 *
 *   POST /api/ops/site-delete   { "customerId": "…", "siteId": "…" }
 *     Runs `deleteSiteForCustomer`, exactly what the owner's delete action runs: its Worker, D1
 *     and media bucket, snapshots, hosts, its rows, then `onSiteDeleted` (CrawlSEO site, its
 *     crawlseo_site binding, provisioning rows). The customer stays. A paid site is refused.
 *     Answers 200 `{ deleted, nextSiteId }`; 404 when the site is not that customer's.
 *
 * Authorization: Bearer <OPS_TOKEN>.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { deleteSiteForCustomer } from "@/lib/site-deletion";
import { readSiteById } from "@/lib/sites";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => null)) as { customerId?: unknown; siteId?: unknown } | null;
  const customerId = typeof body?.customerId === "string" ? body.customerId.trim() : "";
  const siteId = typeof body?.siteId === "string" ? body.siteId.trim() : "";
  if (!customerId || !siteId) return Response.json({ error: "customerId and siteId are required" }, { status: 400 });

  const database = await db();
  const site = await readSiteById(database, siteId);
  if (!site || site.customer_id !== customerId) return Response.json({ error: "not_found" }, { status: 404 });
  try {
    const { nextSiteId } = await deleteSiteForCustomer(database, customerId, siteId);
    return Response.json({ deleted: siteId, nextSiteId });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "delete failed" }, { status: 409 });
  }
}
