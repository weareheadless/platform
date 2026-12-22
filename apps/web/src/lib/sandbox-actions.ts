"use server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { prepareWorkspace, readSiteAgent, wakeSandbox } from "@/lib/site-agent-api";
import { readSiteForCustomer } from "@/lib/sites";

/**
 * Start the site's workspace from the owner's chat.
 *
 * The browser never holds the workspace's address or its token: this runs on the server, resolves
 * the workspace row for a site the caller can actually see, and asks it to come up. The result is
 * ignored on purpose — `/wake` may not exist yet, and the chat works without it.
 */
export async function wakeSandboxAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (agent) await wakeSandbox(agent);
}

/** What the window reports after asking the workspace to prepare its revision. */
export type PrepareResult = { error: string | null };

/**
 * Build the preview of the change the page is showing, from the owner's own window.
 *
 * The workspace prepares a revision after every turn, but a container that was replaced since then
 * holds the same checkout without that revision's runtime. The window asks for it once, when it
 * finds exactly that: the workspace holds this change and has not built it yet. Idempotent by
 * content, so a second ask is the same revision.
 *
 * A preview renders the site's own source against the site's live EmDash content route; no
 * content is staged, held, frozen or restored for it.
 */
export async function preparePreviewAction(customerId: string, siteId: string): Promise<PrepareResult> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return { error: null };
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) return { error: null };
  await prepareWorkspace(agent).catch((error) => {
    console.error(`[preview] ${site.id} could not prepare its revision`, error);
  });
  return { error: null };
}
