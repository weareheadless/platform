/**
 * Operator only: switch a platform site's own domain from its legacy Worker onto the platform
 * (wh-dispatch), or roll it back from the recorded state.
 *
 *   POST /api/ops/site-domain-switch      Authorization: Bearer <OPS_TOKEN>
 *   {
 *     "customerId": "…",
 *     "siteId": "…",
 *     "hostnames": ["example.com", "www.example.com"],   // switch: required
 *     "canonical": "example.com",                        // optional; defaults to hostnames[0]
 *     "legacyService": "legacy-worker-name",             // optional; inferred from the domains
 *     "mode": "switch" | "rollback",                     // or "rollback": true
 *     "dryRun": true                                     // plan only: no writes, no moves
 *   }
 *
 * Switch writes wh-hosts (host keys + canonical), records the legacy Workers Custom Domains,
 * previous KV values and site row under `ops:domain-switch:<siteId>`, re-points each Custom
 * Domain in place to wh-dispatch (PUT /workers/domains/{id}: same id, no delete/attach gap),
 * sets sites.domain/domain_status and queues the CrawlSEO site step.
 * When no Workers Custom Domains exist and no legacyService is supplied, it can attach each
 * hostname in a matching Cloudflare account zone directly to wh-dispatch.
 *
 * Rollback restores the recorded legacy custom-domain attachments in place, restores/deletes
 * the wh-hosts keys, restores the site row and queues the CrawlSEO site step again.
 */
import { db } from "@/lib/db";
import { DomainSwitchError, runSiteDomainSwitch } from "@/lib/domain-switch";
import { same } from "@/lib/autopilot-lane";
import { requireSetting } from "@/lib/env";
import { sitesCloudflare } from "@/lib/sites";

function flag(value: unknown, query: URLSearchParams, name: string): boolean {
  return value === true || value === "1" || value === "true" || query.get(name) === "1" || query.get(name) === "true";
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const query = new URL(request.url).searchParams;
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  const customerId = typeof raw.customerId === "string" ? raw.customerId.trim() : "";
  const siteId = typeof raw.siteId === "string" ? raw.siteId.trim() : "";
  if (!customerId || !siteId) return Response.json({ error: "customerId and siteId are required" }, { status: 400 });

  const rollback = raw.mode === "rollback" || flag(raw.rollback, query, "rollback");
  const dryRun = flag(raw.dryRun, query, "dryRun");
  const hostnames = raw.hostnames ?? raw.hosts;
  try {
    const result = await runSiteDomainSwitch(await db(), await sitesCloudflare(), {
      customerId,
      siteId,
      hostnames,
      canonical: raw.canonical,
      legacyService: raw.legacyService,
      rollback,
      dryRun,
      propagationMs: raw.propagationMs,
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof DomainSwitchError) {
      return Response.json({ error: error.code, detail: error.message }, { status: error.status });
    }
    console.error("[site-domain-switch]", error instanceof Error ? error.message : "failed");
    return Response.json({ error: "switch_failed", detail: (error instanceof Error ? error.message : "failed").slice(0, 300) }, { status: 500 });
  }
}
