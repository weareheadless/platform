"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { applyPending, readPending, withdrawPending } from "@/lib/site-pending";
import { readSiteForCustomer } from "@/lib/sites";
import { readProposal } from "@/lib/code-proposals";
import { startRelease } from "@/lib/site-release";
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

export async function approvePendingAction(customerId: string, siteId: string, changeId: string): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) redirect(editorPath(customerId, siteId));

  const change = await readPending(database, changeId);
  try {
    /* A site we host is undone by restoring the whole site as it was just before this publish,
       so the state it replaces is saved first; a connected site's writes are the undo record. */
    const snapshotId =
      site.provider === "emdash"
        ? await takeSnapshot(database, site, `Before: ${change?.message ?? "an approved change"}`, session.sub)
            .then((saved) => saved.snapshotId)
            .catch(() => null)
        : null;
    const { writes } = await applyPending(database, site, changeId, session.sub);
    await database
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at, undo_writes, snapshot_id) VALUES (?1, ?2, 'assistant', ?3, ?4, ?5, ?6, ?7)")
      .bind(
        crypto.randomUUID(),
        site.id,
        `Approved: ${change?.message ?? "your change"}. It is live on the site now.`,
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
  const proposal = await readProposal(database, proposalId);
  if (!site || !proposal || proposal.site_id !== site.id) redirect(editorPath(customerId, siteId));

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
