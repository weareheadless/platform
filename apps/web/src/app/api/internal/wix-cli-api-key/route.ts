/**
 * The gateway's Wix CLI API key for one tenant, used only while a publish grant is live.
 *
 *   POST /api/internal/wix-cli-api-key
 *   Authorization: Bearer <GATEWAY_ASSERTION_TOKEN>
 *   X-Tenant-Assertion: <ES256 assertion, aud platform, scope read>
 *   Body { siteId?: string }   (dashboard site id; default: the customer's only Wix site)
 *
 * 200 { key, accountId, wixSiteId }; 404 { error: "no_wix_connection" | "no_cli_api_key" };
 * 409 { error: "wix_site_required" }; 403 { error: "cli_api_key_blocked" }. The sealed key never
 * lives in Worker cache here: the gateway keeps it in the tenant DO's memory for the grant only.
 */
import { db } from "@/lib/db";
import { verifyGatewayRequest } from "@/lib/tenant-gateway-auth";
import { issueWixCliApiKey } from "@/lib/wix-cli-api-key";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  const auth = await verifyGatewayRequest(request, "read");
  if (!auth.ok) return new Response(auth.message, { status: auth.status });
  const raw = (await request.json().catch(() => ({}))) as { siteId?: unknown } | null;
  if (raw !== null && (typeof raw !== "object" || Array.isArray(raw))) return failure(400, "bad_request");
  let siteId: string | undefined;
  if (raw && raw.siteId !== undefined) {
    if (typeof raw.siteId !== "string" || !raw.siteId.trim()) return failure(400, "invalid_site_id");
    siteId = raw.siteId.trim();
  }
  try {
    const result = await issueWixCliApiKey(await db(), auth.claims.sub, siteId);
    if (!result.ok) return failure(result.status, result.error);
    return Response.json(result.body, { headers: NO_STORE });
  } catch (error) {
    console.error("[wix-cli-api-key]", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}
