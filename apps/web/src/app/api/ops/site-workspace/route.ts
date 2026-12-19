/**
 * Operator only: create/verify one platform site's repository and workspace row.
 *
 *   POST /api/ops/site-workspace
 *   Authorization: Bearer <OPS_TOKEN>
 *   { "siteId": "…", "dryRun": true? }
 *
 * Does the same idempotent work a new platform site gets automatically:
 * - `weareheadless/<siteId>-site` (private), copied from the platform repository's `front/`
 *   template (from the installed front's source when known, else the default branch head),
 *   recorded on `sites.code_repo`;
 * - one sealed `site_agents` row (workspace id = site id, base URL from `WORKSPACE_BASE_URL` or
 *   the platform default), preserving an existing row.
 * `dryRun` reads the site and reports what exists without calling GitHub or writing anything.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { requireSetting, setting } from "@/lib/env";
import { readSiteAgent } from "@/lib/site-agent-api";
import { SiteRepoError, ensurePlatformWorkspace, readWorkspaceSite, siteRepoName } from "@/lib/site-repo";

const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;

function forbidden(token: string, expected: string): boolean {
  return !token || !same(token, expected);
}

function hostingOf(site: { provider?: string; hosting?: string | null }): string {
  if (site.provider === "wix" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "wix";
  if (site.provider === "worker" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "worker";
  if (site.hosting === "platform" || site.hosting === "wix" || site.hosting === "worker") return site.hosting;
  return site.provider === "wix" ? "wix" : "platform";
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (key !== "siteId" && key !== "dryRun") return Response.json({ error: "unexpected_field" }, { status: 400 });
  }
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  if (!SITE_ID.test(siteId)) return Response.json({ error: "invalid_site_id" }, { status: 400 });
  const dryRun = body.dryRun === true || body.dryRun === "1";

  const database = await db();
  const site = await readWorkspaceSite(database, siteId);
  if (!site) return Response.json({ error: "no_such_site" }, { status: 404 });
  if (hostingOf(site) !== "platform") return Response.json({ error: "not_a_platform_site" }, { status: 409 });

  if (dryRun) {
    const owner = ((await setting("SITE_REPO_OWNER")) ?? "").trim() || "weareheadless";
    const agent = await readSiteAgent(database, siteId).catch(() => null);
    return Response.json({
      dryRun: true,
      siteId,
      hosting: "platform",
      repository: site.code_repo?.trim() || siteRepoName(siteId, owner),
      repositoryConfigured: Boolean(site.code_repo?.trim()),
      workspaceConfigured: Boolean(agent),
      platformRepoConfigured: Boolean(((await setting("GITHUB_PLATFORM_REPO")) ?? "").trim()),
    });
  }

  try {
    const result = await ensurePlatformWorkspace(database, site);
    return Response.json({ dryRun: false, ...result });
  } catch (error) {
    if (error instanceof SiteRepoError) {
      const status = error.code === "platform_repo_not_configured" || error.code === "front_template_missing" ? 409 : 502;
      return Response.json({ error: error.code }, { status });
    }
    console.error("[site-workspace]", error instanceof Error ? error.message : "failed");
    return Response.json({ error: "workspace_provision_failed" }, { status: 500 });
  }
}
