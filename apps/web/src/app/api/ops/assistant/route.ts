/**
 * Operator only: one turn of a site's assistant, for support and for proofs.
 *
 *   POST /api/ops/assistant
 *   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId": "…", "text": "…", "siteId"?: "…" }
 *
 *   GET /api/ops/assistant?customerId=…&messageId=…[&siteId=…]
 *
 * This writes a real turn: the message, the answer, and whatever the assistant changed. It is the
 * same power the operator already has over a site (rebuild, profile sync, connect), applied to
 * the conversation — for when an owner needs help inside theirs, and for checking on the live
 * assistant without borrowing the owner's browser.
 *
 * POST stores the message and queues the same chat turn the owner's chat queues (the site's
 * workspace when it has one, otherwise the dashboard's own turn) and answers 202 with the message
 * id at once; GET with that message id reads whether it has been answered and the last three
 * messages.
 *
 * `siteId` is optional because an account may have more than one site; without it the newest one
 * is used, which is the site the dashboard's assistant talks to.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import type { D1Database } from "@/lib/d1";
import { requireSetting } from "@/lib/env";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { readSite, readSiteForCustomer } from "@/lib/sites";
import { answerIfUnanswered, pendingChatTurn, readMessages, saveOwnerMessage } from "@/lib/webmaster";

const UNAVAILABLE_APOLOGY =
  "Sorry, something went wrong on my side and I couldn't start. Nothing was changed on your site. Try again in a moment.";

async function allowed(request: Request): Promise<boolean> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  return Boolean(token) && same(token, await requireSetting("OPS_TOKEN"));
}

async function readySite(database: D1Database, customerId: string, siteId?: string) {
  const site = siteId
    ? await readSiteForCustomer(database, customerId, siteId)
    : await readSite(database, customerId);
  return site && site.status === "ready" ? site : null;
}

export async function POST(request: Request): Promise<Response> {
  if (!(await allowed(request))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => ({}))) as { customerId?: string; text?: string; siteId?: string };
  const text = body.text?.trim().slice(0, 4000) ?? "";
  if (!body.customerId || !text) return Response.json({ error: "customerId and text are required" }, { status: 400 });

  const database = await db();
  const site = await readySite(database, body.customerId, body.siteId);
  if (!site) return Response.json({ error: "no ready site for this account" }, { status: 404 });

  const messageId = await saveOwnerMessage(database, site.id, text, "weareheadless");
  try {
    await enqueueSiteJob({ kind: "chat-turn", siteId: site.id, author: "weareheadless", messageId });
  } catch (error) {
    console.error("[ops-assistant] could not queue the turn", error);
    await answerIfUnanswered(database, site.id, UNAVAILABLE_APOLOGY);
    return Response.json({ error: "could not queue the turn", siteId: site.id, messageId }, { status: 503 });
  }
  return Response.json({ siteId: site.id, messageId, queued: true }, { status: 202 });
}

export async function GET(request: Request): Promise<Response> {
  if (!(await allowed(request))) return new Response("Forbidden", { status: 403 });

  const url = new URL(request.url);
  const customerId = url.searchParams.get("customerId");
  const messageId = url.searchParams.get("messageId");
  const siteId = url.searchParams.get("siteId") ?? undefined;
  if (!customerId || !messageId) return Response.json({ error: "customerId and messageId are required" }, { status: 400 });

  const database = await db();
  const site = await readySite(database, customerId, siteId);
  if (!site) return Response.json({ error: "no ready site for this account" }, { status: 404 });

  const [messages, profile, pending] = await Promise.all([
    readMessages(database, site.id),
    readProfile(database, customerId),
    pendingChatTurn(database, site.id, messageId),
  ]);
  return Response.json({
    siteId: site.id,
    messageId,
    answered: pending === null,
    gaps: recordGaps(profile),
    record: profile ? { name: profile.name, services: profile.services, audience: profile.audience, facts: profile.facts } : null,
    messages: messages.slice(-3).map((message) => ({
      role: message.role,
      body: message.body,
      changed: message.cards.map((card) => card.title),
    })),
  });
}
