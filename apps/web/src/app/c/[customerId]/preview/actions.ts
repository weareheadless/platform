"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readPending, withdrawPending, type PendingChange } from "@/lib/site-pending";
import {
  claimReview,
  currentReviewForChange,
  linkedReview,
  pendingReviewMatches,
  reviewRefForChange,
  settleReview,
  type SiteReview,
} from "@/lib/site-reviews";
import { wixPreviewRefusal } from "@/lib/change-view";
import { isCurrentReview } from "@/lib/site-review";
import { readSiteForCustomer } from "@/lib/sites";
import { readProposal } from "@/lib/code-proposals";
import { readRelease } from "@/lib/site-release";
import { rollbackRelease, stageRevision } from "@/lib/site-stage";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { retryFailedProposalPreview } from "@/lib/webmaster";
import {
  cancelQueuedOperation,
  canRetryOperation,
  createPublishOperation,
  latestPublishOperationFor,
  latestPublishOperationForReview,
  retryPublishOperation,
} from "@/lib/publish-operations";

/**
 * The owner's approval, and only the owner's: a change prepared on a connected site is applied
 * when she presses the button, never before. Applying replays the calls through the same connector
 * the assistant used, so each write lands in the undo ledger and the chat's Undo reverses it.
 *
 * Every press names the exact stored review it came from. A stale tab naming an old review, a
 * review belonging to another change or site, or a change on a hosted repository site with no
 * complete ready review is refused with a plain note and nothing is applied, staged or released.
 *
 * A refusal is stored as a chat message — the conversation is where she will look — and nothing is
 * applied. A discarded change never reached the provider, so discarding is only a status.
 */
const editorPath = (customerId: string, siteId: string) => `/c/${customerId}/site/${siteId}/edit`;
const reviewIdOf = (value: string | null | undefined): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const hostedRepo = (site: { provider: string; code_repo?: string | null }): boolean => site.provider === "emdash" && Boolean(site.code_repo);

/**
 * One Wix refusal check shared by every code press: a Wix change needs a stored review with a
 * saved native Wix preview URL, and a mixed review holding CMS/Custom Code edits is refused too.
 * Other providers return null and keep their existing behaviour.
 */
async function wixCodeProblem(
  database: Awaited<ReturnType<typeof db>>,
  site: { id: string; provider: "emdash" | "wix" },
  proposal: { id: string; revision?: { identity?: string } | null },
  stored: SiteReview | null,
): Promise<string | null> {
  if (site.provider !== "wix") return null;
  const identity = proposal.revision?.identity?.trim() || null;
  /* A Wix code sketch with no prepared revision has no native preview to approve. */
  if (!identity) return wixPreviewRefusal({ site, kind: "code", review: null });
  const review =
    stored ??
    (await currentReviewForChange(database, site.id, {
      proposalId: proposal.id,
      identity,
    }).catch(() => null));
  const exact =
    review && review.proposal_id === proposal.id && (review.source?.identity ?? null) === identity ? review : null;
  return wixPreviewRefusal({ site, kind: "code", review: exact });
}

function previewPath(customerId: string, changeId: string, reviewId: string | null, refused?: string): string {
  const params = new URLSearchParams();
  if (reviewId) params.set("r", reviewId);
  if (refused) params.set("refused", refused);
  const query = params.toString();
  return `/c/${encodeURIComponent(customerId)}/preview/${encodeURIComponent(changeId)}${query ? `?${query}` : ""}`;
}

