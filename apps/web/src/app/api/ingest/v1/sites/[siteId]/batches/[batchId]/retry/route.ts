/** `POST /api/ingest/v1/sites/{siteId}/batches/{batchId}/retry` — retry failed media only (§4.5, §7). */
import { db } from "@/lib/db";
import { failureResponse, jsonResponse } from "@/lib/ingest/auth";
import { requireScopes, requireSiteAccess, requireSource, errorResponseFor } from "@/lib/ingest/route-helpers";
import { retryBatchMedia } from "@/lib/ingest/runner";
import { enqueueIngestJob } from "@/lib/site-jobs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(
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
    const scopeFailure = requireScopes(guarded.source, ["ingest:write"]);
    if (scopeFailure) return scopeFailure;
    const result = await retryBatchMedia(database, access.site, guarded.source, batchId, {
      enqueue: (job, options) => enqueueIngestJob(job, { database, delaySeconds: options?.delaySeconds }),
    });
    if (result.status === 404) return failureResponse(404, "batch_not_found");
    return jsonResponse(result.body, result.status);
  } catch (error) {
    return errorResponseFor(error);
  }
}
