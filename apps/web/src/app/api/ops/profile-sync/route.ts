/**
 * Push an account's business record to the other tools again.
 *
 *   POST /api/ops/profile-sync   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId": "…", "dryRun"?: true }
 *
 * The owner's own save already does this (Settings → About your business, and the site being
 * made). This hook exists for the two cases a save cannot cover: a push that failed while
 * CrawlSEO was unreachable, which should not wait for the owner to notice and re-save, and an
 * operator checking that a projection really lands before telling anyone it does.
 */
import { syncProfile } from "@/lib/context-sync";
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { crawlseoProjection, readProfile } from "@/lib/profile";
import { same } from "@/lib/autopilot-lane";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => ({}))) as { customerId?: string; dryRun?: boolean };
  if (!body.customerId) return Response.json({ error: "customerId is required" }, { status: 400 });

  const database = await db();
  const profile = await readProfile(database, body.customerId);
  if (!profile) return Response.json({ error: "this account has no business record" }, { status: 404 });

  const projection = crawlseoProjection(profile);
  if (body.dryRun === true) {
    return Response.json({
      dryRun: true,
      customerId: body.customerId,
      profileId: profile.id,
      fields: Object.keys(projection),
      syncState: profile.sync_state,
      syncDetail: profile.sync_detail,
    });
  }

  const result = await syncProfile(database, body.customerId, profile);
  return Response.json({ customerId: body.customerId, profileId: profile.id, ...result });
}
