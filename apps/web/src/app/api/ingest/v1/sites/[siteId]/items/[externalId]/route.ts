/** `GET /api/ingest/v1/sites/{siteId}/items/{externalId}` — current item metadata (§4.6). */
import { db } from "@/lib/db";
import { failureResponse, jsonResponse } from "@/lib/ingest/auth";
import { requireScopes, requireSiteAccess, requireSource } from "@/lib/ingest/route-helpers";
import { readItemState } from "@/lib/ingest/runner";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ siteId: string; externalId: string }> },
): Promise<Response> {
  try {
    const { siteId, externalId } = await params;
    const database = await db();
    const guarded = await requireSource(request, database);
    if (!guarded.ok) return guarded.response;
    const access = await requireSiteAccess(request, database, guarded.source, siteId);
    if (!access.ok) return access.response;
    const scopeFailure = requireScopes(guarded.source, ["ingest:read"]);
    if (scopeFailure) return scopeFailure;
    const state = await readItemState(database, access.site, guarded.source, externalId);
    if (!state) return failureResponse(404, "item_not_found");
    return jsonResponse(state);
  } catch (error) {
    console.error("[ingest] item read failed", error instanceof Error ? error.message : error);
    return failureResponse(500, "internal_error");
  }
}