async function note(siteId: string, body: string): Promise<void> {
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
async function enqueuePublish(
  database: Awaited<ReturnType<typeof db>>,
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
async function checkReview(
  database: Awaited<ReturnType<typeof db>>,
  wanted: string | null,
  expected: { siteId: string; customerId: string; proposalId?: string | null; changeId?: string | null; identity?: string | null },
  messages: { invalid: string; replaced: string; failed: string; mismatch: string },
  change?: Pick<PendingChange, "calls">,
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
  if (change && !pendingReviewMatches(review, change)) return { review, problem: messages.mismatch };
  return { review, problem: null };
}

export async function approvePendingAction(
  customerId: string,
  siteId: string,
  changeId: string,
  reviewId?: string | null,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));

  const change = await readPending(database, changeId);
  /* The press must publish the change the window is showing, checked here and not trusted from
     the page: the id alone only proves a row exists, and a tab left open can name a change that
     another site owns, one that is already decided, or one a newer preparation has superseded. */
  if (!change || change.site_id !== site.id) {
    await note(site.id, "That change is not on this site, so nothing was applied.");
    redirect(editorPath(customerId, siteId));
  }
  if (change.status !== "pending") {
    await note(site.id, `That change is ${change.status}, so there is nothing to approve.`);
    redirect(editorPath(customerId, siteId));
  }
  if (!(await isCurrentReview(database, site.id, { kind: "pending", id: changeId }))) {
    await note(
      site.id,
      "That change is no longer the one waiting on this site, so nothing was applied. Look at the change that is waiting now.",
    );
    redirect(editorPath(customerId, siteId));
  }
  const wixProblem = wixPreviewRefusal({ site, kind: "pending" });
  if (wixProblem) {
    await note(site.id, wixProblem);
    redirect(editorPath(customerId, siteId));
  }

  const wanted = reviewIdOf(reviewId);
  const messages = {
    invalid: "That review is not this change's preview, so nothing was applied. Reload the workspace and look at the change that is waiting now.",
    replaced: "That review has already been published or replaced, so nothing was applied. Look at the change that is waiting now.",
    failed: "This preview could not be prepared, so nothing was applied. Ask for the change again.",
    mismatch: "This change no longer matches the preview you were shown, so nothing was applied. Ask for the change again.",
  };
  let stored: SiteReview | null = null;
  if (wanted) {
    const checked = await checkReview(
      database,
      wanted,
      { siteId: site.id, customerId, changeId: change.id },
      messages,
      change,
    );
    stored = checked.review;
    if (checked.problem) {
      if (stored && checked.problem === messages.mismatch) {
        await settleReview(database, stored.id, "failed", checked.problem);
      }
      await note(site.id, checked.problem);
      redirect(editorPath(customerId, siteId));
    }
  } else {
    const existing = await reviewRefForChange(database, site.id, { changeId: change.id });
    if (existing) {
      const operation =
        existing.status === "failed" ? await latestPublishOperationForReview(database, existing.id).catch(() => null) : null;
      const problem =
        existing.status === "failed"
          ? operation
            ? "Publishing that review failed, so nothing was applied again. Use Try publishing again to retry the unfinished steps."
            : messages.failed
          : existing.status === "ready"
            ? "That review must be named exactly to approve this change, so nothing was applied. Reload the workspace and look at the change that is waiting now."
            : messages.replaced;
      await note(site.id, problem);
      redirect(editorPath(customerId, siteId));
    }
    if (hostedRepo(site)) {
      await note(site.id, "This preview has not been prepared, so nothing was applied. Ask for the change again.");
      redirect(editorPath(customerId, siteId));
    }
  }
  /* A frozen review is claimed once before anything is written: a duplicate press or a
     superseded/published/failed review cannot apply the change a second time. A legacy site with
     no workspace and no stored review keeps the existing behaviour through the same operation,
     with no review to claim. */
  if (stored && !(await claimReview(database, site.id, stored.id))) {
    await note(
      site.id,
      "That review has already been published or replaced, so nothing was applied. Look at the change that is waiting now.",
    );
    redirect(editorPath(customerId, siteId));
  }
  const result = await enqueuePublish(database, site, {
    review: stored,
    changeId: change.id,
    proposalId: stored?.proposal_id ?? null,
    requestedBy: session.sub,
    pendingNote: `Publishing: ${change.message}. I will say here when it is done.`,
  });
  if (result.error) {
    await note(site.id, `Publish refused: ${result.error}`);
  }
  revalidatePath(`/c/${customerId}/preview/${changeId}`);
  revalidatePath(editorPath(customerId, siteId));
  redirect(editorPath(customerId, siteId));
}

export async function discardPendingAction(
  customerId: string,
  siteId: string,
  changeId: string,
  reviewId?: string | null,
): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  const wanted = reviewIdOf(reviewId);
  let stored: SiteReview | null = null;
  if (wanted) {
    stored = await linkedReview(database, wanted, { siteId: site.id, customerId, changeId });
    if (!stored) {
      await note(site.id, "That review is not this change's preview, so nothing was discarded.");
      redirect(editorPath(customerId, siteId));
    }
    if (stored.status === "superseded") {
      await note(site.id, "That review has already been published or replaced, so nothing was discarded.");
      redirect(editorPath(customerId, siteId));
    }
  } else {
    const change = await readPending(database, changeId);
    if (change && change.site_id === site.id) {
      const existing = await reviewRefForChange(database, site.id, { changeId: change.id });
      if (existing || hostedRepo(site)) {
        const problem = existing?.status === "superseded"
          ? "That review has already been published or replaced, so nothing was discarded."
          : existing?.status === "failed"
            ? "This preview could not be prepared, so nothing was discarded. Ask for the change again."
            : "That review must be named exactly to discard this change, so nothing was discarded. Reload the workspace and look at the change that is waiting now.";
        await note(site.id, problem);
        redirect(editorPath(customerId, siteId));
      }
    }
  }
  await withdrawPending(database, site, changeId);
  if (stored?.status === "ready") await settleReview(database, stored.id, "superseded");
  await note(site.id, "Discarded: that change was never applied, so your site is exactly as it was.");
  revalidatePath(editorPath(customerId, siteId));
  redirect(editorPath(customerId, siteId));
}

