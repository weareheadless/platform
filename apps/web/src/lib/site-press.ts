/**
 * One press on the site's waiting change: commit its prepared revision, or publish it.
 *
 * This is the body of the two owner presses (stage, publish), shared so the dashboard's operator
 * routes do exactly what the owner's button does. Every refusal is one sentence written to the
 * chat, and no press acts on a change that is not this site's, already decided, or no longer the
 * one waiting on this site. A stale tab naming an old review, a review belonging to another
 * change or site, or a change on a hosted repository site with no complete ready review is
 * refused with a plain note and nothing is applied, staged or released.
 */
import type { D1Database } from "./d1";

import { db } from "./db";
import { readProposal, type CodeProposal } from "./code-proposals";
import {
  cancelQueuedOperation,
  canRetryOperation,
  canRetryReleaseFailure,
  createPublishOperation,
  latestPublishOperationFor,
  latestPublishOperationForReview,
  latestPublishOperationForSite,
  retryPublishOperation,
  type PublishOperation,
} from "./publish-operations";
import { enqueueSiteJob } from "./site-jobs";
import { isCurrentReview } from "./site-review";
import {
  claimReview,
  linkedReview,
  reviewRefForChange,
  settleReview,
  type SiteReview,
} from "./site-reviews";
import { codeGithub, readRelease } from "./site-release";
import { stageRevision } from "./site-stage";
import { readSiteById, type SiteRow } from "./sites";

export const editorPath = (customerId: string, siteId: string) => `/c/${customerId}/site/${siteId}/edit`;
export const reviewIdOf = (value: string | null | undefined): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
export const hostedRepo = (site: { provider: string; code_repo?: string | null }): boolean => site.provider !== "wix" && Boolean(site.code_repo);

export function previewPath(customerId: string, changeId: string, reviewId: string | null, refused?: string): string {
  const params = new URLSearchParams();
  if (reviewId) params.set("r", reviewId);
  if (refused) params.set("refused", refused);
  const query = params.toString();
  return `/c/${encodeURIComponent(customerId)}/preview/${encodeURIComponent(changeId)}${query ? `?${query}` : ""}`;
}

export async function note(siteId: string, body: string): Promise<void> {
  const database = await db();
  await database
    .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
    .bind(crypto.randomUUID(), siteId, body, new Date().toISOString())
    .run();
}

/**
 * Create the site's one durable publish operation, claim already done by the caller, and hand it
 * to the existing job queue. An enqueue failure cancels the operation and returns the review to
 * `ready` so no active operation is orphaned and the owner can press again.
 */
export async function enqueuePublish(
  database: D1Database,
  site: { id: string; customer_id: string },
  input: {
    review: SiteReview | null;
    changeId: string | null;
    proposalId: string | null;
    requestedBy: string;
    pendingNote: string;
  },
): Promise<{ operationId: string | null; error: string | null }> {
  let created: Awaited<ReturnType<typeof createPublishOperation>>;
  try {
    created = await createPublishOperation(database, site, {
      reviewId: input.review?.id ?? null,
      changeId: input.changeId,
      proposalId: input.proposalId,
      requestedBy: input.requestedBy,
    });
  } catch (insertError) {
    const said = insertError instanceof Error ? insertError.message.slice(0, 200) : "unknown error";
    if (input.review) await settleReview(database, input.review.id, "ready");
    return { operationId: null, error: `The publish could not be recorded (${said}).` };
  }
  const { operation, error } = created;
  if (error || !operation) {
    if (input.review) await settleReview(database, input.review.id, "ready");
    return { operationId: null, error: error ?? "The publish could not be recorded." };
  }
  await note(site.id, input.pendingNote);
  try {
    await enqueueSiteJob({ kind: "publish-review", siteId: site.id, operationId: operation.id });
    return { operationId: operation.id, error: null };
  } catch (enqueueError) {
    const said = enqueueError instanceof Error ? enqueueError.message.slice(0, 200) : "unknown error";
    await cancelQueuedOperation(database, operation.id, said);
    if (input.review) await settleReview(database, input.review.id, "ready");
    return { operationId: null, error: `The publish could not be queued (${said}).` };
  }
}

/**
 * Validate one exact review named by a press. Null problem means it is ready and matches; any
 * other problem is a sentence to refuse with.
 */
