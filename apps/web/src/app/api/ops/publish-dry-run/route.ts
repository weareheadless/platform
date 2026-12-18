/**
 * Operator only: issue a single dry-run container publish grant for one tenant's commit.
 *
 *   POST /api/ops/publish-dry-run   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId": "…", "commit": "<full 40/64-hex sha>" }
 *
 * This route can only ever issue a `dryRun` grant: the body has no dry-run switch, and any other
 * field (including `dryRun`) is refused. The tenant's container runs the same clean checkout,
 * install and build and `wix preview --json` through the gateway; the gateway refuses every
 * release route and every push under a dry-run grant. The outcome is recorded on the grant row
 * (including `previewUrl`) by the sandbox's result report, exactly as for an owner's publish.
 */
import { same } from "@/lib/autopilot-lane";
import { requestContainerPublish } from "@/lib/container-publish";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import {
  isContainerPublishSite,
  isWixWorkspaceSite,
  readWixAppId,
  readWorkerSiteConfig,
  siteHosting,
  workerConfigProblem,
} from "@/lib/publish-grants";
import { readSite } from "@/lib/sites";

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return failure(400, "invalid_json");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return failure(400, "invalid_request");
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "customerId" && key !== "commit") return failure(400, "unexpected_field");
  }
  const customerId = typeof record.customerId === "string" ? record.customerId.trim() : "";
  if (!customerId || customerId.length > 128) return failure(400, "customerId_required");
  const commit = typeof record.commit === "string" ? record.commit.trim() : "";
  if (!COMMIT.test(commit)) return failure(400, "invalid_commit");

  const database = await db();
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) return failure(404, "no_such_customer");
  const site = await readSite(database, customerId);
  if (!site) return failure(404, "no_such_site");
  if (!(await isContainerPublishSite(database, site))) {
    return failure(409, "not_a_workspace_site");
  }
  if (await isWixWorkspaceSite(database, site)) {
    const appId = await readWixAppId(database, site.id);
    if (!appId) return failure(409, "wix_app_not_configured");
  }
  if (siteHosting(site) === "worker") {
    const problem = workerConfigProblem(await readWorkerSiteConfig(database, site.id));
    if (problem) return failure(409, "worker_not_configured");
  }

  const submit = await requestContainerPublish(database, site, {
    commit,
    dryRun: true,
    createdBy: "ops",
  });
  return Response.json(
    {
      accepted: submit.accepted,
      grantId: submit.grantId,
      customerId,
      siteId: site.id,
      commit: submit.commit,
      dryRun: true,
      detail: submit.detail,
    },
    { status: submit.accepted ? 202 : 502, headers: { "cache-control": "no-store" } },
  );
}
