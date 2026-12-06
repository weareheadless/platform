/**
 * POST /api/hub/events — the engine's notification that a form submission is stored.
 *
 * The body carries only two ids. The handler reads the submission back from that site's own API
 * with the platform token, so a forged call can only make a real stored message be read again,
 * and `hub_runs` makes the delivery idempotent per (site, submission).
 */
import { NextResponse } from "next/server";

import { handleHubEvent, parseHubEvent } from "@/lib/hub/events";

export async function POST(request: Request): Promise<Response> {
  let event;
  try {
    event = parseHubEvent(await request.json());
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "invalid event" }, { status: 400 });
  }
  try {
    const result = await handleHubEvent(event);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  } catch (error) {
    console.error("[hub/events]", error);
    return NextResponse.json({ error: "the event could not be handled" }, { status: 500 });
  }
}
