/**
 * Operator only: make a customer's site again from its description with today's pipeline
 * (design and creative direction picked from the brief, then the first build), as if they had
 * just signed up. The current site is kept in a snapshot first (Saved versions), and the old
 * conversation, which describes the old site, is cleared.
 *
 *   POST /api/ops/rebuild  { "customerId": "…" }   Authorization: Bearer <OPS_TOKEN>
 *
 * Awaits the whole thing (2-3 minutes) and answers with what happened.
 */
import { claimBrief, rebuildSite, readSite } from "@/lib/sites";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { takeSnapshot } from "@/lib/snapshots";
import { firstBuildTurn } from "@/lib/webmaster";

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const { customerId } = (await request.json().catch(() => ({}))) as { customerId?: string };
  if (!customerId) return Response.json({ error: "customerId is required" }, { status: 400 });

  const database = await db();
  const current = await readSite(database, customerId);
  if (!current || current.status === "creating" || !current.brief) return Response.json({ error: "no site with a description, or it is being made" }, { status: 409 });
  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  const started = Date.now();
  // A failed site has nothing to keep.
  const snapshot = current.status === "ready" ? await takeSnapshot(database, current, "Before rebuilding with a design", "weareheadless") : { snapshotId: null };
  await database.prepare("DELETE FROM chat_messages WHERE site_id = ?1").bind(current.id).run();
  const title = current.brief.match(/^Business name: (.+)$/m)?.[1]?.trim() ?? customer?.name ?? current.id;
  const site = await rebuildSite(customerId, title);
  const created = Date.now() - started;
  if (!(await claimBrief(database, site.id))) return Response.json({ error: "the first build was already claimed" }, { status: 409 });
  await firstBuildTurn(database, site, site.brief!, "weareheadless");
  const after = await readSite(database, customerId);
  return Response.json({ site: after?.url, design: after?.design, direction: after?.direction, snapshot: snapshot.snapshotId, createdMs: created, totalMs: Date.now() - started });
}
