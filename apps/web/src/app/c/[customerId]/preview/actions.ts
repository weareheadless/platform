"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  claimReview,
  linkedReview,
  reviewRefForChange,
  settleReview,
  type SiteReview,
} from "@/lib/site-reviews";
import { isCurrentReview } from "@/lib/site-review";
import { readSiteForCustomer } from "@/lib/sites";
import { readProposal } from "@/lib/code-proposals";
import { readRelease } from "@/lib/site-release";
import { rollbackRelease } from "@/lib/site-stage";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { readSiteAgent, workspaceCall } from "@/lib/site-agent-api";
import { siteHosting } from "@/lib/publish-grants";
import {
  cancelQueuedOperation,
  canRetryOperation,
  latestPublishOperationFor,
  latestPublishOperationForReview,
  retryPublishOperation,
} from "@/lib/publish-operations";
import {
  checkReview,
  editorPath,
  enqueuePublish,
  hostedRepo,
  note,
  previewPath,
  publishChange,
  reviewIdOf,
  stageChange,
} from "@/lib/site-press";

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
  const result = await stageChange(database, site, proposalId, reviewId ?? null, session.sub);
  if ("refused" in result) {
    if (result.where === "preview") {
      redirect(previewPath(customerId, proposalId, result.reviewId ?? reviewIdOf(reviewId), result.refused));
    }
    redirect(editorPath(customerId, siteId));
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
  const result = await publishChange(database, site, proposalId, reviewId ?? null, session.sub);
  if ("refused" in result) {
    const base = editorPath(customerId, siteId);
    redirect(result.inQuery ? `${base}?refused=${encodeURIComponent(result.refused)}` : base);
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
  if (stored && !(await claimReview(database, site.id, stored.id))) {
    const sentence =
      "That review has already been published or replaced, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Release refused: ${sentence}`);
    redirect(previewPath(customerId, proposalId, stored?.id ?? wanted, sentence));
  }

  const result = await enqueuePublish(database, site, {
    review: stored,
    changeId: null,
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
  if (!proposal || proposal.site_id !== site.id) {
    await note(site.id, "That change is not on this site, so nothing was retried.");
    redirect(editorPath(customerId, siteId));
  }
  const wanted = reviewIdOf(reviewId);
  let stored: SiteReview | null = null;
  if (wanted) {
    stored = await linkedReview(database, wanted, {
      siteId: site.id,
      customerId,
      proposalId: proposal.id,
    });
    if (!stored) {
      await note(site.id, "That review is not this change's preview, so nothing was retried.");
      redirect(editorPath(customerId, siteId));
    }
  }
  if (stored && stored.status !== "failed") {
    await note(site.id, "That review has not failed publishing, so there is nothing to retry.");
    redirect(previewPath(customerId, targetId, stored.id));
  }
  const operation = stored
    ? await latestPublishOperationForReview(database, stored.id)
    : await latestPublishOperationFor(database, { proposalId: proposal.id });
  if (!operation || !canRetryOperation(operation)) {
    await note(site.id, "That publish cannot be retried safely. Ask for the change again.");
    redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
  }
  const retried = await retryPublishOperation(database, operation.id);
  if (retried.error) {
    await note(site.id, `Retry refused: ${retried.error}`);
    redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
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
    await note(site.id, `Retry refused: the publish could not be queued (${said}).`);
    redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
  }
  revalidatePath(`/c/${customerId}/preview/${targetId}`);
  revalidatePath(editorPath(customerId, siteId));
  redirect(previewPath(customerId, targetId, stored?.id ?? wanted));
}

/**
 * The owner/operator's explicit request to refresh a worker-hosted site's preview D1 snapshot.
 *
 * This is the only trigger for a D1 export: neither a wake nor the first `/live` starts one (an
 * export locks the database while the site's own crons write). The workspace stops its live
 * server, exports and imports the snapshot into the tenant's container, and the next `/live`
 * request starts the runtime from the new copy. A failed refresh keeps the previous snapshot.
 */
export async function refreshPreviewDataAction(
  customerId: string,
  siteId: string,
  proposalId: string,
  reviewId?: string | null,
): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  const wantedReviewId = reviewIdOf(reviewId);
  if (!site) redirect(editorPath(customerId, siteId));
  if (siteHosting(site) !== "worker") {
    redirect(previewPath(customerId, proposalId, wantedReviewId, "Preview data refresh is only available for worker-hosted sites."));
  }
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) {
    redirect(previewPath(customerId, proposalId, wantedReviewId, "The site's workspace is not connected, so the preview data cannot be refreshed."));
  }
  let answer: Response;
  try {
    answer = await workspaceCall(`${agent.baseUrl}/d1/refresh`, agent.token, {
      method: "POST",
      body: {},
      timeout: 900_000,
    });
  } catch (error) {
    console.error(`[preview] ${site.id} d1 refresh failed`, error);
    redirect(previewPath(customerId, proposalId, wantedReviewId, "The preview data could not be refreshed: the workspace did not answer."));
  }
  if (!answer.ok) {
    const said = (await answer.json().catch(() => null)) as { error?: unknown } | null;
    const detail =
      typeof said?.error === "string" && said.error.trim()
        ? said.error.trim().slice(0, 240)
        : `the workspace answered ${answer.status}`;
    redirect(previewPath(customerId, proposalId, wantedReviewId, `The preview data could not be refreshed: ${detail}`));
  }
  revalidatePath(`/c/${customerId}/preview/${proposalId}`);
  const base = previewPath(customerId, proposalId, wantedReviewId);
  redirect(`${base}${base.includes("?") ? "&" : "?"}refreshed=1`);
}
