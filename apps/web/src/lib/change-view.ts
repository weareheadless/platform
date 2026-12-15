/**
 * One shape for every change the owner is shown: a code proposal or a content change waiting for
 * approval. They come from different tables and mean different things, but the page that draws
 * one and the frame that shows it should not care which.
 */
import type { D1Database } from "./d1";

import { readProposal, releaseBranch } from "./code-proposals";
import { pendingSketch, readPending, type PendingChange } from "./site-pending";
import type { PreviewPatch } from "./code-preview";
import type { PreviewRevision } from "./preview-revision";
import { currentReviewForChange, pendingPreviewProblem, pendingReviewBlock, type SiteReview } from "./site-reviews";
import { releaseOfProposal } from "./site-release";
import { readSiteById, type SiteRow } from "./sites";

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
   * The stored review's native Wix preview URL for a Wix code change, validated as https. Only
   * exposed when the exact stored review matches this proposal and prepared source revision;
   * null for sketches, held/mixed reviews, superseded rows and every other provider.
   */
  nativePreviewUrl: string | null;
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

export const VIEW_ONLY_NOTICE = "Preview only. Ask in chat for a new preview before publishing.";
const WIX_SKETCH_REFUSAL =
  "The Wix preview is unavailable. Ask in chat for a new preview before publishing.";
const WIX_HELD_REFUSAL =
  "Wix can’t show these content or menu changes in a preview. You can’t publish them here.";
export const PREPARING_PREVIEW_NOTICE = "Preparing the preview…";

/** A saved Wix native preview URL must be an absolute https URL, never a sketch or placeholder. */
export function wixNativePreviewUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || !parsed.hostname) return null;
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Why a Wix change cannot be approved as shown, or null when its preview represents the change.
 *
 * Wix approvals only work from a native Wix preview saved with the stored review (never from an
 * HTML sketch or an unverified preview URL). Held CMS and Custom Code changes are refused on every
 * Wix site because the native preview does not include them. Other providers are untouched.
 */
export function wixPreviewRefusal(input: {
  site: Pick<SiteRow, "provider"> | null | undefined;
  kind: "code" | "pending";
  review?: SiteReview | null;
  hasHeldChange?: boolean;
}): string | null {
  if (input.site?.provider !== "wix") return null;
  if (input.kind === "pending" || input.hasHeldChange || Boolean(input.review?.change_id)) return WIX_HELD_REFUSAL;
  if (!input.review) return WIX_SKETCH_REFUSAL;
  if (input.review.status === "superseded") {
    return "This review has been replaced by a newer change, so this change cannot be approved here.";
  }
  if (!wixNativePreviewUrl(input.review.preview_url)) return WIX_SKETCH_REFUSAL;
  return null;
}

/**
 * The stored review's native Wix preview URL, only for the exact Wix code proposal and prepared
 * source revision it was frozen for. A wrong, mixed, superseded or sketch-only review yields null,
 * so no link or frame can point at another change's preview.
 */
export function wixCodeNativePreviewUrl(
  site: Pick<SiteRow, "provider"> | null | undefined,
  proposal: { id: string; revision?: { identity?: string | null } | null },
  review: SiteReview | null | undefined,
): string | null {
  if (site?.provider !== "wix" || !review) return null;
  if (review.status === "superseded") return null;
  if (review.proposal_id !== proposal.id) return null;
  if (review.change_id) return null;
  const identity = proposal.revision?.identity?.trim() || null;
  if (!identity) return null;
  if ((review.source?.identity ?? null) !== identity) return null;
  return wixNativePreviewUrl(review.preview_url);
}

