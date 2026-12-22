/**
 * Receive one granted platform-site front artifact from the tenant container.
 *
 *   POST /api/internal/site-front
 *   Authorization: Bearer <GATEWAY_ASSERTION_TOKEN>
 *   X-Tenant-Assertion: <ES256 assertion, aud platform, scope read write>
 *   Body { grantId, repository, commit, tree, manifest, modules, assets }
 *
 * The container holds no Cloudflare credential. This route proves the grant (live, this tenant,
 * this commit and dry-run mode), checks the site/repository and that GitHub says the commit has
 * the claimed tree, validates the artifact against its provenance, stores it for that site only
 * (`release-front --site`) and installs it on that site with the engine it already runs
 * (`install-front`). A dry-run grant runs the same checks and stores the validated artifact
 * without uploading a Worker.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { cloudflare, stagedStorageFailure } from "@platform/sites";

import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { siteHosting } from "@/lib/publish-grants";
import { readSiteById } from "@/lib/sites";
import {
  acceptSiteFront,
  readLiveSiteFront,
  readLiveSiteFrontBlob,
  readLiveSiteFrontMeta,
  SiteFrontError,
} from "@/lib/site-front";
import { verifyGatewayRequest } from "@/lib/tenant-gateway-auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function failure(status: number, error: string, retryAfterSeconds?: number): Response {
  const headers: Record<string, string> = { ...NO_STORE };
  if (status === 429 && retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds)) {
    headers["retry-after"] = String(Math.max(1, Math.ceil(retryAfterSeconds)));
  }
  return Response.json({ error }, { status, headers });
}

type ReleasesBucket = Parameters<typeof import("@/lib/site-front").acceptSiteFront>[0]["releases"];

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/**
 * Read one platform site's installed live front for its own workspace (no rebuild).
 *
 *   GET /api/internal/site-front?siteId=…&repository=…
 *   GET /api/internal/site-front?siteId=…&repository=…&meta=1
 *   GET /api/internal/site-front?siteId=…&repository=…&blob=<blake3-raw id>
 *
 * The gateway assertion proves the caller is the tenant gateway and the tenant assertion names
 * the tenant; the site, hosting and repository are pinned to that tenant's own platform site.
 * The response carries the stored artifact exactly as installed: manifest, gzipped modules,
 * inline asset bytes (base64) or one staged blob, with nothing written.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await verifyGatewayRequest(request, "read");
  if (!auth.ok) return new Response(auth.message, { status: auth.status, headers: NO_STORE });
  const url = new URL(request.url);
  const siteId = (url.searchParams.get("siteId") ?? "").trim();
  const repository = (url.searchParams.get("repository") ?? "").trim();
  if (!siteId || siteId.length > 128 || !repository || repository.length > 200) {
    return failure(400, "invalid_request");
  }
  try {
    const database = await db();
    const site = await readSiteById(database, siteId);
    if (
      !site ||
      site.customer_id !== auth.claims.sub ||
      siteHosting(site) !== "platform" ||
      (site.code_repo ?? "").trim() !== repository
    ) {
      return failure(404, "unknown_site");
    }
    const { env } = await getCloudflareContext({ async: true });
    const releases = (env as unknown as { SITE_RELEASES?: ReleasesBucket }).SITE_RELEASES;
    if (!releases) return failure(500, "releases_not_configured");
    const account = {
      accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"),
      apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN"),
    };
    const cf = cloudflare(account);
    if (url.searchParams.get("meta") === "1") {
      const meta = await readLiveSiteFrontMeta({ releases, cf, siteId });
      if (!meta) return failure(404, "no_live_front");
      return Response.json({ siteId, ...meta }, { headers: NO_STORE });
    }
    const blob = url.searchParams.get("blob");
    if (blob !== null) {
      const found = await readLiveSiteFrontBlob({ releases, cf, siteId, account }, blob);
      if (!found) return failure(404, "no_live_front");
      return Response.json({ id: blob, bytes: base64(found.bytes) }, { headers: NO_STORE });
    }
    const front = await readLiveSiteFront({ releases, cf, siteId });
    if (!front) return failure(404, "no_live_front");
    const assets: Record<string, string> = {};
    for (const [path, bytes] of Object.entries(front.assets)) assets[path] = base64(bytes);
    return Response.json(
      {
        siteId,
        version: front.version,
        contract: front.contract,
        manifest: front.manifest,
        modules: base64(front.modulesGzip),
        assets,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    if (error instanceof SiteFrontError) return failure(error.status, error.code, error.retryAfterSeconds);
    const storage = stagedStorageFailure(error);
    if (storage) return failure(storage.status, storage.code, storage.retryAfterSeconds);
    console.error("[site-front] live front read failed", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}

export async function POST(request: Request): Promise<Response> {
  // Storing a front and uploading a Worker are writes; the gateway assertion must carry write scope.
  const auth = await verifyGatewayRequest(request, "write");
  if (!auth.ok) return new Response(auth.message, { status: auth.status });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return failure(400, "invalid_json");
  }

  try {
    const { env } = await getCloudflareContext({ async: true });
    const releases = (env as unknown as { SITE_RELEASES?: ReleasesBucket }).SITE_RELEASES;
    if (!releases) return failure(500, "releases_not_configured");
    const account = {
      accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"),
      apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN"),
    };
    const cf = cloudflare(account);
    const result = await acceptSiteFront(
      {
        database: await db(),
        releases,
        cf,
        account,
        githubToken: await requireSetting("GITHUB_CODE_TOKEN"),
        tenant: auth.claims.sub,
      },
      raw,
    );
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SiteFrontError) return failure(error.status, error.code, error.retryAfterSeconds);
    // Storing the artifact touches R2 too: a rate-limited store is "come back later", not a bug.
    const storage = stagedStorageFailure(error);
    if (storage) return failure(storage.status, storage.code, storage.retryAfterSeconds);
    console.error("[site-front]", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}
