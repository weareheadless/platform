/** `GET /api/ingest/v1/sites/{siteId}/batches/{batchId}/items` — per-item results (§4.5). */
import { db } from "@/lib/db";
import { failureResponse, jsonResponse } from "@/lib/ingest/auth";
import { requireScopes, requireSiteAccess, requireSource } from "@/lib/ingest/route-helpers";
import { decodeItemCursor, listBatchItemsPaged } from "@/lib/ingest/runner";
import { readBatch } from "@/lib/ingest/store";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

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

    const url = new URL(request.url);
    const rawLimit = url.searchParams.get("limit");
    let limit = DEFAULT_LIMIT;
    if (rawLimit !== null) {
      if (!/^[0-9]+$/.test(rawLimit)) return failureResponse(400, "invalid_limit");
      limit = Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return failureResponse(400, "invalid_limit");
    }
    const rawCursor = url.searchParams.get("cursor");
    let afterIndex = -1;
    if (rawCursor !== null && rawCursor !== "") {
      const decoded = decodeItemCursor(rawCursor);
      if (decoded === null) return failureResponse(400, "invalid_cursor");
      afterIndex = decoded;
    }

    const batch = await readBatch(database, batchId);
    if (!batch || batch.site_id !== access.site.id || batch.source !== guarded.source.source) {
      return failureResponse(404, "batch_not_found");
    }
    const page = await listBatchItemsPaged(database, batchId, afterIndex, limit);
    return jsonResponse(page);
  } catch (error) {
    console.error("[ingest] batch items read failed", error instanceof Error ? error.message : error);
    return failureResponse(500, "internal_error");
  }
}
