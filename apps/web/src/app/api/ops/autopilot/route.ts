/**
 * The autopilot lane over HTTP: the timer calls it, and ops can call it by hand.
 *
 *   POST /api/ops/autopilot   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId"?: "…", "opportunityId"?: "…", "dryRun"?: true, "verifyInstruction"?: "…" }
 *
 * The lane itself is `lib/autopilot-lane.ts`; this file is the token check and the JSON. A
 * `verifyInstruction` runs the second look on its own against the account's site, and writes
 * nothing: an operator can ask "does this instruction hold up?" without a turn.
 */
import { fleet, runLocked, same, summary, type Outcome } from "@/lib/autopilot-lane";
import { readSiteContext } from "@/lib/crawlseo";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { verifyChange } from "@/lib/idea-implement";
import { readSite } from "@/lib/sites";
import { readBindings } from "@/lib/views";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

/** How many customers one fleet call looks at before it gives up and asks the timer again. */
const FLEET_LOOK = 12;

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => ({}))) as {
    customerId?: string;
    opportunityId?: string;
    dryRun?: boolean;
    /** Ask the second look a question without writing anything: does this instruction hold up? */
    verifyInstruction?: string;
  };
  const dryRun = body.dryRun === true;

  // The second look on its own. Read-only: it never sends a message or changes a page.
  if (body.verifyInstruction && body.customerId) {
    const database = await db();
    const bindings = await readBindings(database, body.customerId);
    const contextSiteId = (await readCrawlseoRefs(database, body.customerId)).site(null) ?? undefined;
    const site = await readSite(database, body.customerId);
    if (!site) return Response.json({ error: "this account has no site" }, { status: 404 });
    const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(body.customerId));
    const context = contextSiteId ? await readSiteContext(contextSiteId).catch(() => null) : null;
    try {
      const verification = await verifyChange({
        database,
        site,
        businessName: customer?.name ?? site.name ?? site.id,
        context,
        instruction: body.verifyInstruction,
      });
      return Response.json({ site: site.url, ...verification });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
    }
  }

  if (body.customerId) {
    const outcome = await runLocked(body.customerId, body.opportunityId, dryRun);
    return Response.json(outcome, { status: outcome.state === "error" ? 502 : 200 });
  }

  const database = await db();
  const customers = await fleet(database, FLEET_LOOK);
  const looked: Outcome[] = [];
  for (const customerId of customers) {
    const outcome = await runLocked(customerId, body.opportunityId, dryRun);
    // A customer another run is already working on is skipped, not waited for: the timer calls again.
    if (outcome.state === "busy") continue;
    // A customer with nothing to implement is not the end of the walk: the next one may have work.
    if (["implemented", "corrected", "unresolved", "turn-failed", "error"].includes(outcome.state)) {
      return Response.json({ ...outcome, lookedAt: looked.length + 1, customers: customers.length }, { status: outcome.state === "error" ? 502 : 200 });
    }
    if (outcome.decisions?.length) looked.push(outcome);
  }
  return Response.json(
    { state: summary(looked), customers: customers.length, lookedAt: customers.length, outcomes: looked },
    { status: 200 },
  );
}
