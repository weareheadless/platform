/**
 * The stickman who lives in the logo — the vanilla port of `StudioEgg.tsx`.
 *
 * The drawing, the theatre and the staging below are the original component's
 * own code, moved off React: the `useEffect` became `mountEgg()`, and the
 * returned `destroy()` is what the effect's cleanup used to do. Nothing about
 * the performance changed — the simulation in `egg-sim.ts` is baked once at
 * 60 fps and played back by reading an array, exactly as before.
 *
 * The island finds its stage from markup, not from a global `.studio-nav`
 * lookup: the element carrying `data-studio-island="egg"` is the pill, and the
 * mark it animates is the brand image inside it. That is the whole mount
 * contract; see `README.md`.
 */
import {
  F,
  RIG,
  NECK,
  START_DELAY,
  bake,
  sample,
  shoulderOf,
  type Geo,
  type Track,
} from "./egg-sim";

/* ── the rig, in the mark's own 48-unit grid ─────────────────────────────── */

const HIP_X = 20;
const HIP_Y = 28;
const GROUND = 38;

const NS = "http://www.w3.org/2000/svg";

const rad = (d: number) => (d * Math.PI) / 180;

/**
 * Solve a two-bone joint. The targets arriving here are already inside the
 * chain's reach — `egg-sim.ts` clamps them at the source — so this never has to
 * shorten a limb, and a limb can never collapse into a stub.
 */
function solve(ax: number, ay: number, tx: number, ty: number, l1: number, l2: number, bend: number) {
  const dx = tx - ax;
  const dy = ty - ay;
  const d = Math.hypot(dx, dy) || 0.001;
  const max = l1 + l2 - 0.04;
  let ex = tx;
  let ey = ty;
  if (d > max) {
    ex = ax + (dx / d) * max;
    ey = ay + (dy / d) * max;
  }
  const base = Math.atan2(ty - ay, tx - ax);
  const cosA = (d * d + l1 * l1 - l2 * l2) / (2 * Math.max(0.001, d) * l1);
  const a = base + bend * Math.acos(Math.max(-1, Math.min(1, cosA)));
  return { jx: ax + l1 * Math.cos(a), jy: ay + l1 * Math.sin(a), ex, ey };
}

/* The drawing reads its bone lengths from the simulation, never from its own
   copy. Three numbers written twice is how the live figure and the mark drifted
   apart in the first place. */
const STROKE = RIG.stroke;
const RING_R = RIG.ringR;

/* ── the drawing ────────────────────────────────────────────────────────── */

function buildSvg(svg: SVGSVGElement) {
  const el = (tag: string, attrs: Record<string, string | number> = {}, parent?: Element) => {
    const node = document.createElementNS(NS, tag);
    for (const key in attrs) node.setAttribute(key, String(attrs[key]));
    if (parent) parent.appendChild(node);
    return node;
  };

  const defs = el("defs", {}, svg);
  const glow = el("radialGradient", { id: "egg-glow" }, defs);
  el("stop", { offset: "0", "stop-color": "#22e6f0", "stop-opacity": ".5" }, glow);
  el("stop", { offset: "1", "stop-color": "#22e6f0", "stop-opacity": "0" }, glow);

  const world = el("g", {}, svg);
  const place = el("g", {}, world);
  const squash = el("g", {}, place);
  const body = el(
    "g",
    {
      fill: "none",
      stroke: "#f7f8f7",
      "stroke-width": STROKE,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    },
    squash,
  );

  const legBack = el("path", {}, body);
  const armBack = el("path", {}, body);
  const torso = el("path", {}, body);
  const neck = el("path", {}, body);
  const legFront = el("path", { stroke: "#8a78f8" }, body);
  const armFront = el("path", { stroke: "#8a78f8" }, body);

  /* the ring hangs off `place`, not `squash`: a landing squeeze must not
     compress his head, and once thrown it is a free ball */
  const ringG = el("g", {}, place);
  const ringHalo = el("circle", { fill: "url(#egg-glow)", stroke: "none" }, ringG);
  const ring = el("circle", { fill: "none", stroke: "#22e6f0", "stroke-width": STROKE * 0.82 }, ringG);

  return { svg, world, place, squash, body, legBack, armBack, torso, neck, legFront, armFront, ringG, ringHalo, ring };
}

/* ── the theatre ────────────────────────────────────────────────────────── */

