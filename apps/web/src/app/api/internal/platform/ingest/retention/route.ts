/**
 * Dry-run counts for the ingestion retention sweep (docs/INGESTION-API.md §9).
 *
 *   GET /api/internal/platform/ingest/retention
 *   Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>
 *
 * Reports what the hourly purge would select right now — accepted evidence and media
 * provenance for sites deleted more than 90 days ago, failed batches older than 90 days,
 * batch bodies/items older than 13 months, and site-bucket intake objects older than 14 days —
 * without deleting anything. Internal app bearer only; the actual purge runs on the scheduled
 * Worker tick, never from this route.
 */
import * as env from "@/lib/env";
import { db } from "@/lib/db";
import { sweepIngestIntake } from "@/lib/ingest/runner";
import { sweepIngestRetention } from "@/lib/ingest/retention";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = {
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
} as const;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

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

async function bearerMatches(given: string, expected: string): Promise<boolean> {
  const a = await digest(given);
  const b = await digest(expected);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

export async function GET(request: Request): Promise<Response> {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!bearer) return json({ error: "unauthorized" }, 401);
  const expected = await readSetting("PLATFORM_INTERNAL_TOKEN");
  if (!expected) return json({ error: "platform_token_not_configured" }, 500);
  if (!(await bearerMatches(bearer, expected))) return json({ error: "forbidden" }, 403);

  const now = Date.now();
  const database = await db();
  const retention = await sweepIngestRetention(database, { now: () => now, dryRun: true });
  const intake = await sweepIngestIntake(database, { now: () => now, dryRun: true });
  return json({
    dryRun: true,
    at: new Date(now).toISOString(),
    retention,
    intake: { sites: intake.sites, candidates: intake.candidates, failures: intake.failures },
  });
}
