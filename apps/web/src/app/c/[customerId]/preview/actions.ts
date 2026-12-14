"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import type { D1Database } from "@/lib/d1";
import { db } from "@/lib/db";
import { writeReviewContent } from "@/lib/review-content";
import { readPreviewState, readSiteAgent } from "@/lib/site-agent-api";
import { applyPending, readPending, withdrawPending } from "@/lib/site-pending";
import { isCurrentReview } from "@/lib/site-review";
import { readSiteForCustomer, type SiteRow } from "@/lib/sites";
import { readProposal } from "@/lib/code-proposals";
import { readRelease, startRelease } from "@/lib/site-release";
import { rollbackRelease, stageRevision } from "@/lib/site-stage";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { takeSnapshot } from "@/lib/snapshots";

/**
 * The owner's approval, and only the owner's: a change prepared on a connected site is applied
 * when she presses the button, never before. Applying replays the calls through the same connector
 * the assistant used, so each write lands in the undo ledger and the chat's Undo reverses it.
 *
 * A refusal is stored as a chat message — the conversation is where she will look — and nothing is
 * applied. A discarded change never reached the provider, so discarding is only a status.
 */
const editorPath = (customerId: string, siteId: string) => `/c/${customerId}/site/${siteId}/edit`;

async function note(siteId: string, body: string): Promise<void> {
  const database = await db();
  await database
    .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
    .bind(crypto.randomUUID(), siteId, body, new Date().toISOString())
    .run();
}

/** One call to the site's own runtime, bounded the way a turn's site calls are (`lib/webmaster.ts`). */
const SITE_CALL_MS = 30_000;

/** Reject after `ms` if `work` has not settled, abandoning the loser so a slow call cannot hold an approval. */
function withTimeout<T>(work: Promise<T>, ms: number, why: string): Promise<T> {
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${why} (${Math.round(ms / 1000)} s)`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Re-freeze the review the site's preview draws, after an approval changed what is published.
 *
 * Approving a held content change publishes words; it moves no source, so the revision the preview
 * draws keeps its identity while the content that revision renders is exactly what changed. The
 * review beside it is frozen against that identity (`lib/review-content.ts`), so without writing it
 * again the window keeps showing the words from before the press under the same source revision.
 *
 * The identity is the workspace's own answer for the revision it is serving — the same identity the
 * frame draws when it draws a revision, asked for and never invented here. A site with no workspace,
 * or one holding no prepared revision, is skipped silently: there is no review to re-freeze.
 *
 * The change is already live by the time this runs, so nothing here may decide the approval. A
 * refresh that is slow, refused or cannot read the site is one log line, and the owner still sees
 * the approval succeed. It writes only the review's content: no prepare, no rebuild, no publish,
 * and the source revision is untouched. Idempotent by content — the same published content names
 * the same digest, so a second run writes bytes the runtime already holds.
 */
async function refreshReviewContent(database: D1Database, site: SiteRow): Promise<void> {
  try {
    const agent = await readSiteAgent(database, site.id);
    if (!agent) return;
    const preview = await withTimeout(readPreviewState(agent), SITE_CALL_MS, "asking the workspace which revision it serves");
    // A revision still being built has no content to take (the runtime refuses it), so the one being
    // served is what the window is drawing and what is re-frozen.
    const identity = preview?.state === "prepared" ? preview.identity : preview?.serving;
    if (!identity) return;
    await withTimeout(writeReviewContent(database, site, identity), SITE_CALL_MS, "freezing this review's content");
  } catch (error) {
    console.error(`[preview] ${site.id} was approved, but the review's content could not be refreshed`, error);
  }
}