export async function checkReview(
  database: D1Database,
  wanted: string | null,
  expected: { siteId: string; customerId: string; proposalId?: string | null; changeId?: string | null; identity?: string | null },
  messages: { invalid: string; replaced: string; failed: string; mismatch: string },
): Promise<{ review: SiteReview | null; problem: string | null }> {
  if (!wanted) return { review: null, problem: null };
  const review = await linkedReview(database, wanted, expected);
  if (!review) return { review: null, problem: messages.invalid };
  if (review.status === "superseded") return { review, problem: messages.replaced };
  if (review.status === "failed") {
    const operation = await latestPublishOperationForReview(database, review.id).catch(() => null);
    return {
      review,
      problem: operation
        ? "Publishing that review failed, so it cannot be approved again here. Use Try publishing again to retry the unfinished steps."
        : messages.failed,
    };
  }
  if (review.status === "publishing") {
    return {
      review,
      problem:
        "That review has already been published or replaced, or is being published right now, so this press did nothing. Look at the change that is waiting now.",
    };
  }
  if (review.status !== "ready") return { review, problem: messages.replaced };
  return { review, problem: null };
}

export type PressRefusal = {
  refused: string;
  where: "editor" | "preview";
  /** The publish press carries its refusal in the editor's `refused` query; a foreign change is only noted. */
  inQuery?: boolean;
  /** The review id a preview redirect names after a refused stage. */
  reviewId?: string | null;
};

export type StagePressResult =
  | { ok: true; proposalId: string; staged: CodeProposal["staged"]; revision: string | null }
  | PressRefusal;

export type PublishPressResult =
  | { ok: true; proposalId: string; reviewId: string | null; operationId: string | null }
  | PressRefusal;

/**
 * The owner's click on "stage": commit the prepared revision she is looking at, so a release can
 * build exactly it. Nothing is merged, dispatched or deployed — a branch is written and its review
 * opened, and the press that publishes is a separate act.
 */
export async function stageChange(
  database: D1Database,
  site: SiteRow,
  proposalId: string,
  reviewId: string | null,
  author: string,
): Promise<StagePressResult> {
  const proposal = await readProposal(database, proposalId);
  /* A branch push is a write to the owner's repository even when nothing deploys, so this press
     is checked like the publish press: the change has to be this site's, still open, and still
     the one the workspace is showing. A tab left open must not commit a decided or superseded
     change. */
  if (!proposal || proposal.site_id !== site.id) {
    const sentence = "That change is not on this site, so nothing was committed.";
    await note(site.id, sentence);
    return { refused: sentence, where: "editor" };
  }
  if (proposal.status !== "proposed") {
    const sentence = `that change is ${proposal.status}, so there is nothing to commit.`;
    await note(site.id, `Staging refused: ${sentence}`);
    return { refused: sentence, where: "editor" };
  }
  if (!(await isCurrentReview(database, site.id, { kind: "code", id: proposalId }))) {
    const sentence =
      "that change is no longer the one waiting on this site, so nothing was committed. Look at the change that is waiting now.";
    await note(site.id, `Staging refused: ${sentence}`);
    return { refused: sentence, where: "editor" };
  }

  const wanted = reviewIdOf(reviewId);
  const identity = proposal.revision?.identity ?? null;
  const messages = {
    invalid: "That review is not this change's preview, so nothing was committed. Reload the workspace and look at the change that is waiting now.",
    replaced: "That review has already been published or replaced, so nothing was committed. Look at the change that is waiting now.",
    failed: "This preview could not be prepared, so nothing was committed. Ask for the change again.",
    mismatch: "This change no longer matches its preview, so nothing was committed. Ask for the change again.",
  };
  let stored: SiteReview | null = null;
  if (wanted) {
    const checked = await checkReview(database, wanted, { siteId: site.id, customerId: site.customer_id, proposalId: proposal.id, identity }, messages);
    stored = checked.review;
    if (checked.problem) {
      await note(site.id, checked.problem);
      return { refused: checked.problem, where: "editor" };
    }
  } else {
    const existing = await reviewRefForChange(database, site.id, { proposalId: proposal.id, identity });
    if (existing || (hostedRepo(site) && Boolean(identity))) {
      const problem =
        existing?.status === "failed"
          ? messages.failed
          : existing && existing.status !== "ready"
            ? messages.replaced
            : "That review must be named exactly to commit this change, so nothing was committed. Reload the workspace and look at the change that is waiting now.";
      await note(site.id, problem);
      return { refused: problem, where: "editor" };
    }
  }
  const { staged, error } = await stageRevision(database, site, proposal, author);
  if (error) {
    await note(site.id, `Staging refused: ${error}`);
    return { refused: error, where: "preview", reviewId: stored?.id ?? wanted };
  }
  if (staged) {
    await note(
      site.id,
      `Ready to publish: ${proposal.message}, revision ${staged.revision.replace(/^rev-/, "").slice(0, 8)}. Nothing is live until you press Publish.`,
    );
  }
  return { ok: true, proposalId: proposal.id, staged, revision: staged?.revision ?? null };
}

