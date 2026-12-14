/**
 * The one change a site is holding, chosen once.
 *
 * A site can have a source change (a proposal carrying a prepared revision, or its sketch) and a
 * content change (calls held for the owner) waiting at the same time. They live in different
 * tables and mean different things, but the owner has one window and one press: the window draws
 * whichever review is the site's, and the press publishes that exact one. Reading them separately
 * let the frame draw one change while the button published another — or a change belonging to a
 * different site under the same customer.
 *
 * So this module is the only place that chooses. It is scoped by site, and the workspace and the
 * publish action both read the same answer; a stale tab's press is refused because the record it
 * names is no longer what this module returns.
 */
import type { D1Database } from "./d1";

import type { CodeProposal } from "./code-proposals";
import { latestProposalForSite, releaseBranch } from "./code-proposals";
import type { PendingChange } from "./site-pending";
import { latestPending, pendingSketch } from "./site-pending";
import { latestStoredReview } from "./site-reviews";

export type SiteReview =
  | {
      kind: "code";
      id: string;
      created_at: string;
      /** One line in the owner's words: what the change does. */
      message: string;
      proposal: CodeProposal;
      /** Whether the window can draw it: a prepared revision, or at least its sketch. */
      drawable: boolean;
    }
  | {
      kind: "pending";
      id: string;
      created_at: string;
      message: string;
      change: PendingChange;
      /** Whether the window can draw it: the sketch of the words it substitutes. */
      drawable: boolean;
    };

/**
 * What the single press beside the window does, for the review the window is drawing.
 *
 * A prepared source revision that has not been committed can be staged; one that has can be
 * published; a content change that is still open is approved. Nothing is offered for a source
 * change with no revision to commit, because there is nothing a press could publish.
 */
export type ReviewPress =
  | { kind: "publish"; id: string; short: string; reviewId: string | null }
  | { kind: "stage"; id: string; short: string; reviewId: string | null }
  | { kind: "approve"; id: string; reviewId: string | null };

/** The review the site is holding right now: the newest change, whichever table it lives in. */
export async function latestReview(database: D1Database, siteId: string): Promise<SiteReview | null> {
  const [proposal, change] = await Promise.all([
    latestProposalForSite(database, siteId).catch(() => null),
    latestPending(database, siteId).catch(() => null),
  ]);
  const reviews: SiteReview[] = [];
  if (proposal) {
    reviews.push({
      kind: "code",
      id: proposal.id,
      created_at: proposal.created_at,
      message: proposal.message,
      proposal,
      drawable: Boolean(proposal.revision || proposal.preview),
    });
  }
  if (change) {
    reviews.push({
      kind: "pending",
      id: change.id,
      created_at: change.created_at,
      message: change.message,
      change,
      drawable: Boolean(pendingSketch(change)),
    });
  }
  /* Newest wins. Two records written in the same millisecond are not a real order; the tie is
     broken the same way every time so the window and the press can still agree. */
  reviews.sort((a, b) => b.created_at.localeCompare(a.created_at) || (a.kind === "pending" ? -1 : 1));
  return reviews[0] ?? null;
}

/** What the one press does for this review, bound to the exact stored review when one exists. */
export function reviewPress(review: SiteReview | null, reviewId: string | null = null): ReviewPress | null {
  if (!review) return null;
  if (review.kind === "pending") {
    return review.change.status === "pending" ? { kind: "approve", id: review.id, reviewId } : null;
  }
  const identity = review.proposal.revision?.identity;
  if (review.proposal.status !== "proposed" || !identity) return null;
  const short = identity.replace(/^rev-/, "").slice(0, 8);
  return releaseBranch(review.proposal)
    ? { kind: "publish", id: review.id, short, reviewId }
    : { kind: "stage", id: review.id, short, reviewId };
}

/**
 * Whether the record an action was told to publish is still the site's review.
 *
 * A page rendered before a newer change arrived keeps working buttons; pressing one must not
 * publish the change the owner is no longer looking at. The action checks this on the server,
 * against the same choice the window made, and names what is wrong in a sentence.
 */
export async function isCurrentReview(
  database: D1Database,
  siteId: string,
  wanted: { kind: SiteReview["kind"]; id: string },
): Promise<boolean> {
  const review = await latestReview(database, siteId);
  if (review && review.kind === wanted.kind && review.id === wanted.id) return true;
  /* A mixed edit links one pending change and one code proposal in ONE review. Either half's
     page may carry the press, so as long as the newest stored review links this record and the
     site's current change is one of those two halves, the press is for this review. */
  const stored = await latestStoredReview(database, siteId);
  if (!stored || stored.status === "superseded" || stored.status === "failed" || !stored.proposal_id || !stored.change_id) return false;
  const linked = wanted.kind === "pending" ? stored.change_id === wanted.id : stored.proposal_id === wanted.id;
  if (!linked) return false;
  if (!review) return true;
  return (
    (review.kind === "pending" && review.id === stored.change_id) ||
    (review.kind === "code" && review.id === stored.proposal_id)
  );
}
