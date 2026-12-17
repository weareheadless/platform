/**
 * Dispatch a site's preview build.
 *
 *   POST /api/internal/site-preview
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *   Body { customerId, ref }
 *
 * 200 { runId }; 404 when the customer has no site with a code repository. `ref` is the branch
 * to preview. The repository's `build.yml` is dispatched on the repository's default branch with
 * `inputs: { mode: "preview", branch: ref }` using GITHUB_CODE_TOKEN, so the workflow definition
 * never comes from the branch being previewed. For a workspace revision, `ref` is the
 * `review/<identity>` branch written by `POST /api/internal/site-revision`.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { dispatchSitePreview } from "@/lib/site-preview";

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

const validRef = (value: string): boolean => value.length <= 200 && !/\s/.test(value) && !/[\u0000-\u001f\u007f]/.test(value);

export async function POST(request: Request): Promise<Response> {
  const auth = await authorized(request);
  if (auth !== true) return auth;
  const raw = (await request.json().catch(() => null)) as { customerId?: unknown; ref?: unknown } | null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return failure(400, "bad_request");
  const customerId = typeof raw.customerId === "string" ? raw.customerId.trim() : "";
  const ref = typeof raw.ref === "string" ? raw.ref.trim() : "";
  if (!customerId || !ref) return failure(400, "customerId and ref are required");
  if (!validRef(ref)) return failure(400, "invalid_ref");
  try {
    const result = await dispatchSitePreview(await db(), customerId, ref);
    if (!result.ok) return failure(result.status, result.error);
    return Response.json({ runId: result.runId }, { headers: NO_STORE });
  } catch (error) {
    console.error("[site-preview]", error instanceof Error ? error.message : "failed");
    return failure(500, "internal_error");
  }
}