/**
 * The same press, from the design window rather than the change page.
 *
 * It is one behaviour: the release builds the branch this change was staged as, and refuses when
 * that branch is not this revision's. Only where the refusal lands differs — here it stays in the
 * editor, with the reason in the chat, instead of opening the change page.
 */
export async function publishChange(
  database: D1Database,
  site: SiteRow,
  proposalId: string,
  reviewId: string | null,
  author: string,
): Promise<PublishPressResult> {
  const proposal = await readProposal(database, proposalId);
  /* The form names a site and a change, and both are checked here: a change belonging to another
     site of the same customer is not this site's to publish, and a stale tab must not publish a
     change the workspace has moved past or one that is already decided. */
  if (!proposal || proposal.site_id !== site.id) {
    const sentence = "That change is not on this site, so nothing was published.";
    await note(site.id, sentence);
    return { refused: sentence, where: "editor" };
  }
  if (proposal.status !== "proposed") {
    const sentence = `That change is ${proposal.status}, so there is nothing to publish.`;
    await note(site.id, `Publish refused: ${sentence}`);
    return { refused: sentence, where: "editor", inQuery: true };
  }
  if (!(await isCurrentReview(database, site.id, { kind: "code", id: proposalId }))) {
    const sentence =
      "That change is no longer the one waiting on this site, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Publish refused: ${sentence}`);
    return { refused: sentence, where: "editor", inQuery: true };
  }
  const wanted = reviewIdOf(reviewId);
  const identity = proposal.revision?.identity ?? null;
  const refusalMessages = {
    invalid: "That review is not this change's preview, so nothing was published. Reload the workspace and look at the change that is waiting now.",
    replaced: "That review has already been published or replaced, so nothing was published. Look at the change that is waiting now.",
    failed: "This preview could not be prepared, so nothing was published. Ask for the change again.",
    mismatch: "This change no longer matches the preview you were shown, so nothing was published. Ask for the change again.",
  };
  let stored: SiteReview | null = null;
  let problem: string | null = null;
  if (wanted) {
    const checked = await checkReview(database, wanted, { siteId: site.id, customerId: site.customer_id, proposalId: proposal.id, identity }, refusalMessages);
    stored = checked.review;
    problem = checked.problem;
  } else {
    const existing = await reviewRefForChange(database, site.id, { proposalId: proposal.id, identity });
    if (existing || (hostedRepo(site) && Boolean(identity))) {
      problem =
        existing?.status === "failed"
          ? refusalMessages.failed
          : existing && existing.status !== "ready"
            ? refusalMessages.replaced
            : "That review must be named exactly to publish this change, so nothing was published. Reload the workspace and look at the change that is waiting now.";
    }
  }
  if (problem) {
    await note(site.id, `Publish refused: ${problem}`);
    return { refused: problem, where: "editor", inQuery: true };
  }
  if (stored && !(await claimReview(database, site.id, stored.id))) {
    const sentence =
      "That review has already been published or replaced, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Publish refused: ${sentence}`);
    return { refused: sentence, where: "editor", inQuery: true };
  }

  const result = await enqueuePublish(database, site, {
    review: stored,
    changeId: null,
    proposalId: proposal.id,
    requestedBy: author,
    pendingNote: `Publishing: ${proposal.message}. I will say here when it is done.`,
  });
  if (result.error) {
    await note(site.id, `Publish refused: ${result.error}`);
    return { refused: result.error, where: "editor", inQuery: true };
  }
  return { ok: true, proposalId: proposal.id, reviewId: stored?.id ?? null, operationId: result.operationId };
}

export type RetryPressResult =
  | { ok: true; proposalId: string; reviewId: string | null; operationId: string }
  | { refused: string; where: "editor" | "preview"; reviewId?: string | null };

/** The default branch head of the site's repository, read through the same helper as the code steps. */
async function repositoryHeadMatches(repo: string, sha: string | null): Promise<boolean> {
  if (!repo || !sha) return false;
  try {
    const read = await codeGithub(`/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`);
    if (!read.ok) return false;
    const head = ((await read.json()) as { object?: { sha?: string } }).object?.sha ?? "";
    return head === sha;
  } catch {
    return false;
  }
}

