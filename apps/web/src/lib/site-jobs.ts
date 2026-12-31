/**
 * The work that outlives a request: making a site, its first build, and one chat turn.
 *
 * All three used to run inside the request the owner's page made. Measured: such a request is
 * cut at about thirty seconds — the same build that takes 34–60 s from a plain client was killed
 * mid-way from a page, leaving a half-built site and no answer, so the chat waited on a reply
 * nobody would write. A chat turn runs model rounds for up to four minutes, so the composer's
 * request was cut too: the send button greyed out and the owner's message looked ignored while
 * the turn went on to write its answer, or did not. A Cloudflare queue message has fifteen
 * minutes, is retried when it fails, and does not care whether the owner's tab is still open.
 *
 * The page posts, the action enqueues, and the page polls the site's own row and conversation:
 * the owner sees each step either way. `SITE_JOBS` is a queue binding (wrangler.jsonc); without
 * it (a test, a plain call) the work runs here instead, so nothing silently stops happening.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";

import { carriedConversation } from "./agent";
import { db } from "./db";
import { uploadOwnerPhotos } from "./owner-media";
import { readIntake, readProfileForSite } from "./profile";
import { readProposal } from "./code-proposals";
import { runPublishOperation } from "./publish-operations";
import { processDueTenantProvisioning } from "./tenant-provisioning";
import { readRelease, refreshRelease } from "./site-release";
import { runMediaAnalysisJob } from "./media-analysis";
import { claimFirstBuild, readSiteById, runSiteCreation } from "./sites";
import type { D1Database } from "./d1";
import { runIngestBatchJob, runIngestMediaJob, type IngestJob } from "./ingest/runner";
import { collectChatTurn, firstBuildTurn, resumeProposalReviewRecord, runChatTurn, setProgress, type ChatFollowUp } from "./webmaster";

export type SiteJob =
  | { kind: "specialist-turn"; siteId: string; turnId: string; attempt: string }
  | { kind: "site-create"; siteId: string }
  | { kind: "first-build"; siteId: string; author: string }
  | { kind: "chat-turn"; siteId: string; author: string; messageId: string }
  /** The turn outlived the job that sent it: read its answer back from the workspace. */
  | {
      kind: "chat-collect";
      siteId: string;
      author: string;
      messageId: string;
      conversationId: number;
      jobId: number | null;
      shippedAt: number;
      attempt: number;
    }
  /** A release was started; wait for the site's build to answer and say so in the chat. */
  | { kind: "release-watch"; siteId: string; releaseId: string; proposalId: string }
  /** One durable publish operation: CMS writes and/or a code release under one approval. */
  | { kind: "publish-review"; siteId: string; operationId: string }
  /** A workspace revision was still preparing; record its code review once it is prepared or the bound is spent. */
  | { kind: "review-record"; siteId: string; proposalId: string; identity: string; attempt: number }
  /** Run the due tenant provisioning steps for one customer (CrawlSEO project/site). */
  | { kind: "tenant-provision"; customerId: string }
  | { kind: "media-analysis"; siteId: string; mediaId: string }
  /** One accepted ingestion batch: write its accepted items through the site's MCP. */
  | { kind: "ingest-batch"; siteId: string; batchId: string }
  /** One accepted item's media: fetch or intake bytes, verify, dedupe and attach. */
  | {
      kind: "ingest-media";
      siteId: string;
      batchId: string;
      itemIndex: number;
      externalId: string;
      revision: number;
    };

/**
 * A queue message is only run when it is one of ours. The queue is shared with content jobs, and
 * an unknown kind must be rejected — never fall through to a site build.
 */
