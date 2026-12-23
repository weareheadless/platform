/**
 * Operator only: make the next press on the change currently waiting on a site, through the same
 * press the owner's button runs.
 *
 *   POST /api/ops/site-publish   { "customerId": "…", "siteId": "…" }
 *     Reads the waiting change the way the editor window does (`latestReview`), finds and wakes
 *     the site's workspace (`readSiteAgent`, `wakeSandbox`, `readSandbox`), then names the stored
 *     review it is showing (`currentReviewForChange`) and lets `reviewPress` decide whether that
 *     is the stage press or the publish press. The press runs `stageChange` or `publishChange`
 *     with author `weareheadless`, so it writes the same chat notes and asks for the same build.
 *     When no change is waiting but the site's latest publish operation failed with retryable
 *     unfinished steps (and no newer release succeeded), it wakes the workspace and runs the
 *     explicit retry (`retryPublish`) with author `weareheadless`.
 *     Answers 200 `{ step: "waking", state }` while the workspace is starting, `{ step: "staged",
 *     proposalId, revision }` after a stage, `{ step: "preparing", reviewId }` while the stored
 *     review is still preparing, `{ step: "publishing", proposalId, reviewId, operationId }` once
 *     the publish is queued, `{ step: "retrying", operationId }` once a retry is queued, and
 *     `{ step: "nothing-waiting" }` when there is neither a change nor a retryable failure; 409
 *     `{ error }` when the site has no workspace or the press refuses.
 *     A caller keeps repeating the call until it answers `publishing` or `retrying`, then `nothing-waiting`.
 *
 * Authorization: Bearer <OPS_TOKEN>.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { readSandbox, readSiteAgent, wakeSandbox } from "@/lib/site-agent-api";
import { latestRelease } from "@/lib/site-release";
import { latestReview, reviewPress } from "@/lib/site-review";
import { currentReviewForChange } from "@/lib/site-reviews";
import { publishChange, retryPublish, retryableFailedPublish, stageChange } from "@/lib/site-press";
import { readSiteForCustomer } from "@/lib/sites";

export const dynamic = "force-dynamic";

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => null)) as { customerId?: unknown; siteId?: unknown } | null;
  const customerId = typeof body?.customerId === "string" ? body.customerId.trim() : "";
  const siteId = typeof body?.siteId === "string" ? body.siteId.trim() : "";
  if (!customerId || !siteId) return Response.json({ error: "customerId and siteId are required" }, { status: 400 });

  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return Response.json({ error: "not_found" }, { status: 404 });

  /* The editor window hides a change whose release already succeeded, whatever its row says, and
     a stored review a newer freeze superseded is not the site's current review. */
  const latest = await latestReview(database, site.id);
  const live = site.code_repo ? await latestRelease(database, site.id).catch(() => null) : null;
  const chosen =
    latest && !(latest.kind === "code" && live?.state === "succeeded" && live.proposalId === latest.id)
      ? latest
      : null;
  /* The owner's window wakes the workspace before the press is offered. Do the same before
     pressing (or retrying a failed publish), with the same functions the window uses. */
  const wakeWorkspace = async (): Promise<Response | null> => {
    const agent = await readSiteAgent(database, site.id).catch(() => null);
    if (!agent) return Response.json({ error: "the site has no workspace" }, { status: 409 });
    await wakeSandbox(agent);
    const sandbox = await readSandbox(agent).catch(() => null);
    if (sandbox && (sandbox.state === "absent" || sandbox.state === "starting" || sandbox.state === "failed")) {
      return Response.json({ step: "waking", state: sandbox.state });
    }
    return null;
  };

  if (!chosen) {
    const retryable = await retryableFailedPublish(database, site.id);
    if (!retryable) return Response.json({ step: "nothing-waiting" });
    const asleep = await wakeWorkspace();
    if (asleep) return asleep;
    const retried = await retryPublish(database, site, retryable.proposalId, retryable.reviewId, "weareheadless");
    if ("refused" in retried) return Response.json({ error: retried.refused }, { status: 409 });
    return Response.json({ step: "retrying", operationId: retried.operationId });
  }

  const asleep = await wakeWorkspace();
  if (asleep) return asleep;
  const identity = chosen.proposal.revision?.identity ?? null;

  const stored = await currentReviewForChange(database, site.id, { proposalId: chosen.id, identity }).catch(() => null);
  if (stored?.status === "superseded") return Response.json({ step: "nothing-waiting" });
  const reviewId = stored?.status === "ready" ? stored.id : null;
  const press = reviewPress(chosen, reviewId);
  if (!press) return Response.json({ step: "nothing-waiting" });

  if (press.kind === "stage") {
    const result = await stageChange(database, site, press.id, press.reviewId, "weareheadless");
    if ("refused" in result) return Response.json({ error: result.refused }, { status: 409 });
    return Response.json({ step: "staged", proposalId: result.proposalId, revision: result.revision });
  }

  if (stored?.status === "preparing") return Response.json({ step: "preparing", reviewId: stored.id });
  const result = await publishChange(database, site, press.id, press.reviewId, "weareheadless");
  if ("refused" in result) return Response.json({ error: result.refused }, { status: 409 });
  return Response.json({
    step: "publishing",
    proposalId: result.proposalId,
    reviewId: result.reviewId,
    operationId: result.operationId,
  });
}
