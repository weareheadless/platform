/**
 * Operator only: run the staged-asset retention pass (docs/STAGED-ASSETS.md).
 *
 *   POST /api/ops/site-assets-gc   Authorization: Bearer <OPS_TOKEN>
 *   { "siteId": "…" }   one site; omit to sweep every platform site
 *
 * Removes blobs neither the current release nor the last ten reference once they are older than
 * 14 days, and aborts multipart uploads idle for 24 hours. The same pass runs on the dashboard
 * Worker's hourly schedule.
 */
import { db } from "@/lib/db";
import { same } from "@/lib/autopilot-lane";
import { requireSetting } from "@/lib/env";
import { gcSiteStagedAssets, sweepSiteStagedAssets } from "@/lib/site-assets-ops";
import type { SigningJwk } from "@platform/sites";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  const nowMs = Date.now();
  try {
    const database = await db();
    const account = {
      accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"),
      apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN"),
    };
    const signingJwk = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    if (siteId) {
      if (!/^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/.test(siteId)) {
        return Response.json({ error: "invalid_site_id" }, { status: 400 });
      }
      const result = await gcSiteStagedAssets({ account, signingJwk, siteId, nowMs });
      return Response.json({ ok: true, ...result });
    }
    const result = await sweepSiteStagedAssets({ database, account, signingJwk, nowMs });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    console.error("[site-assets-gc]", error instanceof Error ? error.message : "failed");
    return Response.json({ error: "gc_failed" }, { status: 500 });
  }
}
