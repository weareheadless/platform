/**
 * Which of a publish's front blobs are not staged yet? (docs/STAGED-ASSETS.md)
 *
 *   POST /api/internal/site-assets/:siteId/missing  {ids:[{id,size}]} -> {missing:[id]}
 *
 * One call answers presence for a whole publish: the bucket is listed once instead of the client
 * HEAD-ing every blob (and the quota answer listing it for every upload). Authorization is the
 * same as the upload route — Bearer <GATEWAY_ASSERTION_TOKEN> + X-Tenant-Assertion (aud
 * platform) — and the site is pinned to the tenant's own platform site. Pre-staging needs no
 * publish grant.
 */
import { MAX_STAGED_ENTRIES, siteNames, type SigningJwk } from "@platform/sites";

import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { siteHosting } from "@/lib/publish-grants";
import {
  SiteAssetsError,
  checkStagingRate,
  missingStagedAssets,
  storageFailure,
  type MissingAssetEntry,
  type SiteAssetsDeps,
} from "@/lib/site-assets";
import { readSiteById } from "@/lib/sites";
import { verifyGatewayRequest } from "@/lib/tenant-gateway-auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;
const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
const BLAKE3_RAW = /^[0-9a-f]{64}$/;

function failure(status: number, code: string, retryAfterSeconds?: number): Response {
  const headers: Record<string, string> = { ...NO_STORE };
  if (status === 429 && retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds)) {
    headers["retry-after"] = String(Math.max(1, Math.ceil(retryAfterSeconds)));
  }
  return Response.json({ error: code }, { status, headers });
}

function handleError(error: unknown): Response {
  if (error instanceof SiteAssetsError) return failure(error.status, error.code, error.retryAfterSeconds);
  const mapped = storageFailure(error);
  if (mapped) return failure(mapped.status, mapped.code, mapped.retryAfterSeconds);
  console.error("[site-assets]", error instanceof Error ? error.message : "failed");
  return failure(500, "internal_error");
}

async function depsFor(siteId: string): Promise<SiteAssetsDeps> {
  const jwk = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
  return {
    siteId,
    database: await db(),
    account: {
      accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"),
      apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN"),
    },
    jwk,
  };
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text().catch(() => "");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new SiteAssetsError(400, "invalid_json");
  }
}

function parseEntries(raw: unknown): MissingAssetEntry[] {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const list = body.ids;
  if (!Array.isArray(list)) throw new SiteAssetsError(400, "invalid_ids", "the body needs an ids array");
  if (list.length > MAX_STAGED_ENTRIES) throw new SiteAssetsError(413, "too_many_ids", "one call covers at most 20000 blobs");
  const entries: MissingAssetEntry[] = [];
  for (const item of list) {
    const entry = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const id = entry.id;
    const size = entry.size;
    if (typeof id !== "string" || !BLAKE3_RAW.test(id)) throw new SiteAssetsError(400, "invalid_id");
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0) throw new SiteAssetsError(400, "invalid_size");
    entries.push({ id, size });
  }
  return entries;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ siteId: string }> },
): Promise<Response> {
  try {
    const auth = await verifyGatewayRequest(request, "write");
    if (!auth.ok) return new Response(auth.message, { status: auth.status, headers: NO_STORE });
    const { siteId } = await params;
    if (!SITE_ID.test(siteId)) return failure(400, "invalid_site_id");
    const site = await readSiteById(await db(), siteId);
    if (!site || site.customer_id !== auth.claims.sub || siteHosting(site) !== "platform") {
      return failure(404, "unknown_site");
    }
    try {
      siteNames(siteId);
    } catch {
      return failure(400, "invalid_site_id");
    }
    checkStagingRate(siteId);
    const entries = parseEntries(await readBody(request));
    const result = await missingStagedAssets(await depsFor(siteId), entries);
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    return handleError(error);
  }
}
