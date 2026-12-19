/**
 * Record the service credential CrawlSEO issued for one tenant's project.
 *
 *   POST /api/ops/project-credential   Authorization: Bearer <OPS_TOKEN>
 *   { "projectId": "…", "workspaceId": "…", "token": "cseo_…", "scopes": ["document:read","document:write"], "note"?: "…" }
 *
 * CrawlSEO stores only a hash of the token, so it exists in plaintext once — at issuance — and this
 * is the one place it is written down. That makes this an operator step by design: a token cannot
 * be recovered later, only re-issued, so a missing row means "never issued", not "lost".
 *
 * The token is never returned, not even on the GET that asks whether a tenant has one.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { readProjectCredential, recordProjectCredential } from "@/lib/project-credentials";
import { same } from "@/lib/autopilot-lane";

export async function GET(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const projectId = new URL(request.url).searchParams.get("projectId");
  if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });

  const credential = await readProjectCredential(await db(), projectId);
  return Response.json(
    credential
      ? { projectId, workspaceId: credential.workspaceId, scopes: credential.scopes, issuedAt: credential.issuedAt }
      : { projectId, credential: null },
  );
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => ({}))) as {
    projectId?: string;
    workspaceId?: string;
    token?: string;
    scopes?: string[];
    note?: string;
  };
  if (!body.projectId || !body.workspaceId || !body.token) {
    return Response.json({ error: "projectId, workspaceId and token are required" }, { status: 400 });
  }
  if (!body.token.startsWith("cseo_")) {
    return Response.json({ error: "that is not a CrawlSEO service token" }, { status: 400 });
  }

  // A credential that cannot read the document it was issued for is a provisioning mistake, and it
  // is cheaper to refuse it here than to discover it on the owner's next save.
  const scopes = Array.isArray(body.scopes) ? body.scopes.filter((scope) => typeof scope === "string") : [];
  if (!scopes.includes("document:write")) {
    return Response.json({ error: "the credential needs document:write to publish the owner's context" }, { status: 400 });
  }

  await recordProjectCredential(
    await db(),
    {
      projectId: body.projectId,
      workspaceId: body.workspaceId,
      token: body.token,
      scopes,
      issuedAt: new Date().toISOString(),
    },
    body.note?.slice(0, 300) ?? null,
  );
  return Response.json({ projectId: body.projectId, recorded: true, scopes });
}