function buildEgg(
  navEl: HTMLElement,
  markEl: HTMLImageElement,
  gsap: typeof import("gsap").gsap,
  assets: { frame: string; figure: string },
  hostEl?: HTMLElement,
) {
  /* The stage is a child of the pill, not a fixed layer over the page. That is
     what puts him *inside* the bar: painted after its background and before its
     labels, so he passes behind the wordmark and the links instead of drawing
     over them. Its svg has `overflow: visible`, so he can still hang his legs
     over the bar's bottom border and climb out of his badge.

     The design pack already renders the `.egg-stage` element; when it does, it
     is the host and we only add the svg to it. Otherwise the host is created
     here, with its own styles so it needs no design CSS. */
  const host = hostEl ?? document.createElement("div");
  if (!hostEl) {
    host.className = "egg-stage";
    host.style.cssText = "position:absolute;inset:0;z-index:0;pointer-events:none;overflow:visible";
    navEl.appendChild(host);
  }

  const stage = document.createElementNS(NS, "svg");
  stage.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible";
  host.appendChild(stage);
  const parts = buildSvg(stage);

  /* ── geometry, in rig units ── */
  let PS = 1;
  let LEFT = 0;
  let TOP = 0;
  let geo: Geo = {
    floor: 60,
    x0: 0,
    x1: 1200,
    capR: 40,
    frame: { x: 0, y: 0, w: 48, h: 48 },
    band: 3,
  };

  /** the frame's own artwork box, from the mark's alpha profile */
  const ART = { x: 4, y: 4, w: 38, h: 39 };

  function measure() {
    /* Everything is measured from the stage's own box, not the bar's. */
    const box = stage.getBoundingClientRect();
    const mark = markEl.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(navEl).borderTopLeftRadius) || 0;
    const capPx = Math.min(radius, box.height / 2);

    stage.setAttribute("width", String(box.width));
    stage.setAttribute("height", String(box.height));
    stage.setAttribute("viewBox", `0 0 ${box.width} ${box.height}`);

    PS = mark.width / 48;
    LEFT = mark.left - box.left;
    TOP = mark.top - box.top;

    geo = {
      floor: (box.bottom - mark.top) / PS,
      x0: (capPx - LEFT) / PS,
      x1: (box.width - capPx - LEFT) / PS,
      capR: capPx / PS,
      frame: { ...ART },
      band: 3,
    };

    parts.world.setAttribute("transform", `translate(${LEFT.toFixed(2)} ${TOP.toFixed(2)}) scale(${PS.toFixed(4)})`);
    if (markWrap.isConnected) placeLayers();
  }

  /* ── the performance ── */
  let track: Track = { fps: 60, duration: 0, data: new Float32Array(0), count: 0, acts: [] };
  const clock: { tl?: ReturnType<typeof gsap.timeline> } = {};
  /* the live frame, written by the timeline and read by render */
  const cur = { t: 0 };

  function render() {
    if (!track.count) return;
    const { f } = sample(track, cur.t);
    const p = parts;
    const bx = f[0];
    const by = f[1];
    const torso = f[2];
    const sx = f[11];
    const sy = f[12];
    const rx = f[13];
    const ry = f[14];
    const rrot = f[15];
    const rsx = f[16];
    const rsy = f[17];
    const op = f[18];
    const painted = f[19];
    const ringOp = f[F.ringOp];

    p.place.setAttribute("transform", `translate(${bx.toFixed(2)} ${by.toFixed(2)})` + ` translate(${-HIP_X} ${-HIP_Y})`);
    /* squash and stretch pivot on his feet, so a landing compresses him into the
       ground rather than shrinking him toward his head */
    p.squash.setAttribute("transform", `translate(0 ${GROUND}) scale(${sx.toFixed(3)} ${sy.toFixed(3)}) translate(0 ${-GROUND})`);

    const ta = rad(-90 + torso);
    const nx = Math.cos(ta);
    const ny = Math.sin(ta);
    /* the same shoulder the simulation used, so hand targets land where the arm
       actually is */
    const sh = shoulderOf({ x: HIP_X, y: HIP_Y }, torso);
    const shX = sh.x;
    const shY = sh.y;

    const footPath = (fx: number, fy: number) => {
      const l = solve(HIP_X, HIP_Y, HIP_X + (fx - bx), HIP_Y + (fy - by), RIG.thigh, RIG.shin, -1);
      return `M${HIP_X} ${HIP_Y}L${l.jx.toFixed(2)} ${l.jy.toFixed(2)}L${l.ex.toFixed(2)} ${l.ey.toFixed(2)}`;
    };
    p.legBack.setAttribute("d", footPath(f[3], f[4]));
    p.legFront.setAttribute("d", footPath(f[5], f[6]));

    p.torso.setAttribute("d", `M${HIP_X} ${HIP_Y}L${shX.toFixed(2)} ${shY.toFixed(2)}`);
    p.neck.setAttribute(
      "d",
      `M${shX.toFixed(2)} ${shY.toFixed(2)}L${(shX + nx * NECK).toFixed(2)} ${(shY + ny * NECK).toFixed(2)}`,
    );

    const armPath = (hx: number, hy: number, bend: number) => {
      const a = solve(shX, shY, HIP_X + (hx - bx), HIP_Y + (hy - by), RIG.upper, RIG.fore, bend);
      return `M${shX.toFixed(2)} ${shY.toFixed(2)}L${a.jx.toFixed(2)} ${a.jy.toFixed(2)}L${a.ex.toFixed(2)} ${a.ey.toFixed(2)}`;
    };
    p.armBack.setAttribute("d", armPath(f[7], f[8], 1));
    p.armFront.setAttribute("d", armPath(f[9], f[10], -1));

    p.ringG.setAttribute(
      "transform",
      `translate(${(HIP_X + (rx - bx)).toFixed(2)} ${(HIP_Y + (ry - by)).toFixed(2)})` +
        ` rotate(${rrot.toFixed(1)}) scale(${rsx.toFixed(3)} ${rsy.toFixed(3)})`,
    );
    p.ring.setAttribute("r", String(RING_R));
    p.ringHalo.setAttribute("r", String(RING_R * 2.4));
    p.ringHalo.setAttribute("opacity", "0.32");
    p.ringG.setAttribute("opacity", ringOp.toFixed(3));
    p.body.setAttribute("opacity", op.toFixed(3));

    /* The mark is two layers: the frame stays, the painted walker fades out when
       he comes alive and back over him when he returns. */
    figureEl.style.opacity = painted.toFixed(3);
  }

  /* the two layers of the mark, overlaid exactly where the img is */
  const layerStyle = (file: string) => `position:absolute;inset:0;background:url('${file}') center/contain no-repeat;`;
  const markWrap = document.createElement("div");
  markWrap.setAttribute("aria-hidden", "true");
  markWrap.style.cssText = "position:absolute;pointer-events:none;";
  const frameEl = document.createElement("div");
  frameEl.style.cssText = layerStyle(assets.frame);
  const figureEl = document.createElement("div");
  figureEl.style.cssText = layerStyle(assets.figure);
  markWrap.append(frameEl, figureEl);

  /* The overlay is placed over the image's own border box and pinned to it on
     every measure, rather than filling the parent anchor. */
  function placeLayers() {
    const mark = markEl.getBoundingClientRect();
    const link = markEl.parentElement;
    if (!link) return;
    if (getComputedStyle(link).position === "static") link.style.position = "relative";
    const hostRect = link.getBoundingClientRect();
    markWrap.style.left = `${mark.left - hostRect.left}px`;
    markWrap.style.top = `${mark.top - hostRect.top}px`;
    markWrap.style.width = `${mark.width}px`;
    markWrap.style.height = `${mark.height}px`;
  }

  function mountLayers() {
    const link = markEl.parentElement;
    if (!link) return;
    link.appendChild(markWrap);
    placeLayers();
    markEl.style.visibility = "hidden";
  }

  function unmountLayers() {
    markWrap.remove();
    markEl.style.visibility = "";
    frameEl.style.opacity = "1";
    figureEl.style.opacity = "1";
  }

  /* ── compile ── */
  function build() {
    measure();
    track = bake(geo);
    /* the whole piece is one tween of a clock: the frames are already computed,
       so playback is an array read and a timeline that only advances a number */
    clock.tl?.kill();
    clock.tl = gsap.timeline({
      paused: true,
      onUpdate: () => render(),
    });
    clock.tl.to(cur, { t: track.duration, duration: track.duration, ease: "none" }, 0);
  }

  build();
  mountLayers();
  render();

  /* ── staging ── */

  const brand = navEl.querySelector<HTMLElement>(".brand") ?? markEl.parentElement;

  /* The brand is an anchor to #top, so a click from halfway down the page
     scrolls first. Compiling before that scroll measures a bar that is about to
     move; he is placed once the page has settled where he plays. */
  let live = false;
  const play = (settleFrames = 2) => {
    live = true;
    let last = -1;
    let frames = 0;
    const wait = () => {
      const y = Math.round(window.scrollY);
      frames += 1;
      if (y !== last && frames < 40) {
        last = y;
        requestAnimationFrame(wait);
        return;
      }
      build();
      if (import.meta.env.DEV) {
        (window as unknown as Record<string, unknown>).__egg = {
          duration: track.duration,
          seek: (t: number) => {
            clock.tl?.pause();
            clock.tl?.time(Math.max(0, Math.min(t, track.duration)), false);
            render();
          },
          acts: () => track.acts,
          play: () => clock.tl?.play(0),
          geo: () => geo,
          remeasure: () => {
            measure();
            render();
          },
        };
      }
      /* the logo's painted walker leaves as the live one arrives */
      frameEl.style.opacity = "1";
      figureEl.style.opacity = "1";
      clock.tl?.play(0);
    };
    last = Math.round(window.scrollY);
    for (let i = 0; i < settleFrames; i += 1) last = -1;
    requestAnimationFrame(wait);
  };

  const onClick = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (window.scrollY < 8) event.preventDefault();
    play();
  };
  brand?.addEventListener("click", onClick);

  const onResize = () => {
    if (!live) {
      measure();
      return;
    }
    const at = clock.tl?.time() ?? 0;
    build();
    clock.tl?.time(Math.min(at, track.duration), false);
    render();
  };
  window.addEventListener("resize", onResize);

  return {
    play,
    destroy() {
      brand?.removeEventListener("click", onClick);
      window.removeEventListener("resize", onResize);
      clock.tl?.kill();
      unmountLayers();
      stage.remove();
      if (!hostEl) host.remove();
    },
  };
}

