/**
 * The Worker entry: OpenNext's fetch handler, plus the queue that runs the work too long for a
 * request.
 *
 * Creating a site and its first build take longer than the ~30 s a page's request survives
 * (measured), so the page enqueues them and polls. `wrangler.jsonc` names this file as `main`;
 * it re-exports what OpenNext built. It is .mjs so the app's type check never parses the built
 * worker it imports.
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

export default {
  ...openNext,

  /** One job per message, run to the end. */
  async queue(batch, env, ctx) {
    const { runSiteJob } = await import("./src/lib/site-jobs.ts");
    for (const message of batch.messages) {
      try {
        await runWithCloudflareRequestContext(new Request("https://app.weareheadless.com/_jobs"), env, ctx, () =>
          runSiteJob(message.body),
        );
        message.ack();
      } catch (error) {
        // A retry, not a silent drop: the row still says the work is pending, so the next attempt
        // picks it up, and after the last one the site reads as failed with the reason on it.
        console.error("[jobs] failed", message.body, error);
        message.retry({ delaySeconds: 30 });
      }
    }
  },
};
