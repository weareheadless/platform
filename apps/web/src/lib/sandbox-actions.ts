"use server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readProposal } from "@/lib/code-proposals";
import { readPending } from "@/lib/site-pending";
import { linkedReview, restoreReviewContent, type SiteReview } from "@/lib/site-reviews";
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
 * A prepared revision is the site's source; the content it renders is the durable review record
 * frozen when the change was recorded (lib/site-reviews.ts). This action only restores that exact
 * review's stored bytes when the workspace does not already hold them — it never builds content
 * from the live site/CMS and never selects another review by identity. A legacy change with no
 * stored review restores nothing.
 */
export async function preparePreviewAction(
  customerId: string,
  siteId: string,
  reviewId?: string | null,
  changeKind?: "code" | "pending" | null,
  changeId?: string | null,
): Promise<PrepareResult> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return { error: null };
  const wanted = typeof reviewId === "string" && reviewId.trim() ? reviewId.trim() : null;
  let review: SiteReview | null = null;
  if (wanted) {
    const expected: { siteId: string; customerId: string; proposalId?: string | null; changeId?: string | null; identity?: string | null } = {
      siteId: site.id,
      customerId,
    };
    if (changeId) {
      if (changeKind === "code") {
        const proposal = await readProposal(database, changeId).catch(() => null);
        if (!proposal || proposal.site_id !== site.id || proposal.customer_id !== customerId) {
          return { error: "That review is not this change's preview, so nothing was restored." };
        }
        expected.proposalId = proposal.id;
        expected.identity = proposal.revision?.identity ?? null;
      } else {
        const change = await readPending(database, changeId).catch(() => null);
        if (!change || change.site_id !== site.id || change.customer_id !== customerId) {
          return { error: "That review is not this change's preview, so nothing was restored." };
        }
        expected.changeId = change.id;
      }
    }
    review = await linkedReview(database, wanted, expected);
    if (!review) return { error: "That review is not this change's preview, so nothing was restored." };
    if (review.status === "superseded" || review.status === "failed" || !review.content_digest) {
      return { error: "This review has been replaced or could not be prepared, so there is nothing to restore." };
    }
  }
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) return { error: null };
  const identity = await prepareWorkspace(agent);
  // Nothing prepared means nothing to render: no content is restored for a revision that does not
  // exist, and the window's own state line already says the preview is not being built.
  if (!identity) return { error: null };
  if (!review) return { error: null };
  try {
    await restoreReviewContent(database, site, review);
    return { error: null };
  } catch (error) {
    console.error(`[preview] ${site.id} could not restore revision ${identity}'s content`, error);
    return {
      error:
        "Your change was prepared, but the content it should show could not be restored, so this review is not drawing it. Try again in a moment.",
    };
  }
}
