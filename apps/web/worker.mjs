/**
 * The Worker entry: OpenNext's fetch handler, plus the queue that runs the work too long for a
 * request, and the one scheduled sweep that content jobs will share when it is activated.
 *
 * Creating a site and its first build take longer than the ~30 s a page's request survives
 * (measured), so the page enqueues them and polls. `wrangler.jsonc` names this file as `main`;
 * it re-exports what OpenNext built. It is .mjs so the app's type check never parses the built
 * worker it imports.
 *
 * The queue carries two discriminated kinds: site work and content-job work. A message is only
 * run when its kind and version validate; an unknown message is logged and acked, never treated
 * as a site build. One clock admits destination-free article drafts only.
 *
 * Two platform details, both learned the hard way:
 * - The queue handler belongs on the **default export**. A named `queue` export is not seen, and
 *   attaching a consumer then fails with "Queue handler is missing".
 * - The app reads its bindings through a context that only exists inside
 *   `runWithCloudflareRequestContext`, so the job runs inside it, with a synthetic request. The
 *   context is a getter over an AsyncLocalStorage and cannot be assigned directly.
 */
import openNext from "./.open-next/worker.js";
import { runWithCloudflareRequestContext } from "./.open-next/cloudflare/init.js";

const SYNTHETIC_REQUEST = "https://app.weareheadless.com/_jobs";