/**
 * The owner's click on "stage": commit the prepared revision she is looking at, so a release can
 * build exactly it. Nothing is merged, dispatched or deployed — a branch is written and its review
 * opened, and the press that publishes is a separate act.
 */
export async function stageRevisionAction(
  customerId: string,
  siteId: string,
  proposalId: string,
  reviewId?: string | null,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  const proposal = await readProposal(database, proposalId);
  /* A branch push is a write to the owner's repository even when nothing deploys, so this press
     is checked like the publish press: the change has to be this site's, still open, and still
     the one the workspace is showing. A tab left open must not commit a decided or superseded
     change. */
  if (!proposal || proposal.site_id !== site.id) {
    await note(site.id, "That change is not on this site, so nothing was committed.");
    redirect(editorPath(customerId, siteId));
  }
  if (proposal.status !== "proposed") {
    await note(site.id, `Staging refused: that change is ${proposal.status}, so there is nothing to commit.`);
    redirect(editorPath(customerId, siteId));
  }
  if (!(await isCurrentReview(database, site.id, { kind: "code", id: proposalId }))) {
    await note(
      site.id,
      "Staging refused: that change is no longer the one waiting on this site, so nothing was committed. Look at the change that is waiting now.",
    );
    redirect(editorPath(customerId, siteId));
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
    const checked = await checkReview(database, wanted, { siteId: site.id, customerId, proposalId: proposal.id, identity }, messages);
    stored = checked.review;
    if (checked.problem) {
      await note(site.id, checked.problem);
      redirect(editorPath(customerId, siteId));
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
      redirect(editorPath(customerId, siteId));
    }
  }
  const wixProblem = await wixCodeProblem(database, site, proposal, stored);
  if (wixProblem) {
    await note(site.id, `Staging refused: ${wixProblem}`);
    redirect(editorPath(customerId, siteId));
  }

  const { staged, error } = await stageRevision(database, site, proposal, session.sub);
  if (error) {
    await note(site.id, `Staging refused: ${error}`);
    redirect(previewPath(customerId, proposalId, stored?.id ?? wanted, error));
  }
  if (staged) {
    await note(
      site.id,
      `Ready to publish: ${proposal.message}, revision ${staged.revision.replace(/^rev-/, "").slice(0, 8)}. Nothing is live until you press Publish.`,
    );
  }
  revalidatePath(`/c/${customerId}/preview/${proposalId}`);
  revalidatePath(editorPath(customerId, siteId));
}

/**
 * The same press, from the design window rather than the change page.
 *
 * It is one behaviour: the release builds the branch this change was staged as, and refuses when
 * that branch is not this revision's. Only where the refusal lands differs — here it stays in the
 * editor, with the reason in the chat, instead of opening the change page.
 */
export async function publishRevisionAction(
  customerId: string,
  siteId: string,
  proposalId: string,
  reviewId?: string | null,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  const proposal = await readProposal(database, proposalId);
  /* The form names a site and a change, and both are checked here: a change belonging to another
     site of the same customer is not this site's to publish, and a stale tab must not publish a
     change the workspace has moved past or one that is already decided. */
  if (!proposal || proposal.site_id !== site.id) {
    await note(site.id, "That change is not on this site, so nothing was published.");
    redirect(editorPath(customerId, siteId));
  }
  if (proposal.status !== "proposed") {
    const sentence = `That change is ${proposal.status}, so there is nothing to publish.`;
    await note(site.id, `Publish refused: ${sentence}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(sentence)}`);
  }
  if (!(await isCurrentReview(database, site.id, { kind: "code", id: proposalId }))) {
    const sentence =
      "That change is no longer the one waiting on this site, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Publish refused: ${sentence}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(sentence)}`);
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
    const checked = await checkReview(database, wanted, { siteId: site.id, customerId, proposalId: proposal.id, identity }, refusalMessages);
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
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(problem)}`);
  }
  const wixProblem = await wixCodeProblem(database, site, proposal, stored);
  if (wixProblem) {
    await note(site.id, `Publish refused: ${wixProblem}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(wixProblem)}`);
  }
  if (stored && !(await claimReview(database, site.id, stored.id))) {
    const sentence =
      "That review has already been published or replaced, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Publish refused: ${sentence}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(sentence)}`);
  }

  const result = await enqueuePublish(database, site, {
    review: stored,
    changeId: stored?.change_id ?? null,
    proposalId: proposal.id,
    requestedBy: session.sub,
    pendingNote: `Publishing: ${proposal.message}. I will say here when it is done.`,
  });
  if (result.error) {
    await note(site.id, `Publish refused: ${result.error}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(result.error)}`);
  }
  revalidatePath(editorPath(customerId, siteId));
  revalidatePath(`/c/${customerId}/preview/${proposalId}`);
}

