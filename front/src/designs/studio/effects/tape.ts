/**
 * The hero's tape — a full-height, dual-layer perspective log tail.
 *
 * Two vertical marquees on the right, behind the headline:
 *   far  — 10px, rgba(232,236,244,.16), blur(.6px), rotateY(-10deg) translateZ(-60px), 55 s
 *   near — 12px, rgba(232,236,244,.3), rotateY(-5deg), 34 s
 * Both scroll upward continuously (translate3d). 160 events duplicated, oldest first.
 *
 * No header. One marker line at bottom-right: "replay · live" (or "replay").
 * Under reduced motion / off-screen / hidden tab: static, no blur.
 * Pointer parallax: each layer shifts a few px opposite the pointer (max 14px far, 8px near).
 *
 * Live insert: polls after=cursor; a new real event injects at the top (newest end) with
 * `·new` for 6 s; marquee keeps position.
 *
 * GPU-friendly: only transform animations, will-change: transform, no rAF for scrolling.
 */

const MARQUEE_FAR_S = 55;
const MARQUEE_NEAR_S = 34;
const POLL_MS = 20_000;
const LIVE_THRESHOLD_MS = 5 * 60 * 1000;
const HIGHLIGHT_MS = 6000;
const PARALLAX_FAR_PX = 14;
const PARALLAX_NEAR_PX = 8;

export default function (host: HTMLElement): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (!matchMedia("(hover: hover) and (pointer: fine)").matches) return;

  const farMarquee = host.querySelector<HTMLElement>("[data-tape-marquee='far']");
  const nearMarquee = host.querySelector<HTMLElement>("[data-tape-marquee='near']");
  const farLayer = host.querySelector<HTMLElement>("[data-tape-far]");
  const nearLayer = host.querySelector<HTMLElement>("[data-tape-near]");
  const marker = host.querySelector<HTMLElement>("[data-tape-marker]");
  const endpoint = (host.dataset.tapeEndpoint ?? "").trim();
  if (!nearMarquee || !farMarquee) return;

  // State
  let cursor = "";
  let lastLiveAt = 0;
  let running = false;
  let pollTimer = 0;

  const iso = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "Z");

  // Start / stop the CSS animations via a class
  const pause = () => { host.classList.add("is-paused"); };
  const resume = () => { host.classList.remove("is-paused"); };

  // Pointer parallax
  const farParallax = farLayer ? { el: farLayer, x: 0, y: 0 } : null;
  const nearParallax = nearLayer ? { el: nearLayer, x: 0, y: 0 } : null;
  const onPointer = (event: PointerEvent) => {
    const cx = event.clientX / innerWidth;
    const cy = event.clientY / innerHeight;
    const fx = (cx - 0.5) * PARALLAX_FAR_PX * -1;
    const fy = (cy - 0.5) * PARALLAX_FAR_PX * -1;
    const nx = (cx - 0.5) * PARALLAX_NEAR_PX * -1;
    const ny = (cy - 0.5) * PARALLAX_NEAR_PX * -1;
    if (farParallax) farParallax.el.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0)`;
    if (nearParallax) nearParallax.el.style.transform = `translate3d(${nx.toFixed(1)}px, ${ny.toFixed(1)}px, 0)`;
  };

  // Update marker text
  const updateMarker = () => {
    if (!marker) return;
    const live = Date.now() - lastLiveAt < LIVE_THRESHOLD_MS;
    marker.textContent = `replay${live && endpoint ? " · live" : ""}`;
  };

  // Mark a near line as "new" — add `·new` and schedule its removal
  const markLive = (lineText: string) => {
    if (!nearMarquee) return;
    for (const li of [...nearMarquee.children]) {
      if (li.textContent?.trim() === lineText && !li.querySelector("[data-tape-new]")) {
        li.classList.add("is-live");
        const suffix = document.createElement("span");
        suffix.dataset.tapeNew = "";
        suffix.textContent = "·new";
        li.appendChild(suffix);
        setTimeout(() => {
          li.classList.remove("is-live");
          const s = li.querySelector("[data-tape-new]");
          if (s) s.remove();
        }, HIGHLIGHT_MS);
        break;
      }
    }
  };

  // Insert a new line at the *top* of the near marquee (newest events enter at the top)
  const insertLine = (lineText: string) => {
    if (!nearMarquee) return;
    const li = document.createElement("li");
    li.className = "hero-tape-line is-enter";
    li.textContent = lineText;
    nearMarquee.insertBefore(li, nearMarquee.firstChild);
    farMarquee?.insertBefore(li.cloneNode(true), farMarquee.firstChild);
    // Remove the last line from each marquee to keep the count
    if (nearMarquee.children.length > 320) nearMarquee.removeChild(nearMarquee.lastChild!);
    if (farMarquee?.children && farMarquee.children.length > 320) farMarquee.removeChild(farMarquee.lastChild!);
  };

  // Poll the live endpoint
  const poll = async () => {
    if (!endpoint) return;
    try {
      const after = encodeURIComponent(cursor);
      const response = await fetch(`${endpoint}?after=${after}`, { headers: { accept: "application/json" }, cache: "no-store" });
      if (!response.ok) return;
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object" || !Array.isArray((payload as Record<string, unknown>).lines)) return;
      const lines = (payload as { lines: string[] }).lines.filter((l): l is string => typeof l === "string" && l.trim().length > 0);
      if (lines.length === 0) return;
      const newest = lines[0];
      if (newest && cursor !== newest) {
        cursor = newest;
        lastLiveAt = Date.now();
        // Insert newest first; the endpoint returns newest first
        for (let i = lines.length - 1; i >= 0; i--) {
          insertLine(lines[i]);
          markLive(lines[i]);
        }
        updateMarker();
      }
    } catch {
      /* keep what we have */
    }
  };

  const start = () => {
    if (running) return;
    running = true;
    host.classList.remove("is-paused");
    addEventListener("pointermove", onPointer, { passive: true });
    if (endpoint) pollTimer = window.setTimeout(() => { poll(); }, POLL_MS);
  };

  const stop = () => {
    running = false;
    host.classList.add("is-paused");
    removeEventListener("pointermove", onPointer);
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = 0; }
  };

  // Intersection and visibility gates
  let onScreen = true;
  const gate = () => {
    if (onScreen && !document.hidden) { if (!running) start(); }
    else { if (running) stop(); }
  };
  if ("IntersectionObserver" in window) {
    const watcher = new IntersectionObserver(([entry]) => {
      onScreen = Boolean(entry?.isIntersecting);
      gate();
    });
    watcher.observe(host);
  }
  document.addEventListener("visibilitychange", gate);

  // Initial marker, set cursor from the last line of the near marquee
  const lastLine = nearMarquee.lastElementChild?.textContent?.trim() ?? "";
  if (lastLine) cursor = lastLine;
  updateMarker();

  start();
}