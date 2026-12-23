/**
 * The one shape of a change the owner is shown: a code proposal and its prepared revision.
 */
import type { D1Database } from "./d1";

import { readProposal, releaseBranch } from "./code-proposals";
import type { PreviewPatch } from "./code-preview";
import type { PreviewRevision } from "./preview-revision";
import { currentReviewForChange, mixedReviewProblem, type SiteReview } from "./site-reviews";
import { releaseOfProposal } from "./site-release";
import { readSiteById, type SiteRow } from "./sites";

export type ShownChange = {
  id: string;
  kind: "code";
  customerId: string;
  /**
   * The site this change belongs to. A customer can have several sites, and the change is the one
   * authority on which of them it draws: reading "the customer's site" instead could put one
   * site's review in another site's frame.
   */
  siteId: string;
  /** One line: what the change does. */
  title: string;
  /** The sketch, when the change substitutes words that are on the page. */
  preview: PreviewPatch | null;
  /**
   * The prepared revision of the site's own source, when there is one: what the frame draws.
   * `null` for a content change, and for a source change whose revision could not be prepared —
   * in which case the sketch is the labelled approximation and nothing claims more.
   */
  revision: PreviewRevision | null;
  status: string;
  /** code: one replacement per file. */
  files: { path: string; find: string; replace: string }[];
  /** code: the pull request, or the comparison when one could not be opened. */
  url: string | null;
  pullRequest: boolean;
  /**
   * code: whether *this* revision is committed to a branch a release can build. A turn in the
   * owner's workspace edits the checkout and stops there, so its change has nothing to release yet
   * and the page must not offer a button that cannot work; a stage made for an older revision is
   * not a stage of this one, for the same reason.
   */
  staged: boolean;
  /** code: the revision identity that was staged, so a press can name exactly what it publishes. */
  stagedRevision: string | null;
  /** code: the exact staged commit and tree, when this change was committed to a branch. */
  stagedSha: string | null;
  stagedTree: string | null;
  /** Why approval must be refused as shown, or null when approval can be offered. */
  approvalProblem: string | null;
  /** Why the preview cannot be drawn at all (missing/failed/replaced), or null. */
  previewProblem: string | null;
};

export const PREPARING_PREVIEW_NOTICE = "Preparing the preview…";

export async function readChange(
  database: D1Database,
  id: string,
  /** The exact stored review this request is for, when one was named and verified by the caller. */
  review?: SiteReview | null,
): Promise<ShownChange | null> {
  const proposal = await readProposal(database, id).catch(() => null);
  if (proposal) {
    const site = await readSiteById(database, proposal.site_id).catch(() => null);
    const storedReview =
      review ??
      (await currentReviewForChange(database, proposal.site_id, {
        proposalId: proposal.id,
        identity: proposal.revision?.identity ?? null,
      }).catch(() => null));
    /* Preview gates are for a change still waiting to be published. Once the proposal is decided
       (or its release has succeeded), a missing or pruned review must not turn the finished page
       into a preview refusal: the page shows the result instead. */
    const released =
      proposal.status === "proposed" && site?.provider === "wix"
        ? (await releaseOfProposal(database, proposal.id).catch(() => null))?.state === "succeeded"
        : false;
    const awaitingPublication = proposal.status === "proposed" && !released;
    const waitingForRevision =
      awaitingPublication &&
      !(storedReview && (storedReview.status === "failed" || storedReview.status === "ready")) &&
      (proposal.revision?.state === "preparing" || storedReview?.status === "preparing");
    return {
      id: proposal.id,
      kind: "code",
      customerId: proposal.customer_id,
      siteId: proposal.site_id,
      title: proposal.message,
      preview: proposal.preview,
      revision: proposal.revision,
      status: proposal.status,
      files: proposal.files,
      url: proposal.url,
      pullRequest: proposal.pull_request,
      staged: Boolean(releaseBranch(proposal)),
      stagedRevision: proposal.staged?.revision ?? null,
      stagedSha: proposal.staged?.sha ?? null,
      stagedTree: proposal.staged?.tree ?? null,
      approvalProblem: storedReview && mixedReviewProblem(storedReview) ? mixedReviewProblem(storedReview) : waitingForRevision ? PREPARING_PREVIEW_NOTICE : null,
      previewProblem: storedReview && mixedReviewProblem(storedReview) ? mixedReviewProblem(storedReview) : waitingForRevision ? PREPARING_PREVIEW_NOTICE : null,
    };
  }

  return null;
}
