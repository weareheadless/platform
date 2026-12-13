"use server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { ensureReviewContent } from "@/lib/review-content";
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

/**
 * What the window has to say when the preview it asked for could not be frozen.
 *
 * A prepared revision with no content, or with another review's content, is not this change: the
 * caller is told in one sentence, so the window can stop drawing the previous review and say so.
 */
export type PrepareResult = { error: string | null };

/**
 * Build the preview of the change the page is showing, from the owner's own window.
 *
 * The workspace prepares a revision after every turn, but a container that was replaced since then
 * holds the same checkout without that revision's runtime. The window asks for it once, when it
 * finds exactly that: the workspace holds this change and has not built it yet. Idempotent by
 * content, so a second ask is the same revision.
 *
 * A prepared revision is the site's source; the content it renders is frozen beside it, keyed by
 * that same identity (lib/review-content.ts). The write is part of preparing, and a failed one is
 * returned rather than swallowed: the owner must see that the review cannot show this change, not
 * the previous review's content presented as this one. Asking first (`ensureReviewContent`) keeps
 * the call honest for a revision whose content is already frozen — one cheap GET, no rebuild.
 *
 * `recordWorkingCopy` freezes the revision a turn records, so this is not the only writer — but it
 * stays, because an ask can arrive for an identity the record path never saw: a container replaced
 * since the turn re-prepares the checkout on this call, and the revision it builds then (a moved
 * base, a newer preparation) has no row that recorded it. Preparing is the only moment that
 * identity exists, so the content has to be written here too.
 */
export async function preparePreviewAction(customerId: string, siteId: string): Promise<PrepareResult> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return { error: null };
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) return { error: null };
  const identity = await prepareWorkspace(agent);
  // Nothing prepared means nothing to render: no review content is written for a revision that
  // does not exist, and the window's own state line already says the preview is not being built.
  if (!identity) return { error: null };
  try {
    await ensureReviewContent(database, site, identity);
    return { error: null };
  } catch (error) {
    console.error(`[preview] ${site.id} could not freeze revision ${identity}'s content`, error);
    return {
      error:
        "Your change was prepared, but the content it should show could not be frozen, so this review is not drawing it. Try again in a moment.",
    };
  }
}
