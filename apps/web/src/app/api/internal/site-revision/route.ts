/**
 * Write one prepared workspace revision to the site repository for preview.
 *
 *   POST /api/internal/site-revision
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *   Body {
 *     customerId, workspaceId, identity, baseCommit,
 *     files: [{ path, contentBase64 | null }]   // null deletes; changed files only
 *   }
 *
 * 200 { ref: "review/<identity>", commit }; 404 when the customer has no site repository for that
 * workspace; 422 when baseCommit is not in the repository; 400 for invalid paths, protected
 * paths (`.github/`, `.env*`), invalid content or more than 20 MiB of changed files. The branch
 * is created (or force-updated) via the GitHub git data API with GITHUB_CODE_TOKEN; same
 * identity + content is idempotent. Dispatch that ref with `POST /api/internal/site-preview`.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { createSiteRevision, parseRevisionRequest } from "@/lib/site-revision";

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

export async function POST(request: Request): Promise<Response> {
  const auth = await authorized(request);
  if (auth !== true) return auth;
  const raw = await request.json().catch(() => null);
  const parsed = parseRevisionRequest(raw);
  if (!parsed.ok) return failure(400, parsed.error);
  try {
    const result = await createSiteRevision(await db(), parsed.value);
    if (!result.ok) return failure(result.status, result.error);
    return Response.json({ ref: result.ref, commit: result.commit }, { headers: NO_STORE });
  } catch (error) {
    console.error("[site-revision]", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}