/**
 * Mount the egg on the element carrying `data-studio-island="egg"`.
 *
 * Two shapes are accepted, because the design pack and this module were written
 * side by side:
 *
 * - the pack's: `data-studio-island="egg"` sits on the empty `.egg-stage` div
 *   inside the `.studio-nav` pill, and a `<script type="application/json"
 *   data-studio-egg>` beside it names the mark, the frame layer, the figure
 *   layer and the mark selector;
 * - this module's: `data-studio-island="egg"` sits on the pill itself (or wraps
 *   it) and the mark is `.brand img`.
 *
 * The logo is the still frame: without motion there is nothing to degrade, so
 * under `prefers-reduced-motion`, on a narrow layout, without a fine pointer or
 * on a two-core machine this returns without importing anything. `index.ts`
 * makes the same check before it ever imports this module; the guard is
 * repeated here so the module is safe to call directly.
 */
export function mountEgg(root: HTMLElement): (() => void) | undefined {
  let data: { frame?: string; figure?: string; markSelector?: string } = {};
  const dataEl = root.querySelector<HTMLScriptElement>("[data-studio-egg]") ?? document.querySelector<HTMLScriptElement>("[data-studio-egg]");
  if (dataEl?.textContent) {
    try {
      data = JSON.parse(dataEl.textContent) as typeof data;
    } catch {
      data = {};
    }
  }

  /* The pack renders the stage as the island element itself. */
  let hostEl: HTMLElement | undefined;
  let navEl: HTMLElement;
  if (root.classList.contains("egg-stage")) {
    hostEl = root;
    navEl = root.closest<HTMLElement>(".studio-nav, [data-studio-nav]") ?? root.parentElement ?? root;
  } else {
    navEl = root.matches("[data-studio-nav]") || root.classList.contains("studio-nav") ? root : root.querySelector<HTMLElement>("[data-studio-nav]") ?? root;
  }

  const markSelector = data.markSelector ?? "[data-studio-brand-mark] img";
  const markEl =
    navEl.querySelector<HTMLImageElement>(markSelector) ??
    navEl.querySelector<HTMLImageElement>("[data-studio-brand-mark] img") ??
    navEl.querySelector<HTMLImageElement>(".brand img") ??
    navEl.querySelector<HTMLImageElement>("img");
  if (!(navEl instanceof HTMLElement) || !(markEl instanceof HTMLImageElement)) return;

  /* The logo is the still frame. Without motion there is nothing to degrade:
     the mark is already the resting pose of this character. */
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (!window.matchMedia("(min-width: 900px)").matches) return;
  if (window.matchMedia("(hover: none)").matches) return;
  /* A phone that is plugged in and on wi-fi has a fine pointer and a wide
     layout, but there is no hover on a touch screen, so the check above already
     covers it. The one case left is a browser that reports a fine pointer and
     then runs at a crawl. */
  if ((navigator.hardwareConcurrency ?? 8) <= 2) return;

  let cancelled = false;
  let egg: ReturnType<typeof buildEgg> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const assets = {
    frame: data.frame || root.dataset.studioEggFrame || "/brand-mark-frame.png",
    figure: data.figure || root.dataset.studioEggFigure || "/brand-mark-figure.png",
  };

  const boot = async () => {
    const { gsap } = await import("gsap");
    if (cancelled) return;
    egg = buildEgg(navEl, markEl, gsap, assets, hostEl);

    /* He starts on his own, on every load, with no click and no memory of having
       been here before. The delay is staging: it lets the hero finish arriving so
       that he reads as the page coming alive. And it only starts for someone who
       is watching: a background tab spends no part of the opening on nobody. */
    const begin = () => {
      if (document.visibilityState === "hidden") {
        const wake = () => {
          if (document.visibilityState === "hidden") return;
          document.removeEventListener("visibilitychange", wake);
          timer = setTimeout(() => egg?.play(), START_DELAY * 1000);
        };
        document.addEventListener("visibilitychange", wake);
        return;
      }
      timer = setTimeout(() => egg?.play(), START_DELAY * 1000);
    };
    begin();
  };

  void boot();

  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
    egg?.destroy();
  };
}
