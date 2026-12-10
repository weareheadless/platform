/**
 * Operator only: point one site's chat at its own workspace.
 *
 *   POST /api/ops/site-agent
 *   Authorization: Bearer <OPS_TOKEN>
 *   { "siteId": "…", "baseUrl": "https://api.helloada.app/v1/workspace", "token": "…" }
 *
 *   GET  /api/ops/site-agent?siteId=…      what the site is pointed at (token masked)
 *   DELETE /api/ops/site-agent?siteId=…    back to the worker's own turn
 *
 * With `message`, it also sends one and returns the message id: the same path the owner's
 * composer takes (store the message, enqueue the turn), so an operator can watch the workspace
 * answer without borrowing a browser.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { same } from "@/lib/autopilot-lane";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { forgetSiteAgent, readSiteAgent, saveSiteAgent } from "@/lib/site-agent-api";
import { readSiteById } from "@/lib/sites";

function forbidden(token: string, expected: string): boolean {
  return !token || !same(token, expected);
}

export async function GET(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const siteId = new URL(request.url).searchParams.get("siteId") ?? "";
  const agent = await readSiteAgent(await db(), siteId);
  if (!agent) return Response.json({ siteId, agent: null });
  return Response.json({
    siteId,
    agent: { baseUrl: agent.baseUrl, token: `${agent.token.slice(0, 6)}…`, conversationId: agent.conversationId },
  });
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const body = (await request.json().catch(() => ({}))) as { siteId?: string; baseUrl?: string; token?: string; message?: string };
  const siteId = String(body.siteId ?? "").trim();
  if (!siteId) return Response.json({ error: "siteId is required" }, { status: 400 });
  const database = await db();
  const site = await readSiteById(database, siteId);
  if (!site) return Response.json({ error: "no such site" }, { status: 404 });

  if (body.baseUrl && body.token) {
    const baseUrl = String(body.baseUrl).trim().replace(/\/+$/, "");
    if (!/^https?:\/\//.test(baseUrl)) return Response.json({ error: "baseUrl must be an absolute URL" }, { status: 400 });
    const existing = await readSiteAgent(database, siteId);
    await saveSiteAgent(database, { siteId, baseUrl, token: String(body.token).trim(), conversationId: existing?.conversationId ?? null });
  }

  const message = String(body.message ?? "").trim();
  if (!message) {
    const agent = await readSiteAgent(database, siteId);
    return Response.json({ siteId, agent: agent ? { baseUrl: agent.baseUrl } : null });
  }

  const messageId = crypto.randomUUID();
  await database
    .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at) VALUES (?1, ?2, 'user', ?3, NULL, 'weareheadless', ?4)")
    .bind(messageId, siteId, message.slice(0, 8000), new Date().toISOString())
    .run();
  const queued = await enqueueSiteJob({ kind: "chat-turn", siteId, author: "weareheadless", messageId });
  return Response.json({ siteId, messageId, queued });
}

export async function DELETE(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (forbidden(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const siteId = new URL(request.url).searchParams.get("siteId") ?? "";
  await forgetSiteAgent(await db(), siteId);
  return Response.json({ siteId, agent: null });
}
