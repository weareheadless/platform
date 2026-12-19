/**
 * Mint a short-lived tenant assertion for the sandbox Worker (the tenant gateway).
 *
 *   POST /api/internal/tenant-assertions
 *   Authorization: Bearer <GATEWAY_ASSERTION_TOKEN>
 *   Body { customerId, audience, scope }
 *
 * One app token, held only by the sandbox Worker. Unknown or inactive customers are 404, a bad
 * token is 401, and anything else invalid is 400. The assertion names the tenant's mappings as
 * this dashboard holds them; the callee enforces the tenant itself.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { issueTenantAssertion, parseAssertionRequest } from "@/lib/tenant-assertions";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!bearer) return failure(401, "Unauthorized");
  const expected = await setting("GATEWAY_ASSERTION_TOKEN");
  if (!expected) return failure(500, "Gateway assertion token is not configured");
  if (!same(bearer, expected)) return failure(401, "Unauthorized");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return failure(400, "Bad Request");
  }
  const parsed = parseAssertionRequest(body);
  if (!parsed) return failure(400, "Bad Request");

  try {
    const issued = await issueTenantAssertion(await db(), parsed);
    if (!issued) return failure(404, "Not Found");
    return Response.json(issued, { headers: NO_STORE });
  } catch (error) {
    console.error("[tenant-assertions] issue failed", error instanceof Error ? error.message : error);
    return failure(500, "Internal Server Error");
  }
}