/** The Worker's default export: OpenNext's handler plus the queue and the sweep. */
const worker = {
  ...openNext,

  /** One job per message, run to the end. */
  async queue(batch, env, ctx) {
    const [{ runSiteJob, isSiteJobMessage }, { isContentJobMessage, runContentJob, defaultContentJobDeps, GENERATION_POLL_DELAY_SECONDS }] = await Promise.all([
      import("./src/lib/site-jobs.ts"),
      import("./src/lib/content-jobs.ts"),
    ]);
    const { db } = await import("./src/lib/db.ts");
    for (const message of batch.messages) {
      const body = message.body;
      try {
        if (isContentJobMessage(body)) {
          await runWithCloudflareRequestContext(new Request(SYNTHETIC_REQUEST), env, ctx, async () => {
            const database = await db();
            const result = await runContentJob(database, body, defaultContentJobDeps(database));
            // Editorial may still be generating; the execution keeps its lease and is re-queued
            // after a pause, so observing never becomes a second generation and never becomes a
            // hot loop of Worker invocations either.
            if (result.state === "running" && body.leaseOwner) {
              const queue = env.SITE_JOBS;
              if (queue) await queue.send({ ...body, leaseOwner: body.leaseOwner }, { delaySeconds: result.delaySeconds ?? GENERATION_POLL_DELAY_SECONDS });
            }
          });
          message.ack();
          continue;
        }
        if (isSiteJobMessage(body)) {
          await runWithCloudflareRequestContext(new Request(SYNTHETIC_REQUEST), env, ctx, () => runSiteJob(body));
          message.ack();
          continue;
        }
        // Unknown or malformed: reject it explicitly rather than running a site build with it.
        console.error("[jobs] unknown queue message", body);
        message.ack();
      } catch (error) {
        // A retry, not a silent drop: the row still says the work is pending, so the next attempt
        // picks it up, and after the last one the work reads as failed with the reason on it.
        console.error("[jobs] failed", body, error);
        message.retry({ delaySeconds: 30 });
      }
    }
  },

  /** Admission and lease recovery only. The existing queue owns execution. */
  async scheduled(controller, env, ctx) {
    await runWithCloudflareRequestContext(new Request(SYNTHETIC_REQUEST), env, ctx, async () => {
      const [
        { recoverExpiredExecutions, dispatchContentJob },
        { db },
        { sweepScheduledDrafts },
        { sweepMarketResearch },
        { sweepTenantProvisioning },
        { sweepMailForwarding },
        { sweepStalePublishGrants },
        { sweepSiteStagedAssets },
        { sweepIngestBatches, sweepIngestIntake, sweepIngestMediaGc },
        { sweepIngestRetention },
        { productionEvidenceProviderClient },
        { setting, requireSetting },
        { runReconciler },
        { sweepHubDeliveries },
        { checkSites },
      ] = await Promise.all([
        import("./src/lib/content-jobs.ts"),
        import("./src/lib/db.ts"),
        import("./src/lib/scheduled-drafts.ts"),
        import("./src/lib/market-research.ts"),
        import("./src/lib/tenant-provisioning.ts"),
        import("./src/lib/site-mail-forwarding.ts"),
        import("./src/lib/publish-grants.ts"),
        import("./src/lib/site-assets-ops.ts"),
        import("./src/lib/ingest/runner.ts"),
        import("./src/lib/ingest/retention.ts"),
        import("./src/lib/evidence-client.ts"),
        import("./src/lib/env.ts"),
        import("./src/lib/reconciler.ts"),
        import("./src/lib/hub/sweep.ts"),
        import("./src/lib/uptime.ts"),
      ]);
      const database = await db();
      const now = Date.now();
      try {
        const hub = await sweepHubDeliveries(database, now);
        if (hub.retried > 0 || hub.checked > 0 || hub.stale > 0 || hub.missing > 0) console.log("[hub-sweep]", hub);
      } catch (error) {
        console.error("[hub-sweep] sweep failed", error);
      }
      const queue = env.SITE_JOBS;
      if (!queue) throw new Error("Missing content job queue");
      const send = (message) => queue.send(message);
      // Ingestion batches recover a crashed/expired lease by re-enqueueing the same batch id;
      // the job's own claim prevents a second runner from processing it twice.
      try {
        const ingest = await sweepIngestBatches(database, { enqueue: (job) => send(job) });
        if (ingest.requeued > 0) console.log("[ingest-batches] recovered", { ...ingest, tick: controller.scheduledTime });
      } catch (error) {
        console.error("[ingest-batches] sweep failed", error);
      }
      const expired = await recoverExpiredExecutions(database, now, 10, true);
      for (const entry of expired) await dispatchContentJob(database, entry.run, entry.leaseOwner, send, now);
      const result = await sweepScheduledDrafts(database, send, now);
      console.log("[content-jobs] sweep", { ...result, recovered: expired.length, tick: controller.scheduledTime });
      // Weekly market research runs after job admission and never delays it: a provider or
      // mapping failure here is logged and left for the next tick.
      try {
        const provider = productionEvidenceProviderClient(database, async () => {
          const baseUrl = (await setting("EVIDENCE_PROVIDER_URL"))?.replace(/\/$/, "") ?? "";
          const token = (await setting("EVIDENCE_PROVIDER_TOKEN")) ?? "";
          return baseUrl && token ? { baseUrl, token } : null;
        });
        const research = await sweepMarketResearch(database, provider, now);
        console.log("[market-research] sweep", { ...research, tick: controller.scheduledTime });
      } catch (error) {
        console.error("[market-research] sweep failed", error);
      }
      // Tenant provisioning retries due steps with backoff; a failure here is logged and left
      // for the next tick so it never stops content jobs.
      try {
        const provisioning = await sweepTenantProvisioning(database, now);
        if (provisioning.customers > 0) console.log("[tenant-provisioning] sweep", { ...provisioning, tick: controller.scheduledTime });
      } catch (error) {
        console.error("[tenant-provisioning] sweep failed", error);
      }
      // Pending site mail forwarding rows: swap routing rules only once the destination is
      // verified. A failure is logged and left for the next tick.
      try {
        const forwarding = await sweepMailForwarding(database);
        if (forwarding.checked > 0) console.log("[mail-forwarding] sweep", { ...forwarding, tick: controller.scheduledTime });
      } catch (error) {
        console.error("[mail-forwarding] sweep failed", error);
      }
      // A container publish whose result report never landed is failed once its grant is more
      // than thirty minutes past expiry, so a release row never stays "running" forever.
      try {
        const stale = await sweepStalePublishGrants(database, now);
        if (stale.grants > 0 || stale.releases > 0) console.log("[publish-grants] sweep", { ...stale, tick: controller.scheduledTime });
      } catch (error) {
        console.error("[publish-grants] sweep failed", error);
      }
      // Staged-asset retention (docs/STAGED-ASSETS.md): a bucket listing per platform site, so it
      // runs once an hour rather than every minute. A failure is logged, never fatal to the tick.
      try {
        if (new Date(controller.scheduledTime).getUTCMinutes() === 17) {
          const gc = await sweepSiteStagedAssets({
            database,
            account: {
              accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"),
              apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN"),
            },
            signingJwk: JSON.parse(await requireSetting("SITE_SIGNING_JWK")),
            nowMs: now,
          });
          console.log("[site-assets] gc", { ...gc, tick: controller.scheduledTime });
        }
      } catch (error) {
        console.error("[site-assets] gc sweep failed", error);
      }
      // Ingestion retention (docs/INGESTION-API.md §7, §9): unreferenced site-bucket intake
      // bytes and media-library items after 14 days; accepted evidence/media provenance 90 days
      // after site deletion; failed batch bodies 90 days; other batch envelopes/items 13 months.
      // Runs hourly and never blocks the rest of the tick.
      try {
        if (new Date(controller.scheduledTime).getUTCMinutes() === 23) {
          const intake = await sweepIngestIntake(database, {});
          const media = await sweepIngestMediaGc(database, {});
          const retention = await sweepIngestRetention(database, {});
          console.log("[ingest-gc]", { intake, media, retention, tick: controller.scheduledTime });
        }
      } catch (error) {
        console.error("[ingest-gc] sweep failed", error);
      }
      // The daily reconciler (lib/reconciler.ts): orphans by naming and owner, quarantined 7 days.
      // Report-only until RECONCILE_DELETES is switched on. Never blocks the rest of the tick.
      try {
        const at = new Date(controller.scheduledTime);
        if (at.getUTCHours() === 4 && at.getUTCMinutes() === 41) {
          const report = await runReconciler(database, now);
          console.log("[reconciler]", report.summary, { tick: controller.scheduledTime });
        }
      } catch (error) {
        console.error("[reconciler] run failed", error);
      }
      // Last, so a slow or unreachable site never delays lead delivery or job admission
      try {
        if (new Date(controller.scheduledTime).getUTCMinutes() % 5 === 0) {
          const uptime = await checkSites(database, { fetch });
          if (uptime.down > 0) console.log("[uptime] sweep", uptime);
        }
      } catch (error) {
        console.error("[uptime] sweep failed", error);
      }
    });
  },
};

export default worker;
