/**
 * Operator only: close a site's first build before something else writes its content (the
 * legacy importer). Sets the existing `brief_used_at` column so neither the workspace trigger
 * nor a queued first-build job can rewrite imported content as an untouched template.
 *
 *   POST /api/ops/close-first-build   Authorization: Bearer <OPS_TOKEN>
 *   { "siteId": "astrid-rincon-6b89" }
 *
 * Idempotent: an already closed site answers 200 with `closed: false`.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { closeFirstBuild, readSiteById } from "@/lib/sites";

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const { siteId } = (await request.json().catch(() => ({}))) as { siteId?: unknown };
  if (typeof siteId !== "string" || !siteId.trim()) return Response.json({ error: "siteId is required" }, { status: 400 });

  const database = await db();
  const site = await readSiteById(database, siteId);
  if (!site) return Response.json({ error: "no site with that id" }, { status: 404 });
  const closed = await closeFirstBuild(database, siteId);
  return Response.json({ siteId, closed });
}
