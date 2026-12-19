/**
 * Record the container publish outcome reported by the tenant's sandbox Worker.
 *
 *   POST /api/internal/publish-result
 *   Authorization: Bearer <GATEWAY_ASSERTION_TOKEN>
 *   X-Tenant-Assertion: <ES256 assertion, aud platform, scope read write>
 *   Body { grantId, state: "succeeded" | "failed", commit?, url?, detail?, dryRun?, pushed?,
 *          previewId?, previewUrl?, finishedAt? }
 *
 * Same caller credential and tenant assertion pattern as the Wix CLI token route. The assertion's
 * subject must own the grant; the grant's commit and dry-run mode must match the report. Records
 * commit, time, result, URL (or previewId/previewUrl) on the grant and linked release row, settles
 * the publish operation/review, and is idempotent for a repeated report.
 */
import { db } from "@/lib/db";
import { verifyGatewayRequest } from "@/lib/tenant-gateway-auth";
import { applyContainerPublishResult } from "@/lib/publish-result";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

function optionalString(record: Record<string, unknown>, key: string): string | null | undefined {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  return value.trim() ? value.trim() : null;
}

export async function POST(request: Request): Promise<Response> {
  // Writing the result updates the grant and release rows, so it requires write scope.
  const auth = await verifyGatewayRequest(request, "write");
  if (!auth.ok) return new Response(auth.message, { status: auth.status });
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return failure(400, "invalid_json");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return failure(400, "invalid_request");
  const record = raw as Record<string, unknown>;
  const grantId = record.grantId;
  if (typeof grantId !== "string" || !grantId.trim() || grantId.trim().length > 128) {
    return failure(400, "invalid_grant_id");
  }
  const state = record.state;
  if (state !== "succeeded" && state !== "failed") return failure(400, "invalid_state");
  const commit = optionalString(record, "commit");
  const url = optionalString(record, "url");
  const detail = optionalString(record, "detail");
  const previewId = optionalString(record, "previewId");
  const previewUrl = optionalString(record, "previewUrl");
  const finishedAt = optionalString(record, "finishedAt");
  if (
    commit === undefined ||
    url === undefined ||
    detail === undefined ||
    previewId === undefined ||
    previewUrl === undefined ||
    finishedAt === undefined
  ) {
    return failure(400, "invalid_request");
  }
  const dryRun = record.dryRun;
  if (dryRun !== undefined && typeof dryRun !== "boolean") return failure(400, "invalid_request");
  const pushed = record.pushed;
  if (pushed !== undefined && pushed !== null && typeof pushed !== "boolean") {
    return failure(400, "invalid_request");
  }
  try {
    const result = await applyContainerPublishResult(await db(), auth.claims.sub, {
      grantId: grantId.trim(),
      state,
      commit: commit ?? null,
      url: url ?? null,
      detail: detail ?? null,
      dryRun: typeof dryRun === "boolean" ? dryRun : undefined,
      pushed: typeof pushed === "boolean" ? pushed : null,
      previewId: previewId ?? null,
      previewUrl: previewUrl ?? null,
      finishedAt: finishedAt ?? null,
    });
    if (!result.ok) return failure(result.status, result.error);
    return Response.json(
      {
        ok: true,
        grantId: result.grant.id,
        state: result.grant.status,
        duplicate: result.duplicate,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error("[publish-result]", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}
