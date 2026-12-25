/**
 * Operator-only endpoint to set a site's own `staging` setting (noindex) through the site's
 * settings API. It uses the same call the first build makes, identically for every site.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { same } from "@/lib/autopilot-lane";
import { readSiteById, setIndexable } from "@/lib/sites";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
    typeof body.customerId !== "string" || !body.customerId.trim() ||
    typeof body.siteId !== "string" || !body.siteId.trim() ||
    typeof body.indexable !== "boolean") {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }
  const customerId = body.customerId.trim();
  const siteId = body.siteId.trim();
  const site = await readSiteById(await db(), siteId);
  if (!site || site.customer_id !== customerId) return Response.json({ error: "site_not_found" }, { status: 404 });
  try {
    await setIndexable(siteId, body.indexable);
    return Response.json({ ok: true, siteId, indexable: body.indexable });
  } catch (error) {
    return Response.json({ error: "set_indexable_failed", detail: (error instanceof Error ? error.message : String(error)).slice(0, 300) }, { status: 502 });
  }
}
