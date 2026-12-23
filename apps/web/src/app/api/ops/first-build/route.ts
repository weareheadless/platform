/**
 * Operator only: start the site's first build, exactly as the owner's workspace trigger does.
 *
 *   POST /api/ops/first-build   { "customerId": "…", "siteId": "…" }
 *     The same checks as `startFirstBuildAction`: the site is ready, has an unused brief and still
 *     holds the untouched template (`firstBuildEligible`), then the `first-build` job is queued
 *     with author `weareheadless`. The design is already recorded on the site row.
 *     Answers 202 `{ queued: true }`; 409 `{ error }` when a check fails ("not ready", "no brief",
 *     "first build already ran", "not an untouched template site").
 *
 * Authorization: Bearer <OPS_TOKEN>.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { firstBuildEligible, readSiteForCustomer } from "@/lib/sites";

export const dynamic = "force-dynamic";

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => null)) as { customerId?: unknown; siteId?: unknown } | null;
  const customerId = typeof body?.customerId === "string" ? body.customerId.trim() : "";
  const siteId = typeof body?.siteId === "string" ? body.siteId.trim() : "";
  if (!customerId || !siteId) return Response.json({ error: "customerId and siteId are required" }, { status: 400 });

  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return Response.json({ error: "not_found" }, { status: 404 });
  if (site.status !== "ready") return Response.json({ error: "not ready" }, { status: 409 });
  if (!site.brief) return Response.json({ error: "no brief" }, { status: 409 });
  if (site.brief_used_at) return Response.json({ error: "first build already ran" }, { status: 409 });
  if (!(await firstBuildEligible(site))) return Response.json({ error: "not an untouched template site" }, { status: 409 });

  await enqueueSiteJob({ kind: "first-build", siteId: site.id, author: "weareheadless" });
  return Response.json({ queued: true }, { status: 202 });
}
