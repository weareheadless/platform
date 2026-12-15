/**
 * One site's latest finished market research, for an app-to-app caller.
 *
 *   GET /api/internal/platform/sites/:siteId/market-research
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *
 * The bearer is the platform's one app-level token, compared in constant time over SHA-256
 * digests. The caller is an application, not a signed-in person: this route reads no user
 * cookie, opens no session, and runs behind the bare middleware only. The response is never
 * cached and carries only the bounded original sources and findings of the exact finished run
 * the ledger names; the provider credential and the rest of its document never leave here.
 *
 * 404: no unique site mapping, ambiguous reverse mapping, or no finished run within 8 days.
 * 502: the provider failed or its document does not match the run, tenant, site, purpose,
 *      status and finish time the ledger recorded. This route never starts research.
 */
import * as env from "@/lib/env";
import { db } from "@/lib/db";
import { productionEvidenceProviderClient } from "@/lib/evidence-client";
import { readSiteMarketResearch } from "@/lib/site-market-research";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = {
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
} as const;

function failure(status: number, message: string): Response {
  return new Response(message, { status, headers: NO_STORE });
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/** Read one setting through whichever env helper the runtime/test provides; missing is undefined. */
async function readSetting(name: string): Promise<string | undefined> {
  const reader = env.setting ?? env.requireSetting;
  if (!reader) return process.env[name];
  try {
    return await reader(name);
  } catch {
    return undefined;
  }
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

/** Fixed-length digest comparison: no prefix or length timing difference. */
async function bearerMatches(given: string, expected: string): Promise<boolean> {
  const a = await digest(given);
  const b = await digest(expected);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ siteId: string }> },
): Promise<Response> {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!bearer) return failure(401, "Unauthorized");

  const expected = await readSetting("PLATFORM_INTERNAL_TOKEN");
  if (!expected) return failure(500, "Platform token is not configured");
  if (!(await bearerMatches(bearer, expected))) return failure(403, "Forbidden");

  const { siteId } = await params;
  const database = await db();
  const provider = productionEvidenceProviderClient(database, async () => {
    const baseUrl = (await readSetting("EVIDENCE_PROVIDER_URL"))?.replace(/\/$/, "") ?? "";
    const token = (await readSetting("EVIDENCE_PROVIDER_TOKEN")) ?? "";
    return baseUrl && token ? { baseUrl, token } : null;
  });

  const result = await readSiteMarketResearch(database, siteId, provider);
  if (result.state === "not-found") return json({ error: "not found" }, 404);
  if (result.state === "unavailable") return json({ error: "market research unavailable" }, 502);
  return json(result.body);
}
