/**
 * Pre-stage a front asset blob for one platform site (docs/STAGED-ASSETS.md).
 *
 *   HEAD /api/internal/site-assets/:siteId/:blake3            -> already present?
 *   PUT  /api/internal/site-assets/:siteId/:blake3            -> one streamed blob (<= 16 MiB)
 *   PUT  /api/internal/site-assets/:siteId/:blake3?action=part&uploadId=..&partNumber=N
 *   POST /api/internal/site-assets/:siteId/:blake3?action=start    {size}
 *   POST /api/internal/site-assets/:siteId/:blake3?action=complete {uploadId}
 *   POST /api/internal/site-assets/:siteId/:blake3?action=abort    {uploadId?}
 *
 * Authorization: Bearer <GATEWAY_ASSERTION_TOKEN> + X-Tenant-Assertion (aud platform).
 * Pre-staging needs no publish grant: the gateway assertion proves the tenant, and the route
 * pins the site to that tenant's own platform site. Staged blobs are invisible until an
 * installed release references them.
 */
import { siteNames, type SigningJwk } from "@platform/sites";

import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { siteHosting } from "@/lib/publish-grants";
import {
  SiteAssetsError,
  abortMultipartUpload,
  checkStagingRate,
  completeMultipartUpload,
  enterStagingUpload,
  headStagedAsset,
  putStagedAssetSingle,
  storageFailure,
  startMultipartUpload,
  uploadMultipartPart,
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

async function authorize(
  request: Request,
  rawParams: Promise<{ siteId: string; blake3: string }>,
  method: "HEAD" | "PUT" | "POST",
): Promise<{ ok: true; siteId: string; blake3: string; deps: SiteAssetsDeps } | { ok: false; response: Response }> {
  const auth = await verifyGatewayRequest(request, method === "HEAD" ? "read" : "write");
  if (!auth.ok) return { ok: false, response: new Response(auth.message, { status: auth.status, headers: NO_STORE }) };
  const { siteId, blake3 } = await rawParams;
  if (!SITE_ID.test(siteId)) return { ok: false, response: failure(400, "invalid_site_id") };
  if (!BLAKE3_RAW.test(blake3)) return { ok: false, response: failure(400, "invalid_id") };
  const site = await readSiteById(await db(), siteId);
  if (!site || site.customer_id !== auth.claims.sub || siteHosting(site) !== "platform") {
    return { ok: false, response: failure(404, "unknown_site") };
  }
  try {
    siteNames(siteId);
  } catch {
    return { ok: false, response: failure(400, "invalid_site_id") };
  }
  const deps = await depsFor(siteId);
  checkStagingRate(siteId);
  return { ok: true, siteId, blake3, deps };
}

function handleError(error: unknown): Response {
  if (error instanceof SiteAssetsError) return failure(error.status, error.code, error.retryAfterSeconds);
  const mapped = storageFailure(error);
  if (mapped) return failure(mapped.status, mapped.code, mapped.retryAfterSeconds);
  console.error("[site-assets]", error instanceof Error ? error.message : "failed");
  return failure(500, "internal_error");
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

export async function HEAD(
  request: Request,
  { params }: { params: Promise<{ siteId: string; blake3: string }> },
): Promise<Response> {
  try {
    const allowed = await authorize(request, params, "HEAD");
    if (!allowed.ok) return allowed.response;
    const result = await headStagedAsset(allowed.deps, allowed.blake3);
    if (!result.present) return new Response(null, { status: 404, headers: NO_STORE });
    return new Response(null, {
      status: 200,
      headers: { ...NO_STORE, "x-asset-size": String(result.size) },
    });
  } catch (error) {
    return handleError(error);
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ siteId: string; blake3: string }> },
): Promise<Response> {
  let release: (() => void) | null = null;
  try {
    const allowed = await authorize(request, params, "PUT");
    if (!allowed.ok) return allowed.response;
    release = enterStagingUpload(allowed.siteId);
    const action = new URL(request.url).searchParams.get("action") ?? "";
    if (action === "" || action === "put") {
      // `verified` is the caller's word that the batch presence call already answered presence
      // for this blob: skip the metadata GET and object HEAD rather than pay two calls per blob.
      const verified = new URL(request.url).searchParams.get("verified") === "1";
      const result = await putStagedAssetSingle(allowed.deps, allowed.blake3, request, { verified });
      return Response.json(result, { headers: NO_STORE });
    }
    if (action === "part") {
      const result = await uploadMultipartPart(allowed.deps, allowed.blake3, request, new URL(request.url).searchParams);
      return Response.json(result, { headers: NO_STORE });
    }
    return failure(400, "unknown_action");
  } catch (error) {
    return handleError(error);
  } finally {
    release?.();
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ siteId: string; blake3: string }> },
): Promise<Response> {
  let release: (() => void) | null = null;
  try {
    const allowed = await authorize(request, params, "POST");
    if (!allowed.ok) return allowed.response;
    release = enterStagingUpload(allowed.siteId);
    const action = new URL(request.url).searchParams.get("action") ?? "";
    if (action === "start") {
      const result = await startMultipartUpload(allowed.deps, allowed.blake3, await readBody(request));
      return Response.json(result, { headers: NO_STORE });
    }
    if (action === "complete") {
      const result = await completeMultipartUpload(allowed.deps, allowed.blake3, await readBody(request));
      return Response.json(result, { headers: NO_STORE });
    }
    if (action === "abort") {
      const result = await abortMultipartUpload(allowed.deps, allowed.blake3, await readBody(request));
      return Response.json(result, { headers: NO_STORE });
    }
    return failure(400, "unknown_action");
  } catch (error) {
    return handleError(error);
  } finally {
    release?.();
  }
}