export function isSiteJobMessage(body: unknown): body is SiteJob {
  if (!body || typeof body !== "object") return false;
  const value = body as Record<string, unknown>;
  if (value.kind === "tenant-provision") return typeof value.customerId === "string" && Boolean(value.customerId);
  if (typeof value.siteId !== "string" || !value.siteId) return false;
  if (value.kind === "specialist-turn") return typeof value.turnId === "string" && !!value.turnId &&
    typeof value.attempt === "string" && !!value.attempt;
  if (value.kind === "site-create") return true;
  if (value.kind === "media-analysis") return typeof value.mediaId === "string" && Boolean(value.mediaId);
  if (value.kind === "ingest-batch") return typeof value.batchId === "string" && Boolean(value.batchId);
  if (value.kind === "ingest-media") {
    return (
      typeof value.batchId === "string" &&
      Boolean(value.batchId) &&
      typeof value.itemIndex === "number" &&
      Number.isInteger(value.itemIndex) &&
      value.itemIndex >= 0 &&
      typeof value.externalId === "string" &&
      Boolean(value.externalId) &&
      typeof value.revision === "number" &&
      Number.isInteger(value.revision) &&
      value.revision > 0
    );
  }
  if (value.kind === "first-build") return typeof value.author === "string" && Boolean(value.author);
  if (value.kind === "chat-turn") {
    return typeof value.author === "string" && Boolean(value.author) && typeof value.messageId === "string" && Boolean(value.messageId);
  }
  if (value.kind === "release-watch") {
    /* A rollback restores a release rather than publishing a change, so it watches a release with
       no proposal; an empty proposal id is a shape, not a missing field. */
    return typeof value.releaseId === "string" && Boolean(value.releaseId) && typeof value.proposalId === "string";
  }
  if (value.kind === "publish-review") {
    return typeof value.operationId === "string" && Boolean(value.operationId);
  }
  if (value.kind === "review-record") {
    return (
      typeof value.proposalId === "string" &&
      Boolean(value.proposalId) &&
      typeof value.identity === "string" &&
      Boolean(value.identity) &&
      typeof value.attempt === "number" &&
      Number.isInteger(value.attempt) &&
      value.attempt >= 0
    );
  }
  if (value.kind === "chat-collect") {
    return (
      typeof value.author === "string" &&
      Boolean(value.author) &&
      typeof value.messageId === "string" &&
      Boolean(value.messageId) &&
      typeof value.conversationId === "number" &&
      Number.isFinite(value.conversationId) &&
      (value.jobId === null || typeof value.jobId === "number") &&
      typeof value.shippedAt === "number" &&
      typeof value.attempt === "number"
    );
  }
  return false;
}

/**
 * Watch the site's own build until it answers, then say what happened in the conversation.
 *
 * The release click cannot answer: the build takes minutes, and the owner's request is over in
 * milliseconds. So the click starts the run and this job waits on it, and the chat learns the
 * outcome without anyone asking. A build that outlives the wait is left as "building", because a
 * slow builder is not a failure.
 */
