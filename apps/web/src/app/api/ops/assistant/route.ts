/**
 * Operator only: one turn of a site's assistant, for support and for proofs.
 *
 *   POST /api/ops/assistant
 *   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId": "…", "text": "…", "siteId"?: "…" }
 *
 * This writes a real turn: the message, the answer, and whatever the assistant changed. It is the
 * same power the operator already has over a site (rebuild, profile sync, connect), applied to
 * the conversation — for when an owner needs help inside theirs, and for checking on the live
 * assistant without borrowing the owner's browser.
 *
 * `siteId` is optional because an account may have more than one site; without it the newest one
 * is used, which is the site the dashboard's assistant talks to.
 */
import { same } from "@/lib/autopilot-lane";
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import { readSite, readSiteForCustomer } from "@/lib/sites";
import { readMessages, webmasterTurn } from "@/lib/webmaster";

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => ({}))) as { customerId?: string; text?: string; siteId?: string };
  const text = body.text?.trim().slice(0, 4000) ?? "";
  if (!body.customerId || !text) return Response.json({ error: "customerId and text are required" }, { status: 400 });

  const database = await db();
  const site = body.siteId
    ? await readSiteForCustomer(database, body.customerId, body.siteId)
    : await readSite(database, body.customerId);
  if (!site || site.status !== "ready") return Response.json({ error: "no ready site for this account" }, { status: 404 });

  const started = Date.now();
  await webmasterTurn(database, site, text, "weareheadless");
  const [messages, profile] = await Promise.all([readMessages(database, site.id), readProfile(database, body.customerId)]);
  return Response.json({
    siteId: site.id,
    ms: Date.now() - started,
    gaps: recordGaps(profile),
    record: profile ? { name: profile.name, services: profile.services, audience: profile.audience, facts: profile.facts } : null,
    messages: messages.slice(-3).map((message) => ({
      role: message.role,
      body: message.body,
      changed: message.cards.map((card) => card.title),
    })),
  });
}
