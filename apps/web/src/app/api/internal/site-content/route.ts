/**
 * Answer the front's development content contract for one platform site.
 *
 *   POST /api/internal/site-content
 *   Authorization: Bearer <GATEWAY_ASSERTION_TOKEN>
 *   X-Tenant-Assertion: <ES256 assertion, aud platform, scope read>
 *   Body { siteId, repository, contract?, fn, args }
 *
 * `contract` is `content-v1` when omitted or `content-v2`; it selects the call shapes and
 * semantics the front's build declares. The tenant container's dev server — and a held review's
 * production build — renders the site's own front against the site's own EmDash content, but
 * holds no CMS token. This route proves the gateway caller and the tenant assertion, pins the
 * request to that tenant's own platform site and repository, reads live published content with
 * the dashboard's stored site token, and answers the call. Nothing is written and nothing frozen
 * is read.
 */
import { db } from "@/lib/db";
import { answerSiteContent, SiteContentError } from "@/lib/site-content";
import { siteHosting } from "@/lib/publish-grants";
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
  const repository = typeof body.repository === "string" ? body.repository.trim() : "";
  if (!siteId || siteId.length > 128 || !repository || repository.length > 200) {
    return failure(400, "invalid_request");
  }

  try {
    const database = await db();
    const site = await readSiteById(database, siteId);
    // Site-only and tenant-checked: the row must belong to the assertion's tenant, be a platform
    // site, and be the exact repository the workspace was opened on.
    if (
      !site ||
      site.customer_id !== auth.claims.sub ||
      siteHosting(site) !== "platform" ||
      (site.code_repo ?? "").trim() !== repository
    ) {
      return failure(404, "unknown_site");
    }
    const answer = await answerSiteContent(database, site, { contract: body.contract, fn: body.fn, args: body.args });
    return Response.json(answer, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SiteContentError) return failure(error.status, error.code);
    console.error("[site-content]", error instanceof Error ? error.message : "internal error");
    return failure(500, "internal_error");
  }
}
