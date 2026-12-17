/**
 * One preview run's state, and its URL once the run finished successfully.
 *
 *   GET /api/internal/site-preview/:runId?customerId=<id>
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *
 * 200 { status: "queued"|"running"|"done"|"failed", url? }; 404 when the customer has no site
 * repository or the run is not found. `url` is read from the preview job's log
 * (`preview_url=<https url>`), once.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { readSitePreview } from "@/lib/site-preview";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

async function authorized(request: Request): Promise<true | Response> {
  const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!bearer) return new Response("Unauthorized", { status: 401, headers: NO_STORE });
  const expected = await setting("PLATFORM_INTERNAL_TOKEN");
  if (!expected) return failure(500, "platform_token_not_configured");
  if (!same(bearer, expected)) return new Response("Forbidden", { status: 403, headers: NO_STORE });
  return true;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
): Promise<Response> {
  const auth = await authorized(request);
  if (auth !== true) return auth;
  const { runId } = await params;
  if (!/^[1-9]\d*$/.test(runId)) return failure(400, "invalid_run_id");
  const customerId = (new URL(request.url).searchParams.get("customerId") ?? "").trim();
  if (!customerId) return failure(400, "customerId is required");
  try {
    const result = await readSitePreview(await db(), customerId, runId);
    if (!result.ok) return failure(result.status, result.error);
    return Response.json(result.body, { headers: NO_STORE });
  } catch (error) {
    console.error("[site-preview]", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}
