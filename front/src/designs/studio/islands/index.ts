/**
 * The studio islands' single entry point.
 *
 * The design pack's `motion.ts` calls `mountStudioIslands()` after first paint.
 * Each island is imported lazily, and only when its element is on the page and
 * the conditions for it hold — so a phone, a reduced-motion visitor or a page
 * without the reel never downloads the egg, the reel, the lab or anything else.
 * Nothing here runs before first paint, and nothing here is required for the
 * page's content: every island enhances markup the block already rendered.
 *
 * Mount points (the block renders the element; see `README.md`):
 *   data-studio-island="egg"   the pill nav; the stickman in the logo
 *   data-studio-island="reel"  the hero reel of site recordings
 *   data-studio-island="live"  the live proof section (optional client refresh)
 *   data-studio-island="queue" the approval queue
 *   data-studio-island="lab"   the engine page's scoring lab
 */

const mounted = new WeakSet<Element>();

/** The same gating the egg island applies internally: no import at all when gated. */
function eggAllowed(): boolean {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  if (!window.matchMedia("(min-width: 900px)").matches) return false;
  if (window.matchMedia("(hover: none)").matches) return false;
  if ((navigator.hardwareConcurrency ?? 8) <= 2) return false;
  return true;
}

export async function mountStudioIslands(): Promise<void> {
  const jobs: Promise<void>[] = [];

  const egg = document.querySelector<HTMLElement>('[data-studio-island="egg"]');
  if (egg && !mounted.has(egg) && eggAllowed()) {
    mounted.add(egg);
    jobs.push(import("./egg").then((m) => void m.mountEgg(egg)));
  }

  const reel = document.querySelector<HTMLElement>('[data-studio-island="reel"]');
  if (reel && !mounted.has(reel)) {
    mounted.add(reel);
    jobs.push(import("./reel").then((m) => void m.mountReel(reel)));
  }

  const queue = document.querySelector<HTMLElement>('[data-studio-island="queue"]');
  if (queue && !mounted.has(queue)) {
    mounted.add(queue);
    jobs.push(import("./queue").then((m) => m.mountQueue(queue)));
  }

  const lab = document.querySelector<HTMLElement>('[data-studio-island="lab"]');
  if (lab && !mounted.has(lab)) {
    mounted.add(lab);
    jobs.push(import("./lab").then((m) => m.mountLab(lab)));
  }

  const live = document.querySelector<HTMLElement>('[data-studio-island="live"]');
  if (live && !mounted.has(live) && (live.dataset.studioLiveSrc || live.querySelector("[data-studio-live], .live-grid"))) {
    mounted.add(live);
    jobs.push(import("./live").then((m) => m.mountLive(live)));
  }

  await Promise.allSettled(jobs);
}
