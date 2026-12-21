/**
 * `POST /api/ingest/v1/sites/{siteId}/batches` — submit a replace/patch/backfill/reconcile
 * batch (docs/INGESTION-API.md §4.1, §5, §6, §8).
 *
 * Authenticates the source bearer, checks the source's allowed tenants against the site row,
 * verifies `X-Ingest-SHA256` over canonical JSON, enforces the mode limits, records the batch
 * and raw envelope in evidence storage, and enqueues one `ingest-batch` job. `dry_run=true` and
 * `mode: "reconcile"` answer synchronously and write nothing.
 */
import { db } from "@/lib/db";
import { failureResponse } from "@/lib/ingest/auth";
import { sha256Canonical } from "@/lib/ingest/canonical";
import { errorResponseFor, requireScopes, requireSiteAccess, requireSource } from "@/lib/ingest/route-helpers";
import { submitBatch, type RunnerDeps } from "@/lib/ingest/runner";
import { MAX_REQUEST_BODY_BYTES, MODE_BODY_LIMIT, parseBatchEnvelope } from "@/lib/ingest/schema";
import { readRequestBody } from "@/lib/ingest/auth";
import { enqueueIngestJob } from "@/lib/site-jobs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ siteId: string }> },
): Promise<Response> {
  try {
    const { siteId } = await params;
    const database = await db();
    const guarded = await requireSource(request, database);
    if (!guarded.ok) return guarded.response;
    const access = await requireSiteAccess(request, database, guarded.source, siteId);
    if (!access.ok) return access.response;
    const scopeFailure = requireScopes(guarded.source, ["ingest:write"]);
    if (scopeFailure) return scopeFailure;

    const body = await readRequestBody(request, MAX_REQUEST_BODY_BYTES);
    if (!body.ok) return failureResponse(body.status, body.error);
    const rawText = new TextDecoder().decode(body.bytes);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return failureResponse(400, "invalid_json");
    }

    const given = request.headers.get("x-ingest-sha256")?.trim().toLowerCase() ?? "";
    const bodyHash = await sha256Canonical(parsedJson);
    if (!given || given !== bodyHash) return failureResponse(400, "body_hash_mismatch");

    const envelope = parseBatchEnvelope(parsedJson);
    if (body.bytes.byteLength > MODE_BODY_LIMIT[envelope.mode]) {
      return failureResponse(413, "body_limit_exceeded");
    }
    if (envelope.mode === "backfill") {
      const backfillScope = requireScopes(guarded.source, ["ingest:backfill"]);
      if (backfillScope) return backfillScope;
    }

    const url = new URL(request.url);
    const dryRunParam = url.searchParams.get("dry_run");
    const dryRunQuery = dryRunParam === "true" || dryRunParam === "1";
    const deps: RunnerDeps = {
      enqueue: (job, options) => enqueueIngestJob(job, { database, delaySeconds: options?.delaySeconds }),
    };
    const result = await submitBatch({
      database,
      source: guarded.source,
      site: access.site,
      envelope,
      rawText,
      bodyHash,
      bodyBytes: body.bytes.byteLength,
      dryRunQuery,
      deps,
    });
    const retryAfter = typeof result.body.retryAfter === "number" ? result.body.retryAfter : undefined;
    return Response.json(result.body, {
      status: result.status,
      headers: {
        "cache-control": "no-store, max-age=0",
        pragma: "no-cache",
        ...(result.status === 429 ? { "retry-after": String(Math.max(1, Math.ceil(retryAfter ?? 60))) } : {}),
      },
    });
  } catch (error) {
    return errorResponseFor(error);
  }
}
