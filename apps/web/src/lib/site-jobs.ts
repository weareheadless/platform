/**
 * The two pieces of work that outlive a request: making a site, and its first build.
 *
 * Both used to run inside the request the owner's page made. Measured: such a request is cut at
 * about thirty seconds — the same build that takes 34–60 s from a plain client was killed
 * mid-way from a page, leaving a half-built site and no answer, so the chat waited on a reply
 * nobody would write. A Cloudflare queue message has fifteen minutes, is retried when it fails,
 * and does not care whether the owner's tab is still open.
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
import { claimBrief, readSiteById, runSiteCreation } from "./sites";
import { firstBuildTurn } from "./webmaster";

export type SiteJob = { kind: "site-create"; siteId: string } | { kind: "first-build"; siteId: string; author: string };

/**
 * A queue message is only run when it is one of ours. The queue is shared with content jobs, and
 * an unknown kind must be rejected — never fall through to a site build.
 */
export function isSiteJobMessage(body: unknown): body is SiteJob {
  if (!body || typeof body !== "object") return false;
  const value = body as Record<string, unknown>;
  if (typeof value.siteId !== "string" || !value.siteId) return false;
  if (value.kind === "site-create") return true;
  if (value.kind === "first-build") return typeof value.author === "string" && Boolean(value.author);
  return false;
}

type QueueBinding = { send(body: SiteJob): Promise<unknown> };

/** Send one job, or — with no queue configured — do it now. */
export async function enqueueSiteJob(job: SiteJob): Promise<"queued" | "done"> {
  const { env } = await getCloudflareContext({ async: true });
  const queue = (env as unknown as { SITE_JOBS?: QueueBinding }).SITE_JOBS;
  if (queue) {
    await queue.send(job);
    return "queued";
  }
  await runSiteJob(job);
  return "done";
}

/**
 * Run one job. Both kinds claim their own row (the brief for a build, the row's step for a
 * creation), so a retried message — or a second one — finds the work already taken and does
 * nothing.
 */
export async function runSiteJob(job: SiteJob): Promise<void> {
  const database = await db();
  if (job.kind === "site-create") {
    await runSiteCreation(job.siteId);
    return;
  }
  const site = await readSiteById(database, job.siteId);
  if (!site || site.status !== "ready" || !site.brief) return;
  if (!(await claimBrief(database, site.id))) return;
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
