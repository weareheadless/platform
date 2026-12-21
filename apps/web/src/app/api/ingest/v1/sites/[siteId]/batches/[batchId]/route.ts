/** `GET /api/ingest/v1/sites/{siteId}/batches/{batchId}` — batch status and counts (§4.5). */
import { db } from "@/lib/db";
import { failureResponse, jsonResponse } from "@/lib/ingest/auth";
import { requireScopes, requireSiteAccess, requireSource } from "@/lib/ingest/route-helpers";
import { readBatch } from "@/lib/ingest/store";
import { batchSummary } from "@/lib/ingest/runner";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ siteId: string; batchId: string }> },
): Promise<Response> {
  try {
    const { siteId, batchId } = await params;
    const database = await db();
    const guarded = await requireSource(request, database);
    if (!guarded.ok) return guarded.response;
    const access = await requireSiteAccess(request, database, guarded.source, siteId);
    if (!access.ok) return access.response;
    const scopeFailure = requireScopes(guarded.source, ["ingest:read"]);
    if (scopeFailure) return scopeFailure;
    const batch = await readBatch(database, batchId);
    if (!batch || batch.site_id !== access.site.id || batch.source !== guarded.source.source) {
      return failureResponse(404, "batch_not_found");
    }
    return jsonResponse(batchSummary(batch));
  } catch (error) {
    console.error("[ingest] batch read failed", error instanceof Error ? error.message : error);
    return failureResponse(500, "internal_error");
  }
}
