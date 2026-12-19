/**
 * Operator only: re-seal D1 credentials under the new `site-token-key` store secret.
 *
 *   POST /api/ops/reseal-site-secrets                Authorization: Bearer <OPS_TOKEN>
 *   POST /api/ops/reseal-site-secrets?apply=1        (or body {"apply":true})
 *
 * Dry-run by default: counts rows sealed under the new key (`current`), the old classic
 * `SITE_TOKEN_KEY` (`old`), and rows neither key opens (`unreadable`), and writes nothing.
 * With apply, every readable row in `sites.mcp_token`, `site_connections.secret_sealed`,
 * `project_credentials` (both sealed rows under the old key and legacy plaintext `token` rows,
 * reported as `legacy`) and `site_agents` (sealed and legacy plaintext bearer rows) is
 * sealed/re-sealed under the new key and the response reports the
 * counts after the pass. Only counts leave the route; no sealed value, plaintext or row id is
 * returned. The rollout deletes the old classic Worker secret only after this reports
 * `oldKey: 0` and `projectCredentials.legacy: 0` plus `siteAgents.legacy: 0`.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { resealSiteSecrets } from "@/lib/sealed-secrets";

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const body = (await request.json().catch(() => null)) as { apply?: unknown } | null;
  const queryApply = new URL(request.url).searchParams.get("apply");
  const apply = body?.apply === true || queryApply === "1" || queryApply === "true";
  try {
    const report = await resealSiteSecrets(await db(), { apply });
    return Response.json(report);
  } catch (error) {
    console.error("[reseal-site-secrets]", error instanceof Error ? error.message : "failed");
    return Response.json({ error: "reseal_failed" }, { status: 500 });
  }
}
