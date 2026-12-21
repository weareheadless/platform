/**
 * One dated ingestion evidence record, for internal platform consumers and content-job
 * citations (docs/INGESTION-API.md §9, §12 item 11).
 *
 *   GET /api/internal/platform/sites/:siteId/ingest/evidence
 *       ?tenantId=<customerId>&source=<source>&externalId=<id>&revision=<n>&semanticHash=<hex>
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *
 * The platform's one app-level bearer, compared in constant time over SHA-256 digests; no
 * user session is read. The tenant must own the site (or be recorded on its deletion
 * tombstone while evidence is retained); any other tenant gets the same 404 as an absent
 * record, never another tenant's data. Read-only, never cached.
 */
import * as env from "@/lib/env";
import { db } from "@/lib/db";
import { readIngestEvidence } from "@/lib/ingest/evidence-read";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = {
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
} as const;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

function failure(status: number, error: string): Response {
  return json({ error }, status);
}

/** Read one setting through whichever env helper the runtime/test provides; missing is undefined. */
async function readSetting(name: string): Promise<string | undefined> {
  const reader = env.setting ?? env.requireSetting;
  if (!reader) return undefined;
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
  if (!bearer) return failure(401, "unauthorized");
  const expected = await readSetting("PLATFORM_INTERNAL_TOKEN");
  if (!expected) return failure(500, "platform_token_not_configured");
  if (!(await bearerMatches(bearer, expected))) return failure(403, "forbidden");

  const query = new URL(request.url).searchParams;
  const tenantId = query.get("tenantId")?.trim() ?? "";
  const source = query.get("source")?.trim() ?? "";
  const externalId = query.get("externalId")?.trim() ?? "";
  const revisionText = query.get("revision")?.trim() ?? "";
  const semanticHash = query.get("semanticHash")?.trim().toLowerCase() ?? "";
  if (!tenantId || !source || !externalId || !/^[1-9][0-9]*$/.test(revisionText) || !/^[a-f0-9]{64}$/.test(semanticHash)) {
    return failure(400, "invalid_query");
  }
  if (tenantId.length > 200 || source.length > 200 || externalId.length > 400) return failure(400, "invalid_query");
  const revision = Number(revisionText);
  if (!Number.isSafeInteger(revision)) return failure(400, "invalid_query");

  const { siteId } = await params;
  const result = await readIngestEvidence(await db(), { tenantId, siteId, source, externalId, revision, semanticHash });
  if (result.state === "not-found") return failure(404, "evidence_not_found");
  if (result.state === "payload-unavailable") return failure(502, "evidence_payload_unavailable");
  return json({ evidence: result.evidence, citation: result.citation, payload: result.payload });
}
