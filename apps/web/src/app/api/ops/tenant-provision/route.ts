/**
 * Operator only: run or undo tenant provisioning now.
 *
 *   POST /api/ops/tenant-provision   { "customerId": "…" }   (or ?customerId=…)
 *     Creates any missing provisioning rows (CrawlSEO project, one site step per ready site)
 *     and runs every step that is not done now, returning the recorded steps and reasons.
 *     With ?dryRun=1 (or body {"dryRun":true}) nothing is written and no external call is
 *     made: returns the steps that would be adopted or run for the customer.
 *
 *   DELETE /api/ops/tenant-provision { "customerId": "…" }   (or ?customerId=…)
 *     Deprovisions the tenant: CrawlSEO tenant retired, mappings/credentials/provisioning rows
 *     removed, sites deleted through the existing deletion path. Refused while a subscription
 *     is active (409).
 *
 *   DELETE /api/ops/tenant-provision?customerId=…&deleteCustomer=1
 *     Dry-run by default: per-table counts of every customer-scoped D1 row, the Clerk
 *     organization id and the Editorial post count, with no destructive call.
 *     Add `apply=1` (or body {"apply":true}) to run deprovision + deleteCustomer: retire
 *     CrawlSEO, delete all D1 rows and the Clerk organization.
 *
 *   GET /api/ops/tenant-provision?customerId=…   recorded steps only, no external call.
 *   GET /api/ops/tenant-provision?all=1          read-only fleet view: every active customer's
 *                                                adopted/missing project and site steps.
 *
 * Authorization: Bearer <OPS_TOKEN>.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { same } from "@/lib/autopilot-lane";
import {
  DeprovisionFailed,
  DeprovisionRefused,
  EditorialDeleteRefused,
  deleteCustomer,
  deleteEditorialTenants,
  deprovisionTenant,
  ensureTenantProvisioned,
  listTenantProvisioningFleet,
  planTenantProvisioning,
  readTenantProvisioning,
} from "@/lib/tenant-provisioning";

function forbidden(token: string, expected: string): boolean {
  return !token || !same(token, expected);
}

/** Error text safe to return: no bearer tokens, credential-shaped strings or long opaque ids. */
function safeReason(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "failed";
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:cseo|sk|whsec|rk|pk)_[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/([?&](?:token|key|secret|password|api_key)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[redacted]")
    .slice(0, 300);
}

type DeleteFlags = { customerId: string; deleteCustomer: boolean; apply: boolean };

async function parseDeleteRequest(request: Request): Promise<DeleteFlags> {
  const query = new URL(request.url).searchParams;
  const body = (await request.json().catch(() => null)) as
    | { customerId?: unknown; deleteCustomer?: unknown; apply?: unknown }
    | null;
  const customerId =
    query.get("customerId")?.trim() ?? (typeof body?.customerId === "string" ? body.customerId.trim() : "");
  const deleteCustomerFlag =
    query.get("deleteCustomer") === "1" ||
    query.get("deleteCustomer") === "true" ||
    body?.deleteCustomer === true ||
    body?.deleteCustomer === "1";
  const apply = query.get("apply") === "1" || query.get("apply") === "true" || body?.apply === true;
  return { customerId, deleteCustomer: deleteCustomerFlag, apply };
}

export async function GET(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const query = new URL(request.url).searchParams;
  if (query.get("all") === "1" || query.get("all") === "true") {
    return Response.json(await listTenantProvisioningFleet(await db()));
  }
  const customerId = query.get("customerId")?.trim() ?? "";
  if (!customerId) return Response.json({ error: "customerId is required" }, { status: 400 });
  const steps = await readTenantProvisioning(await db(), customerId);
  return Response.json({ customerId, steps });
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const query = new URL(request.url).searchParams;
  const queryId = query.get("customerId")?.trim();
  const body = (await request.json().catch(() => null)) as { customerId?: unknown; dryRun?: unknown } | null;
  const customerId = queryId ?? (typeof body?.customerId === "string" ? body.customerId.trim() : "");
  if (!customerId) return Response.json({ error: "customerId is required" }, { status: 400 });
  const dryRun = query.get("dryRun") === "1" || query.get("dryRun") === "true" || body?.dryRun === true || body?.dryRun === "1";
  try {
    if (dryRun) {
      const plan = await planTenantProvisioning(await db(), customerId);
      if (!plan) return Response.json({ error: "not_found" }, { status: 404 });
      return Response.json({ ...plan, dryRun: true });
    }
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
  const { customerId, deleteCustomer: withDeleteCustomer, apply } = await parseDeleteRequest(request);
  if (!customerId) return Response.json({ error: "customerId is required" }, { status: 400 });
  const database = await db();
  let step = withDeleteCustomer ? "delete_customer_plan" : "deprovision";
  try {
    if (withDeleteCustomer) {
      // Dry-run by default: counts only, no CrawlSEO/Clerk/D1 deletion.
      const plan = await deleteCustomer(database, customerId, { apply: false });
      if (!apply) return Response.json(plan);
      // Editorial deletes (and its 409 active-post refusal) happen before any dashboard
      // deprovision or row deletion, so a refusal leaves the dashboard untouched.
      step = "editorial_delete";
      const editorial = await deleteEditorialTenants(database, customerId, true);
      step = "deprovision";
      const deprovision = await deprovisionTenant(database, customerId);
      // Deprovision deleted the sites/mappings/credentials; deleteCustomer then clears everything
      // else (including the customer row) and the Clerk organization.
      step = "delete_customer";
      const deletion = await deleteCustomer(database, customerId, { apply: true, siteIds: plan.sites, editorial });
      return Response.json({
        ...deletion,
        dryRun: false,
        // The plan taken before deprovision is the honest total of what this operation removes.
        counts: plan.counts,
        total: plan.total,
        sites: plan.sites,
        editorial: deletion.editorial,
        deprovision,
      });
    }
    const result = await deprovisionTenant(database, customerId);
    return Response.json(result);
  } catch (error) {
    if (error instanceof DeprovisionRefused) {
      return Response.json({ error: error.code }, { status: error.code === "active_subscription" ? 409 : 404 });
    }
    if (error instanceof EditorialDeleteRefused) {
      return Response.json(
        { error: error.code, tenant: error.tenant, detail: error.detail, activePosts: error.activePosts },
        { status: error.status === 409 ? 409 : 502 },
      );
    }
    const failedStep = error instanceof DeprovisionFailed ? error.step : step;
    const reason = safeReason(error instanceof DeprovisionFailed ? error.reason : error);
    console.error("[tenant-provision] delete", failedStep, reason);
    return Response.json({ error: "deprovision_failed", step: failedStep, reason }, { status: 500 });
  }
}