/**
 * The owner's click on "put the site back".
 *
 * A rollback is its own release, at its own revision, asked for here and never automatically. It
 * restores a release that went live before, so the site returns to source a build already proved.
 */
export async function rollbackReleaseAction(customerId: string, siteId: string, releaseId: string): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  const target = await readRelease(database, releaseId);
  if (!target || target.siteId !== site.id) {
    const sentence = "That release is not on this site, so nothing was rolled back.";
    await note(site.id, `Rollback refused: ${sentence}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(sentence)}`);
  }

  const { release, error, operationId } = await rollbackRelease(database, site, target, session.sub);
  if (error) {
    await note(site.id, `Rollback refused: ${error}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(error)}`);
  }
  if (release || operationId) {
    const build = hostedRepo(site) ? "the platform's protected build is putting" : "your site's own build is putting";
    await note(site.id, `Rolling back: ${build} the release from ${target.createdAt.slice(11, 16)} UTC back. I will say when it is live.`);
  }
  revalidatePath(editorPath(customerId, siteId));
}

/**
 * The owner's click on a change to the site's code.
 *
 * The change is a pull request; this merges it and asks the site's own repository to build and
 * publish — the platform runs no build (AGENTS.md). The run takes minutes, so it is watched on the
 * queue and the answer lands in the chat; the card reads the same row. A refusal (no workflow, a
 * conflict) is a sentence, not a dead button.
 */
export async function releaseProposalAction(
  customerId: string,
  siteId: string,
  proposalId: string,
  reviewId?: string | null,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  const proposal = await readProposal(database, proposalId);
  if (!proposal || proposal.site_id !== site.id) {
    await note(site.id, "That change is not on this site, so nothing was published.");
    redirect(editorPath(customerId, siteId));
  }
  if (proposal.status !== "proposed") {
    const sentence = `That change is ${proposal.status}, so there is nothing to publish.`;
    await note(site.id, `Release refused: ${sentence}`);
    redirect(previewPath(customerId, proposalId, reviewIdOf(reviewId), sentence));
  }
  if (!(await isCurrentReview(database, site.id, { kind: "code", id: proposalId }))) {
    const sentence =
      "That change is no longer the one waiting on this site, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Release refused: ${sentence}`);
    redirect(previewPath(customerId, proposalId, reviewIdOf(reviewId), sentence));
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
    const checked = await checkReview(database, wanted, { siteId: site.id, customerId, proposalId: proposal.id, identity }, refusalMessages);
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
    await note(site.id, `Release refused: ${problem}`);
    redirect(previewPath(customerId, proposalId, stored?.id ?? wanted, problem));
  }
  const wixProblem = await wixCodeProblem(database, site, proposal, stored);
  if (wixProblem) {
    await note(site.id, `Release refused: ${wixProblem}`);
    redirect(previewPath(customerId, proposalId, stored?.id ?? wanted, wixProblem));
  }
  if (stored && !(await claimReview(database, site.id, stored.id))) {
    const sentence =
      "That review has already been published or replaced, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Release refused: ${sentence}`);
    redirect(previewPath(customerId, proposalId, stored?.id ?? wanted, sentence));
  }

  const result = await enqueuePublish(database, site, {
    review: stored,
    changeId: stored?.change_id ?? null,
    proposalId: proposal.id,
    requestedBy: session.sub,
    pendingNote: `Publishing: ${proposal.message}. I will say here when it is done.`,
  });
  if (result.error) {
    await note(site.id, `Release refused: ${result.error}`);
    redirect(previewPath(customerId, proposalId, stored?.id ?? wanted, result.error));
  }
  revalidatePath(`/c/${customerId}/preview/${proposalId}`);
  revalidatePath(editorPath(customerId, siteId));
}

