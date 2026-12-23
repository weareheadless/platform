/**
 * Operator only: start a new platform site for an existing customer, without the dashboard.
 *
 *   POST /api/ops/site-create   { "customerId": "…" | "newCustomer": { "name": "…" }, "name": "…", "brief"?: "…", "design"?: "…" }
 *     `newCustomer` first creates the customer through the sign-up path's own `createCustomer`
 *     (id from the name, Editorial tenant, CrawlSEO project step), without a Clerk organisation:
 *     it has no owner login until one is invited through the normal Clerk flow.
 *     Queues the site exactly as the owner's "make the site" action does (`startSiteCreation`
 *     plus the `site-create` job): its D1, R2 bucket, dispatch Worker, then the repository
 *     `<owner>/<siteId>-site` from the front template, its workspace and its CrawlSEO mapping.
 *     Without a brief there is no first build to claim, so the site stays the noindex starter.
 *     Answers 202 `{ customerId, siteId, repository, url, status }`; 409 when the new customer's id exists; creation continues asynchronously.
 *
 * Authorization: Bearer <OPS_TOKEN>.
 */
import { siteNames } from "@platform/sites";
import { createCustomer } from "@/lib/accounts";
import { same } from "@/lib/autopilot-lane";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { siteRepository } from "@/lib/site-repo";
import { newSiteId, readDesigns, readSiteById, startSiteCreation } from "@/lib/sites";

export const dynamic = "force-dynamic";

function forbidden(token: string, expected: string): boolean {
  return !token || !same(token, expected);
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => null)) as
    | { customerId?: unknown; newCustomer?: { name?: unknown } | null; name?: unknown; brief?: unknown; design?: unknown }
    | null;
  const existingId = typeof body?.customerId === "string" ? body.customerId.trim() : "";
  const newName = typeof body?.newCustomer?.name === "string" ? body.newCustomer.name.trim() : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const brief = typeof body?.brief === "string" && body.brief.trim() ? body.brief.trim() : null;
  const design = body?.design === undefined ? "auto" : body.design;
  const designs = await readDesigns();
  if (typeof design !== "string" || (design !== "auto" && !Object.hasOwn(designs, design))) {
    return Response.json({ error: "unknown_design" }, { status: 400 });
  }
  if (!existingId === !newName || !name || name.length > 120 || newName.length > 120) {
    return Response.json({ error: "name and exactly one of customerId or newCustomer.name are required" }, { status: 400 });
  }

  const database = await db();
  let customerId = existingId;
  if (newName) {
    const created = await createCustomer(database, newName, null);
    if (!created) return Response.json({ error: "customer_exists" }, { status: 409 });
    customerId = created;
  } else {
    const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
    if (!customer) return Response.json({ error: "not_found" }, { status: 404 });
  }

  // The same two calls as the owner's action (site/new/actions.ts): queue the row, then the job.
  const siteId = await newSiteId(database, name);
  await startSiteCreation(customerId, siteId, name, brief, design);
  await enqueueSiteJob({ kind: "site-create", siteId });

  const site = await readSiteById(database, siteId);
  return Response.json(
    { customerId, siteId, repository: await siteRepository(siteId), url: siteNames(siteId).url, status: site?.status ?? "creating" },
    { status: 202 },
  );
}
