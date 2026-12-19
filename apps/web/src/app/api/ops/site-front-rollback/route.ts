/**
 * Operator only: roll a platform site back to an earlier front release.
 *
 *   POST /api/ops/site-front-rollback   Authorization: Bearer <OPS_TOKEN>
 *   { "siteId": "…", "front": "<12-hex>" }   front optional: default is the previous release
 *
 * Reinstalls the earlier front on the site's existing engine. Its staged blobs are still in the
 * site's own R2 (GC keeps the current and last ten releases), so nothing is re-uploaded; a
 * missing or resized blob refuses the rollback before any Worker upload.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { cloudflare, type SigningJwk } from "@platform/sites";

import { db } from "@/lib/db";
import { same } from "@/lib/autopilot-lane";
import { requireSetting } from "@/lib/env";
import { SiteAssetOpsError, rollbackSiteFront } from "@/lib/site-assets-ops";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  const siteId = typeof raw.siteId === "string" ? raw.siteId.trim() : "";
  const front = typeof raw.front === "string" ? raw.front.trim() : "";
  if (!siteId) return Response.json({ error: "siteId is required" }, { status: 400 });

  try {
    const { env } = await getCloudflareContext({ async: true });
    const releases = (env as unknown as { SITE_RELEASES?: Parameters<typeof rollbackSiteFront>[0]["releases"] }).SITE_RELEASES;
    if (!releases) return Response.json({ error: "releases_not_configured" }, { status: 500 });
    const account = {
      accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"),
      apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN"),
    };
    const signingJwk = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    const result = await rollbackSiteFront({
      database: await db(),
      account,
      cf: cloudflare(account),
      releases,
      signingJwk,
      siteId,
      ...(front ? { front } : {}),
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof SiteAssetOpsError) {
      return Response.json({ error: error.code }, { status: error.status });
    }
    console.error("[site-front-rollback]", error instanceof Error ? error.message : "failed");
    return Response.json({ error: "rollback_failed", detail: (error instanceof Error ? error.message : "failed").slice(0, 300) }, { status: 500 });
  }
}
