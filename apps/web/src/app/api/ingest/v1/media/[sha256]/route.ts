/**
 * `PUT/HEAD /api/ingest/v1/media/{sha256}` — content-addressed direct upload into the receiving
 * site's own R2 bucket intake prefix (docs/INGESTION-API.md §7).
 *
 * The site is named by `X-Headless-Site`; the site row's tenant must be in the source's allowed
 * tenants. Bytes never enter a shared platform bucket and are never staged in evidence storage.
 * PUT streams the body against the 16 MiB cap while hashing and rejects a hash mismatch with 422.
 * HEAD answers whether the bytes are present (intake object or already uploaded media).
 */
import { db } from "@/lib/db";
import { failureResponse, jsonResponse, readRequestBody, siteIdHeaderOf } from "@/lib/ingest/auth";
import { sha256Hex } from "@/lib/ingest/canonical";
import { errorResponseFor, requireScopes, requireSiteAccess, requireSource } from "@/lib/ingest/route-helpers";
import { MAX_DIRECT_UPLOAD_BYTES } from "@/lib/ingest/schema";
import { headIntake, putIntake } from "@/lib/ingest/site-storage";
import { readMediaRow } from "@/lib/ingest/store";
import { MEDIA_MIME_TYPES } from "@/lib/ingest/types";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SHA256 = /^[0-9a-f]{64}$/;
const ALLOWED_MIME = new Set<string>(MEDIA_MIME_TYPES);

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ sha256: string }> },
): Promise<Response> {
  try {
    const { sha256 } = await params;
    const database = await db();
    const guarded = await requireSource(request, database);
    if (!guarded.ok) return guarded.response;
    const siteId = siteIdHeaderOf(request);
    if (!siteId) return failureResponse(400, "site_header_required");
    const access = await requireSiteAccess(request, database, guarded.source, siteId);
    if (!access.ok) return access.response;
    const scopeFailure = requireScopes(guarded.source, ["ingest:write", "ingest:media-upload"]);
    if (scopeFailure) return scopeFailure;
    if (!SHA256.test(sha256)) return failureResponse(400, "invalid_sha256");
    const contentType = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!ALLOWED_MIME.has(contentType)) return failureResponse(415, "media_type_not_allowed");
    const declaredLength = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_DIRECT_UPLOAD_BYTES) {
      return failureResponse(413, "media_too_large");
    }
    const body = await readRequestBody(request, MAX_DIRECT_UPLOAD_BYTES);
    if (!body.ok) return failureResponse(413, "media_too_large");
    const digest = await sha256Hex(body.bytes);
    if (digest !== sha256) return failureResponse(422, "media_hash_mismatch");
    const stored = await putIntake(access.site.id, sha256, body.bytes, contentType);
    return jsonResponse({ sha256, siteId: access.site.id, size: stored.size, stored: true });
  } catch (error) {
    return errorResponseFor(error);
  }
}

export async function HEAD(
  request: Request,
  { params }: { params: Promise<{ sha256: string }> },
): Promise<Response> {
  try {
    const { sha256 } = await params;
    const database = await db();
    const guarded = await requireSource(request, database);
    if (!guarded.ok) return new Response(null, { status: guarded.response.status, headers: { "cache-control": "no-store, max-age=0" } });
    const siteId = siteIdHeaderOf(request);
    if (!siteId) return new Response(null, { status: 400, headers: { "cache-control": "no-store, max-age=0" } });
    const access = await requireSiteAccess(request, database, guarded.source, siteId);
    if (!access.ok) return new Response(null, { status: access.response.status, headers: { "cache-control": "no-store, max-age=0" } });
    const scopeFailure = requireScopes(guarded.source, ["ingest:read"]);
    if (scopeFailure) return new Response(null, { status: scopeFailure.status, headers: { "cache-control": "no-store, max-age=0" } });
    if (!SHA256.test(sha256)) return new Response(null, { status: 400, headers: { "cache-control": "no-store, max-age=0" } });
    const stored = await headIntake(access.site.id, sha256);
    let present = stored !== null;
    if (!present) {
      const row = await readMediaRow(database, access.site.id, guarded.source.source, sha256);
      present = row?.status === "uploaded";
    }
    return new Response(null, {
      status: present ? 200 : 404,
      headers: { "cache-control": "no-store, max-age=0", pragma: "no-cache" },
    });
  } catch (error) {
    const response = errorResponseFor(error);
    return new Response(null, { status: response.status, headers: response.headers });
  }
}