async function watchRelease(database: D1Database, siteId: string, releaseId: string, proposalId: string, maxWaitMs = 10 * 60_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  let release = await readRelease(database, releaseId);
  while (release && release.state !== "succeeded" && release.state !== "failed" && Date.now() < deadline) {
    if (maxWaitMs <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    release = await refreshRelease(database, release);
  }
  if (!release) return;
  const proposal = proposalId ? await readProposal(database, proposalId).catch(() => null) : null;
  const what = proposal?.message ?? "your change";
  const at = (release.finishedAt ?? release.createdAt).slice(11, 16);
  const sourceRestored = (release.detail ?? "").toLowerCase().includes("source restored, not live");
  const body =
    release.kind === "rollback"
      ? release.state === "succeeded"
        ? `Put back: your site is on the release from earlier, published by its own build at ${at} UTC.`
        : release.state === "failed"
          ? sourceRestored
            ? `The rollback is not live: ${release.detail}`
            : `The rollback did not go live: ${release.detail ?? "the build failed"}. Your site is unchanged.`
          : `The rollback is still building. Your site is unchanged until that build finishes.`
      : release.state === "succeeded"
        ? `Released: ${what}. The site's own build published it — live at ${at} UTC.`
        : release.state === "failed"
          ? `The release of "${what}" did not go live: ${release.detail ?? "the build failed"}. The site is unchanged.`
          : `The release of "${what}" is still building. The change is not live until the build finishes.`;
  await database
    .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
    .bind(crypto.randomUUID(), siteId, body, new Date().toISOString())
    .run();
}

/**
 * How long the collecting jobs keep asking for a turn that outlived the job that sent it. The
 * workspace's own budget for a turn is `turn_timeout_seconds` (instances/platform/workspace.yaml,
 * 30 min), and `shippedAt` is when the sending job stopped waiting — a couple of minutes in — so
 * this covers the whole of it with room to read the answer back. It is not a budget for the work:
 * past it the workspace has already answered or failed in its own words, and the read path makes
 * the conversation honest (lib/webmaster.ts).
 */
const COLLECT_UNTIL_MS = 35 * 60_000;
/** How long a collecting job waits before asking again. The workspace stores its job as it runs,
 *  so this is the gap between the answer existing and the chat showing it. Five seconds, not
 *  fifteen: a minor change now answers in about a minute, and fifteen seconds of dead wait at the
 *  end of it was a fifth of the wait. */
const COLLECT_DELAY_S = 5;

/** The binding the queue is reached through. `delaySeconds` is how a collecting job waits its turn. */
type SiteQueue = { send(body: SiteJob, options?: { delaySeconds?: number }): Promise<unknown> };

/** Hand the rest of a turn to its own queue message: no request waits for a whole turn. */
async function scheduleChatCollect(
  turn: { siteId: string; author: string; messageId: string; followUp: ChatFollowUp },
  attempt: number,
  delaySeconds: number,
): Promise<void> {
  let queue: SiteQueue | undefined;
  try {
    const { env } = await getCloudflareContext({ async: true });
    queue = (env as unknown as { SITE_JOBS?: SiteQueue }).SITE_JOBS;
  } catch (error) {
    /* No Worker context (a plain call): nothing to schedule. The conversation is made honest by the
       read path once the turn's own window is gone, rather than by a loop here. */
    console.error("[jobs] no queue to hand the rest of the turn to", error);
  }
  /* Without a queue (a test, a plain call) the message was sent and read inline; there is nothing
     to schedule, and looping here would be the infinite turn this replaced. */
  if (!queue) return;
  const next: SiteJob = {
    kind: "chat-collect",
    siteId: turn.siteId,
    author: turn.author,
    messageId: turn.messageId,
    conversationId: turn.followUp.conversationId,
    jobId: turn.followUp.jobId,
    shippedAt: turn.followUp.shippedAt,
    attempt,
  };
  await queue.send(next, { delaySeconds });
}

type QueueBinding = { send(body: SiteJob, options?: { delaySeconds?: number }): Promise<unknown> };

/** Re-send a job after a delay; used when a duplicate delivery must wait for a live lease to expire. */
async function rescheduleSiteJob(job: SiteJob, delaySeconds: number): Promise<void> {
  let queue: SiteQueue | undefined;
  try {
    const { env } = await getCloudflareContext({ async: true });
    queue = (env as unknown as { SITE_JOBS?: SiteQueue }).SITE_JOBS;
  } catch (error) {
    console.error("[jobs] no queue to reschedule the publish", error);
    throw error;
  }
  /* Without a queue the current delivery must fail so the platform retries it, never ack it away. */
  if (!queue) throw new Error("[jobs] no queue to reschedule the publish");
  await queue.send(job, { delaySeconds });
}

/** Send one job, or — with no queue configured — do it now unless the caller needs a delayed follow-up. */
export async function enqueueSiteJob(
  job: SiteJob,
  options: { database?: D1Database; delaySeconds?: number; inline?: boolean } = {},
): Promise<"queued" | "done"> {
  let queue: QueueBinding | undefined;
  try {
    const { env } = await getCloudflareContext({ async: true });
    queue = (env as unknown as { SITE_JOBS?: QueueBinding }).SITE_JOBS;
  } catch {
    /* No Worker context (a test, a plain call): run the job here instead of failing the enqueue. */
    queue = undefined;
  }
  if (queue) {
    if (options.delaySeconds !== undefined) await queue.send(job, { delaySeconds: options.delaySeconds });
    else await queue.send(job);
    return "queued";
  }
  if (options.inline === false) return "done";
  await runSiteJob(job, { inline: true, database: options.database });
  return "done";
}

/**
 * Hand ingestion follow-up work (`ingest-batch` / `ingest-media`) to the shared queue, or run
 * it in-process when no queue is configured and no delayed retry was requested. Delayed retries
 * without a queue are left to the caller's next explicit run/sweep so they never become a hot loop.
 */
export async function enqueueIngestJob(
  job: IngestJob,
  options: { database?: D1Database; delaySeconds?: number } = {},
): Promise<"queued" | "done"> {
  let queue: QueueBinding | undefined;
  try {
    const { env } = await getCloudflareContext({ async: true });
    queue = (env as unknown as { SITE_JOBS?: QueueBinding }).SITE_JOBS;
  } catch {
    queue = undefined;
  }
  if (queue) {
    if (options.delaySeconds !== undefined) await queue.send(job as SiteJob, { delaySeconds: options.delaySeconds });
    else await queue.send(job as SiteJob);
    return "queued";
  }
  if (options.delaySeconds !== undefined) return "done";
  if (!options.database) return "done";
  const database = options.database;
  const enqueue = (next: IngestJob, opts?: { delaySeconds?: number }) =>
    enqueueIngestJob(next, { database, delaySeconds: opts?.delaySeconds });
  if (job.kind === "ingest-batch") await runIngestBatchJob(database, job.batchId, { enqueue });
  else await runIngestMediaJob(database, job, { enqueue });
  return "done";
}

/**
 * Run one job. Every kind claims its own row (the brief for a build, the row's step for a
 * creation, the message and its answer for a turn), so a retried message — or a second one —
 * finds the work already taken and does nothing.
 */
export async function runSiteJob(job: SiteJob, options: { inline?: boolean; database?: D1Database } = {}): Promise<void> {
  const database = options.database ?? (await db());
  if (job.kind === "specialist-turn") {
    const { answerSpecialist } = await import("./specialist-reply");
    return answerSpecialist(database, job);
  }
  if (job.kind === "tenant-provision") {
    await processDueTenantProvisioning(database, job.customerId);
    return;
  }
  if (job.kind === "site-create") {
    await runSiteCreation(job.siteId);
    return;
  }
  if (job.kind === "ingest-batch" || job.kind === "ingest-media") {
    const enqueue = (next: IngestJob, options?: { delaySeconds?: number }) =>
      enqueueIngestJob(next, { database, delaySeconds: options?.delaySeconds });
    if (job.kind === "ingest-batch") await runIngestBatchJob(database, job.batchId, { enqueue });
    else await runIngestMediaJob(database, job, { enqueue });
    return;
  }
  if (job.kind === "publish-review") {
    await runPublishOperation(database, job.operationId, {
      enqueue: (next) => enqueueSiteJob(next as SiteJob, { database }),
      onBusy: options.inline
        ? undefined
        : async (retryAfterMs) => {
            /* Another delivery owns an unexpired lease. Do not ack the work away: put a delayed
               copy back on the queue so a crashed runner is picked up once its lease expires. */
            const delaySeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
            await rescheduleSiteJob(job, delaySeconds);
          },
      reschedule: options.inline
        ? undefined
        : async (retryAfterMs) => {
            /* The rollback dispatch is unresolved and the operation stays active: keep checking
               until the exact run can be reconciled, without freeing the site for another press. */
            const delaySeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
            await rescheduleSiteJob(job, delaySeconds);
          },
    });
    return;
  }
  const site = await readSiteById(database, job.siteId);
  if (!site || site.status !== "ready") return;
  if (job.kind === "media-analysis") {
    const profile = await readProfileForSite(database, site.id);
    await runMediaAnalysisJob(database, site, job.mediaId, { language: profile?.language ?? "en" });
    return;
  }
  if (job.kind === "release-watch") {
    await watchRelease(database, site.id, job.releaseId, job.proposalId, options.inline ? 0 : 10 * 60_000);
    return;
  }
  if (job.kind === "review-record") {
    await resumeProposalReviewRecord(database, site, job.proposalId, job.identity, job.attempt);
    return;
  }
  if (job.kind === "chat-turn") {
    // The message and its answer are the claim: an answered message is left alone. A turn needs
    // the conversation, not the brief the first build was handed.
    const followUp = await runChatTurn(database, site, job.messageId, job.author);
    /* The workspace is still working on it. The job that took the click gives the turn to its own
       message, so nothing here waits on a turn that may run for as long as the workspace allows:
       the collecting job reads the answer and writes it into the conversation. */
    if (followUp) await scheduleChatCollect({ siteId: site.id, author: job.author, messageId: job.messageId, followUp }, 0, COLLECT_DELAY_S);
    return;
  }
  if (job.kind === "chat-collect") {
    const outcome = await collectChatTurn(
      database,
      site,
      job.messageId,
      job.author,
      { conversationId: job.conversationId, jobId: job.jobId, shippedAt: job.shippedAt },
      job.attempt,
    );
    if (outcome !== "waiting") return;
    if (Date.now() < job.shippedAt + COLLECT_UNTIL_MS) {
      await scheduleChatCollect(
        {
          siteId: site.id,
          author: job.author,
          messageId: job.messageId,
          followUp: { conversationId: job.conversationId, jobId: job.jobId, shippedAt: job.shippedAt },
        },
        job.attempt + 1,
        COLLECT_DELAY_S,
      );
      return;
    }
    /* The workspace has had its whole budget and the conversation still says "running". Nothing is
       waiting on it any more, so the line comes off: the read path then answers the owner's message
       in words (lib/webmaster.ts, answerCutOffTurn) instead of the chat showing a spinner for good. */
    await setProgress(database, job.messageId, "").catch(() => {});
    return;
  }
  if (!site.brief) return;
  // Gate on the untouched-template check and the one atomic claim: the brief alone matches an
  // imported site too, and a first build over imported content rewrote Astrid's catalogue.
  if (!(await claimFirstBuild(database, site))) return;
  // The owner's own photos go into the site's media first, so the writers can put them on the
  // pages instead of stock ones. Their exact values are added to what the writers read.
  const profile = await readProfileForSite(database, site.id);
  const photos = profile ? await uploadOwnerPhotos(database, site, profile.photos).catch((error) => {
    console.error("[jobs] owner photos", error);
    return "";
  }) : "";
  // The conversation the owner already had is the beginning of this one: the build answers into
  // it instead of greeting them in an empty chat.
  const carried = profile ? carriedConversation(await readIntake(database, profile.id)) : [];
  await firstBuildTurn(database, site, site.brief, job.author, site.brief + photos, carried);
}
