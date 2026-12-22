import type { ReactNode } from "react";

import {
  approvePendingAction,
  publishRevisionAction,
  rollbackReleaseAction,
  stageRevisionAction,
} from "@/app/c/[customerId]/preview/actions";
import type { ReviewPress } from "@/lib/site-review";

/**
 * The toolbar beside the design window, shared by every layout.
 *
 * The window draws the site's live working copy; the one press is bound to the site's current
 * review, and "Open preview" opens that review on its own page, where the staged build is shown.
 * A connected site and a site we host used to own a copy of this toolbar each, so the two could
 * drift; this is the single copy, and each layout only adds the controls its own provider needs
 * (`before` and `after`).
 */
export function WorkspaceToolbar({
  customerId,
  siteId,
  press,
  previewSrc,
  rollback,
  before,
  after,
}: {
  customerId: string;
  siteId: string;
  press: ReviewPress | null;
  previewSrc: string | null;
  rollback: ReactNode;
  before?: ReactNode;
  after?: ReactNode;
}) {
  return (
    <div className="workspaceToolbarActions">
      {before}
      {press?.kind === "publish" ? (
        <form
          action={publishRevisionAction.bind(
            null,
            customerId,
            siteId,
            press.id,
            press.reviewId,
          )}
        >
          <button
            className="workspaceToolbarButton"
            type="submit"
            title={`Publish revision ${press.short}, the one in this window`}
          >
            Publish {press.short}
          </button>
        </form>
      ) : press?.kind === "stage" ? (
        <form
          action={stageRevisionAction.bind(
            null,
            customerId,
            siteId,
            press.id,
            press.reviewId,
          )}
        >
          <button
            className="workspaceToolbarButton"
            type="submit"
            title="Commit this revision so it can be published"
          >
            Stage {press.short}
          </button>
        </form>
      ) : press?.kind === "approve" ? (
        <form
          action={approvePendingAction.bind(
            null,
            customerId,
            siteId,
            press.id,
            press.reviewId,
          )}
        >
          <button
            className="workspaceToolbarButton"
            type="submit"
            title="Approve this change, the one in this window"
          >
            Approve
          </button>
        </form>
      ) : null}
      {rollback}
      {previewSrc ? (
        <a
          className="workspaceToolbarButton"
          href={previewSrc}
          target="_blank"
          rel="noreferrer"
          title="Open this review on its own page"
        >
          Open preview ↗
        </a>
      ) : null}
      {after}
    </div>
  );
}
