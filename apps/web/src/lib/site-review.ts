/**
 * The one change a site is holding, chosen once.
 *
 * The owner has one window and one press: the window draws the site's newest code proposal (its
 * prepared revision, or its sketch), and the press publishes that exact one. This module is the
 * only place that chooses. It is scoped by site, and the workspace and the publish action both
 * read the same answer; a stale tab's press is refused because the record it names is no longer
 * what this module returns.
 */
import type { D1Database } from "./d1";

import type { CodeProposal } from "./code-proposals";
import { latestProposalForSite, releaseBranch } from "./code-proposals";

export type SiteReview = {
  kind: "code";
  id: string;
  created_at: string;
  /** One line in the owner's words: what the change does. */
  message: string;
  proposal: CodeProposal;
  /** Whether the window can draw it: a prepared revision, or at least its sketch. */
  drawable: boolean;
};

/**
 * What the single press beside the window does, for the review the window is drawing.
 *
 * A prepared source revision that has not been committed can be staged; one that has can be
 * published. Nothing is offered for a source change with no revision to commit, because there is
 * nothing a press could publish.
 */
export type ReviewPress =
  | { kind: "publish"; id: string; short: string; reviewId: string | null }
  | { kind: "stage"; id: string; short: string; reviewId: string | null };

/** The review the site is holding right now: its newest code proposal. */
export async function latestReview(database: D1Database, siteId: string): Promise<SiteReview | null> {
  const proposal = await latestProposalForSite(database, siteId).catch(() => null);
  if (!proposal) return null;
  return {
    kind: "code",
    id: proposal.id,
    created_at: proposal.created_at,
    message: proposal.message,
    proposal,
    drawable: Boolean(proposal.revision || proposal.preview),
  };
}

/** What the one press does for this review, bound to the exact stored review when one exists. */
export function reviewPress(review: SiteReview | null, reviewId: string | null = null): ReviewPress | null {
  if (!review) return null;
  const identity = review.proposal.revision?.identity;
  if (review.proposal.status !== "proposed" || !identity) return null;
  const short = identity.replace(/^rev-/, "").slice(0, 8);
  return releaseBranch(review.proposal)
    ? { kind: "publish", id: review.id, short, reviewId }
    : { kind: "stage", id: review.id, short, reviewId };
}

/**
 * Whether the proposal an action was told to publish is still the site's review.
 *
 * A page rendered before a newer change arrived keeps working buttons; pressing one must not
 * publish the change the owner is no longer looking at. The action checks this on the server,
 * against the same choice the window made.
 */
export async function isCurrentReview(
  database: D1Database,
  siteId: string,
  wanted: { kind: SiteReview["kind"]; id: string },
): Promise<boolean> {
  const proposal = await latestProposalForSite(database, siteId).catch(() => null);
  return Boolean(proposal && proposal.id === wanted.id);
}
