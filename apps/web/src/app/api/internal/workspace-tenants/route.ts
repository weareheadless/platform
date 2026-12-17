/**
 * The coordinator's tenant list.
 *
 *   GET /api/internal/workspace-tenants
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *
 * Returns `{ tenants: [...] }` for every customer with a workspace (a site carrying both a
 * `site_agents` bearer and a non-empty `sites.code_repo`). See lib/workspace-tenants.ts for the
 * exact shape, including hashed bearer and non-secret Wix identifiers.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { listWorkspaceTenants } from "@/lib/workspace-tenants";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

export async function GET(request: Request): Promise<Response> {
  const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!bearer) return new Response("Unauthorized", { status: 401, headers: NO_STORE });
  const expected = await setting("PLATFORM_INTERNAL_TOKEN");
  if (!expected) return Response.json({ error: "platform token is not configured" }, { status: 500, headers: NO_STORE });
  if (!same(bearer, expected)) return new Response("Forbidden", { status: 403, headers: NO_STORE });
  try {
    const tenants = await listWorkspaceTenants(await db());
    return Response.json({ tenants }, { headers: NO_STORE });
  } catch (error) {
    console.error("[workspace-tenants]", error instanceof Error ? error.message : "failed");
    return Response.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}