/**
 * Prepare the current change's native Wix preview again after a transient Wix preview failure.
 *
 * It freezes the same proposal and the same prepared revision again — no new turn, no new
 * revision — and refuses a stale tab, a failure that was not the Wix preview, or a revision the
 * workspace no longer holds as its current prepared one. A conditional claim on the failed review
 * keeps two concurrent presses from creating two reviews.
 */
export async function retryPreviewAction(
  customerId: string,
  siteId: string,
  proposalId: string,
  reviewId?: string | null,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  const proposal = await readProposal(database, proposalId);
  if (!proposal || proposal.site_id !== site.id) {
    await note(site.id, "That change is not on this site, so its preview was not prepared again.");
    redirect(editorPath(customerId, siteId));
  }
  if (proposal.status !== "proposed") {
    await note(site.id, `That change is ${proposal.status}, so there is no preview to prepare again.`);
    redirect(editorPath(customerId, siteId));
  }
  if (!(await isCurrentReview(database, site.id, { kind: "code", id: proposalId }))) {
    await note(
      site.id,
      "That change is no longer the one waiting on this site, so its preview was not prepared again. Look at the change that is waiting now.",
    );
    redirect(editorPath(customerId, siteId));
  }
  const wanted = reviewIdOf(reviewId);
  const result = await retryFailedProposalPreview(database, site, proposal.id, wanted, session.sub);
  revalidatePath(`/c/${customerId}/preview/${proposalId}`);
  revalidatePath(editorPath(customerId, siteId));
  if (result.status === "ready") {
    redirect(previewPath(customerId, proposalId, result.review.id));
  }
  if (result.status === "failed") {
    const sentence = `The native Wix preview could not be prepared again (${result.error.slice(0, 200)}).`;
    await note(site.id, sentence);
    redirect(previewPath(customerId, proposalId, result.reviewId, sentence));
  }
  await note(site.id, `Preview not prepared again: ${result.reason}`);
  redirect(previewPath(customerId, proposalId, result.reviewId ?? wanted, result.reason));
}

/**
 * The owner's explicit retry of a failed or partial publish. Only the unfinished steps run; the
 * operation's stored outcomes skip every external call that already completed, and a stale or
 * conflicting failure is not offered a retry at all.
 */
export async function retryPublishAction(
  customerId: string,
  siteId: string,
  targetId: string,
  reviewId?: string | null,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  const proposal = await readProposal(database, targetId).catch(() => null);
  const pending = proposal ? null : await readPending(database, targetId).catch(() => null);
  if ((!proposal || proposal.site_id !== site.id) && (!pending || pending.site_id !== site.id)) {
    await note(site.id, "That change is not on this site, so nothing was retried.");
    redirect(editorPath(customerId, siteId));
  }
  const wanted = reviewIdOf(reviewId);
  if (pending) {
    const wixProblem = wixPreviewRefusal({ site, kind: "pending" });
    if (wixProblem) {
      await note(site.id, `Retry refused: ${wixProblem}`);
      redirect(previewPath(customerId, targetId, wanted));
    }
  }
  let stored: SiteReview | null = null;
  if (wanted) {
    stored = await linkedReview(database, wanted, {
      siteId: site.id,
      customerId,
      ...(proposal ? { proposalId: proposal.id, ...(proposal.revision?.identity ? {} : {}) } : { changeId: pending!.id }),
    });
    if (!stored) {
      await note(site.id, "That review is not this change's preview, so nothing was retried.");
      redirect(editorPath(customerId, siteId));
    }
  }
  if (proposal) {
    const wixProblem = await wixCodeProblem(database, site, proposal, stored);
    if (wixProblem) {
      await note(site.id, `Retry refused: ${wixProblem}`);
      redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
    }
  }
  if (stored && stored.status !== "failed") {
    await note(site.id, "That review has not failed publishing, so there is nothing to retry.");
    redirect(previewPath(customerId, targetId, stored.id));
  }
  const operation = stored
    ? await latestPublishOperationForReview(database, stored.id)
    : await latestPublishOperationFor(database, {
        changeId: pending?.id ?? null,
        proposalId: proposal?.id ?? null,
      });
  if (!operation || !canRetryOperation(operation)) {
    await note(site.id, "That publish cannot be retried safely. Ask for the change again.");
    redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
  }
  const retried = await retryPublishOperation(database, operation.id);
  if (retried.error) {
    await note(site.id, `Retry refused: ${retried.error}`);
    redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
  }
  const label = proposal?.message ?? pending?.message ?? "your change";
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
    await note(site.id, `Retry refused: the publish could not be queued (${said}).`);
    redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
  }
  revalidatePath(`/c/${customerId}/preview/${targetId}`);
  revalidatePath(editorPath(customerId, siteId));
  redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
}
