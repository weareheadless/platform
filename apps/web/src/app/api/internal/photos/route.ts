/**
 * Expose the platform's Unsplash photo tools to a tenant workspace container.
 *
 *   POST /api/internal/photos
 *   X-Tenant-Assertion: <ES256 assertion, aud platform, scope read>
 *   Body { siteId, tool, args }
 *
 * `tool` is `photo_search` or `photo_use`; `args` is the tool call's argument object. The
 * container holds no Unsplash key and no database access, so it asks the dashboard. This route
 * proves the gateway request and the tenant assertion, takes the tenant from the assertion's
 * subject (`claims.sub`), pins the request to that tenant's own platform site, and runs the
 * tool against the shared photo catalogue with the site's own stored photos. Nothing is written
 * here except the catalogue entries the existing tools already keep.
 */
import { db } from "@/lib/db";
import { PHOTO_TOOL_NAMES, photoTools } from "@/lib/photos";
import { readSiteById } from "@/lib/sites";
import { verifyGatewayRequest } from "@/lib/tenant-gateway-auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function failure(status: number, code: string): Response {
  return Response.json({ error: code }, { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  const auth = await verifyGatewayRequest(request, "read");
  if (!auth.ok) return new Response(auth.message, { status: auth.status, headers: NO_STORE });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return failure(400, "invalid_json");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return failure(400, "invalid_request");
  const body = raw as Record<string, unknown>;
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  const args = body.args;
  if (
    !siteId ||
    siteId.length > 128 ||
    !args ||
    typeof args !== "object" ||
    Array.isArray(args)
  ) {
    return failure(400, "invalid_request");
  }
  const tool = typeof body.tool === "string" ? body.tool : "";
  if (!PHOTO_TOOL_NAMES.has(tool)) return failure(400, "unknown_tool");

  try {
    const database = await db();
    const site = await readSiteById(database, siteId);
    // Tenant comes from the assertion: the site must belong to that tenant. The same 404 answers
    // a missing site and another tenant's site, so nothing leaks about other tenants' ids.
    if (!site || site.customer_id !== auth.claims.sub) return failure(404, "site_not_found");

    const run = await photoTools(database, site.id);
    const result = await run(tool, args as Record<string, unknown>);
    return Response.json({ text: result.text, images: result.images ?? [] }, { headers: NO_STORE });
  } catch (error) {
    console.error("[photos]", error instanceof Error ? error.message : "internal error");
    return failure(502, "photos_failed");
  }
}