/**
 * The site's failed publish operation when an explicit retry is safe to offer.
 *
 * It is the site's latest publish operation, only while it is a `publish` operation (never a
 * rollback), either `canRetryOperation` says its unfinished steps can be retried or
 * `canRetryReleaseFailure` says its build succeeded and only handing the artifact failed, and no
 * newer release for the site succeeded (in which case the site has moved on and the old failure
 * is history). A failed handoff is offered only while the repository's default branch head is
 * still that release's commit, so a retry can never publish an older commit over a newer one.
 */
export async function retryableFailedPublish(database: D1Database, siteId: string): Promise<PublishOperation | null> {
  const operation = await latestPublishOperationForSite(database, siteId);
  if (!operation || operation.kind !== "publish") return null;
  const release = operation.releaseId ? await readRelease(database, operation.releaseId) : null;
  const releaseFailure = canRetryReleaseFailure(operation, release);
  if (!canRetryOperation(operation) && !releaseFailure) return null;
  const newer = await database
    .prepare("SELECT id FROM site_releases WHERE site_id = ?1 AND state = 'succeeded' AND created_at > ?2 LIMIT 1")
    .bind(siteId, operation.createdAt)
    .first<{ id: string }>();
  if (newer) return null;
  if (releaseFailure) {
    const site = await readSiteById(database, siteId);
    if (!site || !(await repositoryHeadMatches(site.code_repo ?? "", release?.sha ?? null))) return null;
  }
  return operation;
}

/**
 * The owner's explicit retry of a failed or partial publish. Only the unfinished steps run; the
 * operation's stored outcomes skip every external call that already completed, and a stale or
 * conflicting failure is not offered a retry at all.
 */
export async function retryPublish(
  database: D1Database,
  site: SiteRow,
  proposalId: string | null,
  reviewId: string | null,
  _actor: string,
): Promise<RetryPressResult> {
  const proposal = proposalId ? await readProposal(database, proposalId).catch(() => null) : null;
  if (!proposal || proposal.site_id !== site.id) {
    const sentence = "That change is not on this site, so nothing was retried.";
    await note(site.id, sentence);
    return { refused: sentence, where: "editor" };
  }
  const wanted = reviewIdOf(reviewId);
  let stored: SiteReview | null = null;
  if (wanted) {
    stored = await linkedReview(database, wanted, {
      siteId: site.id,
      customerId: site.customer_id,
      proposalId: proposal.id,
    });
    if (!stored) {
      const sentence = "That review is not this change's preview, so nothing was retried.";
      await note(site.id, sentence);
      return { refused: sentence, where: "editor" };
    }
  }
  if (stored && stored.status !== "failed") {
    const sentence = "That review has not failed publishing, so there is nothing to retry.";
    await note(site.id, sentence);
    return { refused: sentence, where: "preview", reviewId: stored.id };
  }
  const operation = stored
    ? await latestPublishOperationForReview(database, stored.id)
    : await latestPublishOperationFor(database, { proposalId: proposal.id });
  const release = operation?.releaseId ? await readRelease(database, operation.releaseId) : null;
  if (!operation || (!canRetryOperation(operation) && !canRetryReleaseFailure(operation, release))) {
    const sentence = "That publish cannot be retried safely. Ask for the change again.";
    await note(site.id, sentence);
    return { refused: sentence, where: "preview", reviewId: stored?.id ?? wanted };
  }
  const retried = await retryPublishOperation(database, operation.id);
  if (retried.error) {
    const sentence = `Retry refused: ${retried.error}`;
    await note(site.id, sentence);
    return { refused: sentence, where: "preview", reviewId: stored?.id ?? wanted };
  }
  const label = proposal.message || "your change";
  await note(site.id, `Retrying: ${label}. I will say here when it is done.`);
  try {
    await enqueueSiteJob({ kind: "publish-review", siteId: site.id, operationId: operation.id });
  } catch (error) {
    const said = error instanceof Error ? error.message.slice(0, 200) : "unknown error";
    await cancelQueuedOperation(database, operation.id, said);
    await database
      .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = ?3 WHERE id = ?1")
      .bind(operation.id, `The retry could not be queued (${said}).`, new Date().toISOString())
      .run();
    if (stored) await settleReview(database, stored.id, "failed", `The retry could not be queued (${said}).`);
    const sentence = `Retry refused: the publish could not be queued (${said}).`;
    await note(site.id, sentence);
    return { refused: sentence, where: "preview", reviewId: stored?.id ?? wanted };
  }
  return { ok: true, proposalId: proposal.id, reviewId: stored?.id ?? wanted, operationId: operation.id };
}
