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
 * as a site build. There is no cron trigger in `wrangler.jsonc`: `scheduled` exists so the
 * shared due sweep has one home, and nothing is activated until that is approved.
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
              if (queue) await queue.send({ ...body, leaseOwner: body.leaseOwner }, { delaySeconds: GENERATION_POLL_DELAY_SECONDS });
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

  /**
   * The shared content-job due sweep. This handler is intentionally not wired to a cron trigger:
   * activating a schedule is a separate, approved operation. Invoked by hand, it claims bounded
   * due slots and expired executions and enqueues them; it never generates inline.
   */
  async scheduled(controller, env, ctx) {
    await runWithCloudflareRequestContext(new Request(SYNTHETIC_REQUEST), env, ctx, async () => {
      const [{ sweepContentJobs }, { db }] = await Promise.all([
        import("./src/lib/content-jobs.ts"),
        import("./src/lib/db.ts"),
      ]);
      const database = await db();
      const now = Number.isFinite(controller.scheduledTime) ? controller.scheduledTime : Date.now();
      const queue = env.SITE_JOBS;
      const result = await sweepContentJobs(database, queue ? (message) => queue.send(message) : null, now);
      console.log("[content-jobs] sweep", result);
    });
  },
};

export default worker;