function editsForCalls(calls: PendingChange["calls"]): ShownChange["edits"] {
  const edits: ShownChange["edits"] = [];
  for (const call of calls) {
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
  return edits;
}

export async function readChange(
  database: D1Database,
  id: string,
  /** The exact stored review this request is for, when one was named and verified by the caller. */
  review?: SiteReview | null,
): Promise<ShownChange | null> {
  const proposal = await readProposal(database, id).catch(() => null);
  if (proposal) {
    const site = await readSiteById(database, proposal.site_id).catch(() => null);
    const linkedChange = review?.change_id ? await readPending(database, review.change_id).catch(() => null) : null;
    const storedWixReview =
      site?.provider === "wix"
        ? review ??
          (await currentReviewForChange(database, proposal.site_id, {
            proposalId: proposal.id,
            identity: proposal.revision?.identity ?? null,
          }).catch(() => null))
        : null;
    const proposalIdentity = proposal.revision?.identity?.trim() || null;
    const wixReview =
      site?.provider === "wix" &&
      storedWixReview &&
      storedWixReview.proposal_id === proposal.id &&
      proposalIdentity &&
      (storedWixReview.source?.identity ?? null) === proposalIdentity
        ? storedWixReview
        : null;
    /* Preview and approval gates are for a change still waiting to be published. Once the
       proposal is decided (or its release has succeeded), a missing or pruned review must not
       turn the finished page into a preview refusal: the page shows the result instead. */
    const released =
      proposal.status === "proposed" && site?.provider === "wix"
        ? (await releaseOfProposal(database, proposal.id).catch(() => null))?.state === "succeeded"
        : false;
    const awaitingPublication = proposal.status === "proposed" && !released;
    const wixProblem =
      site?.provider === "wix" && awaitingPublication
        ? wixPreviewRefusal({ site, kind: "code", review: wixReview })
        : null;
    const recovered = site?.provider === "wix" && awaitingPublication && !storedWixReview ? proposal.viewOnlyUrl : null;
    const waitingForRevision =
      awaitingPublication &&
      !(storedWixReview && (storedWixReview.status === "failed" || storedWixReview.status === "ready")) &&
      (proposal.revision?.state === "preparing" || storedWixReview?.status === "preparing");
    const nativePreviewUrl = wixCodeNativePreviewUrl(site, proposal, wixReview) ?? recovered ?? null;
    return {
      id: proposal.id,
      kind: "code",
      customerId: proposal.customer_id,
      siteId: proposal.site_id,
      title: proposal.message,
      preview: proposal.preview,
      nativePreviewUrl,
      revision: proposal.revision,
      status: proposal.status,
      files: proposal.files,
      url: proposal.url,
      pullRequest: proposal.pull_request,
      staged: Boolean(releaseBranch(proposal)),
      stagedRevision: proposal.staged?.revision ?? null,
      edits: linkedChange ? editsForCalls(linkedChange.calls) : [],
      approvalProblem: recovered ? VIEW_ONLY_NOTICE : waitingForRevision ? PREPARING_PREVIEW_NOTICE : wixProblem,
      previewProblem: recovered ? null : waitingForRevision ? PREPARING_PREVIEW_NOTICE : wixProblem,
    };
  }

  const pending = await readPending(database, id).catch(() => null);
  if (!pending) return null;
  const edits = editsForCalls(pending.calls);
  const site = await readSiteById(database, pending.site_id).catch(() => null);
  const hostedRepo = Boolean(site && site.provider === "emdash" && site.code_repo);
  const stored = review ?? null;
  /* Imported only when needed: change-view is read by modules that publish-operations itself
     imports, so a top-level import here would close a cycle. */
  const operation =
    stored && stored.status === "failed"
      ? await import("./publish-operations")
          .then(({ latestPublishOperationForReview }) => latestPublishOperationForReview(database, stored.id))
          .catch(() => null)
      : null;
  const publishFailed = Boolean(operation && (operation.status === "failed" || operation.status === "partial"));
  /* A held change whose proposed content was frozen into a durable review has a source revision
     the workspace already rendered; draw that revision rather than the old HTML sketch. Only the
     exact review the caller named is used; anything without one (a legacy site with no workspace)
     keeps revision null and the sketch path. A superseded review, or a preview that could not be
     prepared, is not drawn; a frozen preview whose publish failed is still drawn with the error. */
  const identity = stored?.source?.identity ?? null;
  const drawableReview = Boolean(stored && stored.status !== "superseded" && (stored.status !== "failed" || publishFailed));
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
  const linkedProposal = stored?.proposal_id ? await readProposal(database, stored.proposal_id).catch(() => null) : null;
  /* A change that was applied is live: its page shows the result, never a preview refusal,
     even if its review has since been pruned. Other states keep their existing gate. */
  const applied = pending.status === "applied";
  const wixProblem = applied ? null : wixPreviewRefusal({ site, kind: "pending", review: stored });
  const approvalProblem = applied ? null : (wixProblem ?? pendingReviewBlock(stored, pending, hostedRepo, publishFailed));
  const previewProblem = applied
    ? null
    : wixProblem ??
      (stored
        ? drawableReview
          ? null
          : pendingPreviewProblem(stored, hostedRepo, publishFailed)
        : pendingPreviewProblem(null, hostedRepo));
  return {
    id: pending.id,
    kind: "pending",
    customerId: pending.customer_id,
    siteId: pending.site_id,
    title: pending.message,
    preview: pendingSketch(pending),
    nativePreviewUrl: null,
    revision,
    status: pending.status,
    files: linkedProposal?.files ?? [],
    url: linkedProposal?.url ?? null,
    pullRequest: linkedProposal?.pull_request ?? false,
    staged: true,
    stagedRevision: null,
    edits,
    approvalProblem,
    previewProblem,
  };
}
