/**
 * Operator only: every live CrawlSEO platform project into its customer's own workspace.
 *
 *   POST /api/ops/crawlseo-workspaces            dry run: what CrawlSEO would move
 *   POST /api/ops/crawlseo-workspaces?apply=1    move, then store each moved project's new
 *                                                workspace id with its project credential
 *
 * One fleet call (CrawlSEO `POST /api/internal/platform/workspaces`), no tenant list. A repeat
 * moves nothing. The token itself is unchanged; only the stored workspace id follows the project.
 *
 * Authorization: Bearer <OPS_TOKEN>.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { same } from "@/lib/autopilot-lane";
import { separateCrawlseoWorkspaces } from "@/lib/crawlseo";
import { refreshCredentialWorkspace } from "@/lib/project-credentials";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const apply = new URL(request.url).searchParams.get("apply") === "1";
  let result: Awaited<ReturnType<typeof separateCrawlseoWorkspaces>>;
  try {
    result = await separateCrawlseoWorkspaces(apply);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message.slice(0, 300) : "CrawlSEO call failed" }, { status: 502 });
  }
  const database = await db();
  const items = [];
  for (const item of result.items ?? []) {
    const credentialUpdated =
      apply && item.workspaceId ? await refreshCredentialWorkspace(database, item.projectId, item.workspaceId) : false;
    items.push({ ...item, credentialUpdated });
  }
  return Response.json({ apply, items, errors: result.errors ?? [] });
}
