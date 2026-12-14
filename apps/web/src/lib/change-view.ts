/**
 * One shape for every change the owner is shown: a code proposal or a content change waiting for
 * approval. They come from different tables and mean different things, but the page that draws
 * one and the frame that shows it should not care which.
 */
import type { D1Database } from "./d1";

import { readProposal, releaseBranch } from "./code-proposals";
import { pendingSketch, readPending } from "./site-pending";
import type { PreviewPatch } from "./code-preview";
import type { PreviewRevision } from "./preview-revision";
import { pendingPreviewProblem, pendingReviewBlock, type SiteReview } from "./site-reviews";
import { readSiteById } from "./sites";

export type ShownChange = {
  id: string;
  kind: "code" | "pending";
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
   * A held content change gets one when its proposed content was frozen into a durable review;
   * otherwise `null` (a content change with only a sketch, and a source change whose revision could
   * not be prepared), in which case the sketch is the labelled approximation and nothing claims more.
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
  /** pending: one row per field the change would set, with what it holds now. */
  edits: { label: string; before: string; after: string }[];
  /** Why approval must be refused as shown, or null when approval can be offered. */
  approvalProblem: string | null;
  /** Why the preview cannot be drawn at all (missing/failed/replaced), or null. */
  previewProblem: string | null;
};

const text = (value: unknown): string => (value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value));

export async function readChange(
  database: D1Database,
  id: string,
  /** The exact stored review this request is for, when one was named and verified by the caller. */
  review?: SiteReview | null,
): Promise<ShownChange | null> {
  const proposal = await readProposal(database, id).catch(() => null);
  if (proposal) {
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
      edits: [],
      approvalProblem: null,
      previewProblem: null,
    };
  }

  const pending = await readPending(database, id).catch(() => null);
  if (!pending) return null;
  const edits: ShownChange["edits"] = [];
  for (const call of pending.calls) {
    const collection = String(call.args.collection ?? "");
    if (call.tool === "content_update") {
      const data = (call.args.data ?? {}) as Record<string, unknown>;
      for (const [field, after] of Object.entries(data)) {
        edits.push({ label: `${collection} · ${field}`, before: text(call.expect?.[field]), after: text(after) });
      }
    } else if (call.tool === "content_create") {
      const data = (call.args.data ?? {}) as Record<string, unknown>;
      for (const [field, after] of Object.entries(data)) {
        edits.push({ label: `${collection} · new item · ${field}`, before: "", after: text(after) });
      }
    } else if (call.tool === "publish_draft") {
      // A site we host: the draft already holds the change, so it is listed as the words it sets.
      edits.push(...(call.edits ?? [{ label: collection, before: "the page as it is now", after: "the page with your change" }]));
    } else if (call.tool === "menu_set_items" || call.tool === "menu_update") {
      // A held menu write names the menu and each item the owner would gain, lose or rename.
      edits.push(
        ...(call.edits ?? [
          {
            label: `Menu ${String(call.args.name ?? "")}`,
            before: "the menu as it is now",
            after: "the menu with your change",
          },
        ]),
      );
    } else {
      edits.push({
        label: collection,
        before: call.tool === "content_unpublish" ? "Published" : "Not published",
        after: call.tool === "content_unpublish" ? "Not published" : "Published",
      });
    }
  }
  const site = await readSiteById(database, pending.site_id).catch(() => null);
  const hostedRepo = Boolean(site && site.provider === "emdash" && site.code_repo);
  const stored = review ?? null;
  /* A held change whose proposed content was frozen into a durable review has a source revision
     the workspace already rendered; draw that revision rather than the old HTML sketch. Only the
     exact review the caller named is used; anything without one (a legacy site with no workspace)
     keeps revision null and the sketch path. A failed or superseded review is not drawn. */
  const identity = stored?.source?.identity ?? null;
  const drawableReview = Boolean(stored && stored.status !== "superseded" && stored.status !== "failed");
  const revision: PreviewRevision | null =
    drawableReview && stored && identity && stored.content_text !== null && stored.content_digest
      ? {
          identity,
          state: "prepared",
          baseCommit: stored.source?.base_commit ?? null,
          manifest: [],
          manifestTotal: 0,
          error: null,
          preparedAt: stored.frozen_at,
        }
      : null;
  const approvalProblem = pendingReviewBlock(stored, pending, hostedRepo);
  const previewProblem = stored ? (drawableReview ? null : pendingPreviewProblem(stored, hostedRepo)) : pendingPreviewProblem(null, hostedRepo);
  return {
    id: pending.id,
    kind: "pending",
    customerId: pending.customer_id,
    siteId: pending.site_id,
    title: pending.message,
    preview: pendingSketch(pending),
    revision,
    status: pending.status,
    files: [],
    url: null,
    pullRequest: false,
    staged: true,
    stagedRevision: null,
    edits,
    approvalProblem,
    previewProblem,
  };
}
