import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { authorizedIngest } from "@/lib/ingest-auth";
import {
  claimNewsletterActions,
  NewsletterActionResult,
  recordNewsletterActionResult,
} from "@/lib/newsletter-actions";

/**
 * The collector's private lane for newsletter picks, authenticated with the collector's own
 * INGEST_TOKEN like /api/ingest/items and /api/ingest/runs. It is not a public endpoint.
 *
 * GET claims the pending picks for the portal the collector is configured for; POST records the
 * readback after HubSpot applied one. The command row is the durable id: a double press or a
 * retried pull reaches the same row and never applies a second effect.
 */
export async function GET(request: Request): Promise<Response> {
  if (!(await authorizedIngest(request, await setting("INGEST_TOKEN")))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const portal = new URL(request.url).searchParams.get("portal")?.trim() ?? "";
  if (!portal) return NextResponse.json({ error: "portal is required" }, { status: 400 });
  const actions = await claimNewsletterActions(await db(), portal);
  return NextResponse.json({
    actions: actions.map((action) => ({
      id: action.id,
      customerId: action.customerId,
      siteId: action.siteId,
      groupKey: action.groupKey,
      portal: action.portal,
      chosenItemId: action.itemId,
      chosenExternalId: action.chosenExternalId,
      chosenExpectedUpdatedAt: action.chosenExpectedUpdatedAt,
      otherItemId: action.otherItemId,
      otherExternalId: action.otherExternalId,
      otherExpectedUpdatedAt: action.otherExpectedUpdatedAt,
      status: action.status,
    })),
  });
}

export async function POST(request: Request): Promise<Response> {
  if (!(await authorizedIngest(request, await setting("INGEST_TOKEN")))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: NewsletterActionResult;
  try {
    body = NewsletterActionResult.parse(await request.json());
  } catch (error) {
    return NextResponse.json(
      { error: "Invalid newsletter action result", issues: error instanceof Error ? error.message.slice(0, 4000) : "unparseable" },
      { status: 400 },
    );
  }
  const outcome = await recordNewsletterActionResult(await db(), body);
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error ?? "action_not_found" }, { status: outcome.httpStatus ?? 400 });
  }
  return NextResponse.json({ ok: true, id: body.id, status: outcome.status });
}
