/**
 * Operator only: run or undo tenant provisioning now.
 *
 *   POST /api/ops/tenant-provision   { "customerId": "…" }   (or ?customerId=…)
 *     Creates any missing provisioning rows (CrawlSEO project, one site step per ready site)
 *     and runs every step that is not done now, returning the recorded steps and reasons.
 *
 *   DELETE /api/ops/tenant-provision { "customerId": "…" }   (or ?customerId=…)
 *     Deprovisions the tenant: CrawlSEO tenant retired, mappings/credentials/provisioning rows
 *     removed, sites deleted through the existing deletion path. Refused while a subscription
 *     is active (409).
 *
 *   GET /api/ops/tenant-provision?customerId=…   recorded steps only, no external call.
 *
 * Authorization: Bearer <OPS_TOKEN>.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { same } from "@/lib/autopilot-lane";
import { DeprovisionRefused, deprovisionTenant, ensureTenantProvisioned, readTenantProvisioning } from "@/lib/tenant-provisioning";

function forbidden(token: string, expected: string): boolean {
  return !token || !same(token, expected);
}

async function customerIdFrom(request: Request): Promise<string> {
  const query = new URL(request.url).searchParams.get("customerId");
  if (query) return query.trim();
  const body = (await request.json().catch(() => null)) as { customerId?: unknown } | null;
  return typeof body?.customerId === "string" ? body.customerId.trim() : "";
}

export async function GET(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const customerId = new URL(request.url).searchParams.get("customerId")?.trim() ?? "";
  if (!customerId) return Response.json({ error: "customerId is required" }, { status: 400 });
  const steps = await readTenantProvisioning(await db(), customerId);
  return Response.json({ customerId, steps });
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const customerId = await customerIdFrom(request);
  if (!customerId) return Response.json({ error: "customerId is required" }, { status: 400 });
  try {
    const steps = await ensureTenantProvisioned(await db(), customerId);
    return Response.json({ customerId, steps });
  } catch (error) {
    const message = error instanceof Error ? error.message : "provisioning failed";
    if (message === "that customer was not found") return Response.json({ error: "not_found" }, { status: 404 });
    console.error("[tenant-provision]", message);
    return Response.json({ error: "provision_failed", detail: message.slice(0, 300) }, { status: 500 });
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const customerId = await customerIdFrom(request);
  if (!customerId) return Response.json({ error: "customerId is required" }, { status: 400 });
  try {
    const result = await deprovisionTenant(await db(), customerId);
    return Response.json(result);
  } catch (error) {
    if (error instanceof DeprovisionRefused) {
      return Response.json({ error: error.code }, { status: error.code === "active_subscription" ? 409 : 404 });
    }
    console.error("[tenant-provision] deprovision", error instanceof Error ? error.message : "failed");
    return Response.json({ error: "deprovision_failed" }, { status: 500 });
  }
}