export async function approvePendingAction(customerId: string, siteId: string, changeId: string): Promise<void> {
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
  let applied = false;
  try {
    /* A site we host is undone by restoring the whole site as it was just before this publish,
       so the state it replaces is saved first; a connected site's writes are the undo record. */
    const snapshotId =
      site.provider === "emdash"
        ? await takeSnapshot(database, site, `Before: ${change.message}`, session.sub)
            .then((saved) => saved.snapshotId)
            .catch(() => null)
        : null;
    const { writes } = await applyPending(database, site, changeId, session.sub);
    applied = true;
    await database
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at, undo_writes, snapshot_id) VALUES (?1, ?2, 'assistant', ?3, ?4, ?5, ?6, ?7)")
      .bind(
        crypto.randomUUID(),
        site.id,
        `Approved: ${change.message}. It is live on the site now.`,
        "webmaster",
        new Date().toISOString(),
        writes.length ? JSON.stringify(writes) : null,
        snapshotId,
      )
      .run();
  } catch (error) {
    console.error("[preview] approve failed", error);
    await note(site.id, `That change was not applied, and nothing on your live site moved. (${error instanceof Error ? error.message.slice(0, 200) : "unknown error"})`);
  }
  /* The published words moved, the source did not: the review beside the window is frozen against
     the source revision, so it is written again from what the site serves now. After the approval,
     never part of it — the change is live whether or not this succeeds. */
  if (applied) await refreshReviewContent(database, site);
  revalidatePath(`/c/${customerId}/preview/${changeId}`);
  revalidatePath(editorPath(customerId, siteId));
  redirect(editorPath(customerId, siteId));
}

export async function discardPendingAction(customerId: string, siteId: string, changeId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));
  await withdrawPending(database, site, changeId);
  await note(site.id, "Discarded: that change was never applied, so your site is exactly as it was.");
  revalidatePath(editorPath(customerId, siteId));
  redirect(editorPath(customerId, siteId));
}

/**
 * The owner's click on "stage": commit the prepared revision she is looking at, so a release can
 * build exactly it. Nothing is merged, dispatched or deployed — a branch is written and its review
 * opened, and the press that publishes is a separate act.
 */
export async function stageRevisionAction(customerId: string, siteId: string, proposalId: string): Promise<void> {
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

  const { staged, error } = await stageRevision(database, site, proposal, session.sub);
  if (error) {
    await note(site.id, `Staging refused: ${error}`);
    redirect(`/c/${customerId}/preview/${proposalId}?refused=${encodeURIComponent(error)}`);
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
export async function publishRevisionAction(customerId: string, siteId: string, proposalId: string): Promise<void> {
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

  const { release, error } = await startRelease(database, site, proposal, session.sub);
  if (error) {
    await note(site.id, `Publish refused: ${error}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(error)}`);
  }
  if (release) {
    await note(site.id, `Publishing: ${proposal.message}. Your site's own build is running; I will say when it is live.`);
    await enqueueSiteJob({ kind: "release-watch", siteId: site.id, releaseId: release.id, proposalId: proposal.id }).catch((error) => {
      console.error("[preview] release watch", error);
    });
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
  const target = await readRelease(database, releaseId);
  if (!site || !target || target.siteId !== site.id) redirect(editorPath(customerId, siteId));

  const { release, error } = await rollbackRelease(database, site, target, session.sub);
  if (error) {
    await note(site.id, `Rollback refused: ${error}`);
    redirect(`${editorPath(customerId, siteId)}?refused=${encodeURIComponent(error)}`);
  }
  if (release) {
    await note(site.id, `Rolling back: your site's own build is putting the release from ${target.createdAt.slice(11, 16)} UTC back. I will say when it is live.`);
    await enqueueSiteJob({ kind: "release-watch", siteId: site.id, releaseId: release.id, proposalId: "" }).catch((error) => {
      console.error("[preview] rollback watch", error);
    });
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
export async function releaseProposalAction(customerId: string, siteId: string, proposalId: string): Promise<void> {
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
    redirect(`/c/${customerId}/preview/${proposalId}?refused=${encodeURIComponent(sentence)}`);
  }
  if (!(await isCurrentReview(database, site.id, { kind: "code", id: proposalId }))) {
    const sentence =
      "That change is no longer the one waiting on this site, so nothing was published. Look at the change that is waiting now.";
    await note(site.id, `Release refused: ${sentence}`);
    redirect(`/c/${customerId}/preview/${proposalId}?refused=${encodeURIComponent(sentence)}`);
  }

  const { release, error } = await startRelease(database, site, proposal, session.sub);
  if (error) {
    await note(site.id, `Release refused: ${error}`);
    redirect(`/c/${customerId}/preview/${proposalId}?refused=${encodeURIComponent(error)}`);
  } else if (release) {
    await note(site.id, `Releasing: ${proposal.message}. Your site's own build is running; I will say when it is live.`);
    await enqueueSiteJob({ kind: "release-watch", siteId: site.id, releaseId: release.id, proposalId: proposal.id }).catch((error) => {
      console.error("[preview] release watch", error);
    });
  }
  revalidatePath(`/c/${customerId}/preview/${proposalId}`);
  revalidatePath(editorPath(customerId, siteId));
}
