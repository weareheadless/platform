/**
 * The owner's context for one tenant, for the evidence provider to compose a manifest from.
 *
 *   GET /api/internal/owner-context?tenantId=<id>&projectId=<id>[&siteId=<id>]
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *
 * One app-to-app token for every tenant, compared in constant time exactly as the ops routes
 * compare `OPS_TOKEN`. The tenant and the project are parameters, not credentials: there is no
 * per-tenant token and no enable flag, because the caller is the same app for every tenant.
 *
 * The provider never holds a CrawlSEO credential. This route reads the knowledge document with the
 * project's own `cseo_` token and returns it verbatim; when that read cannot happen the document is
 * null and `documentError` says why in one stable word.
 *
 * A project this tenant does not own and a project that does not exist are the same 404: the caller
 * has no business learning which half of the pair was wrong. An unresolvable mapping is a 409,
 * because that is an operator problem, not a missing record. `siteId` is optional: it names either
 * the issued CrawlSEO site id or the dashboard site id; when absent, a customer with several sites
 * answers with the binding for its primary site (the one with a verified custom domain, else the
 * oldest ready site).
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { requireSetting, setting } from "@/lib/env";
import { readOwnerContext } from "@/lib/owner-context";
import {
  scopeCovers,
  tenantJwksResponse,
  tenantSigningJwks,
  verifyTenantAssertion,
  type TenantAssertionClaims,
} from "@/lib/tenant-assertions";

export async function GET(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token) return new Response("Unauthorized", { status: 401 });

  let gatewayClaims: TenantAssertionClaims | null = null;
  if (same(token, await requireSetting("PLATFORM_INTERNAL_TOKEN"))) {
    // The existing platform/provider caller: unchanged.
  } else {
    const gatewayToken = await setting("GATEWAY_ASSERTION_TOKEN");
    if (!gatewayToken || !same(token, gatewayToken)) return new Response("Forbidden", { status: 403 });
    // The tenant gateway proves which tenant with a short-lived assertion (aud `platform`).
    const assertion = request.headers.get("x-tenant-assertion");
    if (!assertion) return new Response("Unauthorized", { status: 401 });
    const keys = await tenantSigningJwks()
      .then((jwks) => tenantJwksResponse(jwks).keys)
      .catch(() => null);
    if (!keys) return new Response("Tenant assertion key is not configured", { status: 500 });
    const verified = await verifyTenantAssertion(assertion, { audience: "platform", jwks: keys });
    if (!verified.ok) return new Response("Unauthorized", { status: 401 });
    if (!scopeCovers(verified.claims.scope, "read")) return new Response("Forbidden", { status: 403 });
    gatewayClaims = verified.claims;
  }

  const query = new URL(request.url).searchParams;
  const tenantId = query.get("tenantId");
  const projectId = query.get("projectId");
  const siteId = query.get("siteId");
  if (!tenantId || !projectId) {
    return Response.json({ error: "tenantId and projectId are required" }, { status: 400 });
  }
  if (gatewayClaims && gatewayClaims.sub !== tenantId) return new Response("Forbidden", { status: 403 });

  const result = await readOwnerContext(await db(), tenantId, projectId, siteId);
  if (result.state === "not-found") return Response.json({ error: "not found" }, { status: 404 });
  if (result.state === "conflict") return Response.json({ error: "conflict" }, { status: 409 });
  return Response.json(result.body);
}
