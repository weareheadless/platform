/**
 * Record the container's real publish-progress report on the grant's release row.
 *
 *   POST /api/internal/publish-progress
 *   Authorization: Bearer <GATEWAY_ASSERTION_TOKEN>
 *   X-Tenant-Assertion: <ES256 assertion, aud platform, scope read write>
 *   Body { grantId, step: "verify"|"build"|"upload"|"swap"|"verify-live",
 *          status: "running"|"succeeded"|"failed", detail? }
 *
 * Same caller credential as the publish result route. The grant must belong to the assertion's
 * tenant and names the exact site and release row; the body can move only that release's real
 * progress forward. The final result report remains the terminal authority.
 */
import { db } from "@/lib/db";
import { applyPublishProgress } from "@/lib/publish-progress";
import { verifyGatewayRequest } from "@/lib/tenant-gateway-auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  const auth = await verifyGatewayRequest(request, "write");
  if (!auth.ok) return new Response(auth.message, { status: auth.status });
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return failure(400, "invalid_json");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return failure(400, "invalid_request");
  }
  const record = raw as Record<string, unknown>;
  try {
    const result = await applyPublishProgress(await db(), auth.claims.sub, {
      grantId: record.grantId,
      step: record.step,
      status: record.status,
      detail: record.detail,
    });
    if (!result.ok) return failure(result.status, result.error);
    return Response.json({ ok: true, applied: result.applied }, { headers: NO_STORE });
  } catch (error) {
    console.error("[publish-progress]", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}
