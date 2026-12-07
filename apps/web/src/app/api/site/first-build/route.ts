/**
 * A site's first build, as a request of its own rather than a Server Action.
 *
 * The build writes every page and takes 90-150 s. Next serializes Server Actions per client, so an
 * action that long holds every other button on the page ("Start my plan", "Check again") until it
 * finishes, with no feedback. A route handler does not queue, so the chat's AutoStart posts here,
 * the page keeps polling (RefreshWhile) while it runs, and every other action stays live.
 *
 *   POST /api/site/first-build   { "customerId": "…", "siteId": "…" }
 */
import { revalidatePath } from "next/cache";

import { readSession } from "@/lib/auth";
import { canSee as canSeeCustomer } from "@/lib/session";
import { db } from "@/lib/db";
import { claimBrief, readSiteForCustomer } from "@/lib/sites";
import { answerIfUnanswered, firstBuildTurn } from "@/lib/webmaster";

export async function POST(request: Request): Promise<Response> {
  const { customerId, siteId } = (await request.json().catch(() => ({}))) as { customerId?: string; siteId?: string };
  if (!customerId || !siteId) return Response.json({ error: "customerId and siteId are required" }, { status: 400 });
  // The same check as the page's requireAccess, minus the redirect a JSON request cannot follow.
  const session = await readSession();
  if (!session || !canSeeCustomer(session, customerId)) return Response.json({ error: "Forbidden" }, { status: 403 });

  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  // claimBrief is the exclusive claim: a second request (a reload, another tab) does nothing.
  if (site?.status === "ready" && site.brief && (await claimBrief(database, site.id))) {
    try {
      await firstBuildTurn(database, site, site.brief, session.sub);
    } catch (error) {
      // firstBuildTurn answers a build that stops itself; this is for one that could not even
      // start, so it writes only if the brief is still unanswered.
      console.error("[webmaster] first build failed", error);
      await answerIfUnanswered(database, site.id, "I couldn't finish building your pages. Your site is up with the sample pages; tell me about your business here and I'll pick it up.");
    }
    revalidatePath(`/c/${customerId}/site/${siteId}`);
    revalidatePath(`/c/${customerId}/site/${siteId}/edit`);
    return Response.json({ built: true });
  }
  return Response.json({ built: false });
}
