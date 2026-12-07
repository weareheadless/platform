/**
 * The hero reel — the vanilla port of `StudioReel.tsx`.
 *
 * The panel this draws is the same panel: eight real sites, each a short
 * recording of the real page scrolling with its own motion on. The still frame
 * is server-rendered and is the largest paint; the films arrive after `load`,
 * one at a time, and only when the connection can afford it. Pointer and wheel
 * scrub, input decays back to the film, a phone advances on its own, and there
 * is a real pause control.
 *
 * The original was a React component that both rendered its markup and drove
 * it. Here the markup is the static fallback (see `README.md`), and this module
 * only enhances it: it reads the slide list from the JSON payload the block
 * renders, keeps the DOM's numbers in step, and runs the same WebGL bend — with
 * the same compositor crossfade when WebGL is unavailable.
 *
 * Nothing here runs before first paint; `index.ts` imports this module lazily.
 */

type ReelPoint = { date: string; value: number };

type ReelSlide = {
  key: string;
  name: string;
  domain: string;
  url: string;
  note: string;
  /** The still shown before the film, at the two widths the original used. */
  poster720: string;
  poster1440: string;
  /** The recording of the page's own scroll. */
  film: string;
  /** Optional pre-computed portfolio metric (e.g. "health 92% · speed 88%"). */
  metric?: string | null;
};

type ReelWords = { live: string; browse: string; label: string; next: string; pause: string; play: string };

/** The pack's slide shape: `poster`/`posterSmall` (and this module's
    `poster1440`/`poster720`) are accepted. */
type ReelSlideInput = Partial<ReelSlide> & { poster?: string; posterSmall?: string };

type ReelData = { words?: Partial<ReelWords>; copy?: Partial<ReelWords>; slides?: ReelSlideInput[] };

const DEFAULT_WORDS: ReelWords = { live: "Live", browse: "", label: "", next: "Show", pause: "Pause", play: "Play" };

/* ── constants, unchanged from the original ─────────────────────────────── */

/**
 * The longest one site may hold the window before the next arrives. A safety
 * net, not the timing: the film's own end advances the reel.
 */
const FILM_TIMEOUT_MS = 14000;
/** How long an input keeps the reel. Neither is permanent. */
const POINTER_IDLE_MS = 2800;
const MANUAL_IDLE_MS = 10000;
/** How long the surface takes to bend from one site into the next. */
const SWEEP_MS = 1250;
/** Seek with a little slack; a video element cannot pause on exactly 1.0. */
const END = 0.999;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

const VERTEX = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/**
 * The bend between two pages — the original's fragment shader, verbatim.
 */
const FRAGMENT = `
precision highp float;

varying vec2 v_uv;

uniform sampler2D u_from;
uniform sampler2D u_to;
uniform vec2 u_resolution;
uniform float u_progress;

void main() {
  float wobble = sin(v_uv.x * 5.2 + u_progress * 2.4) * 0.045
               + sin(v_uv.x * 11.0 - u_progress * 3.1) * 0.014;
  float front = u_progress * 1.42 - 0.21;
  float above = v_uv.y - (front + wobble);

  float band = 1.0 - smoothstep(0.0, 0.10, abs(above));

  vec2 push = vec2(0.0, band * band * 0.030);
  push.y += sin(v_uv.x * 18.0 + u_progress * 6.0) * band * 0.012;

  vec2 uv = clamp(v_uv + push, 0.0, 1.0);
  vec2 split = vec2(0.0, band * 0.0022);

  vec3 from = vec3(
    texture2D(u_from, clamp(uv + split, 0.0, 1.0)).r,
    texture2D(u_from, uv).g,
    texture2D(u_from, clamp(uv - split, 0.0, 1.0)).b
  );
  vec3 to = vec3(
    texture2D(u_to, clamp(uv + split, 0.0, 1.0)).r,
    texture2D(u_to, uv).g,
    texture2D(u_to, clamp(uv - split, 0.0, 1.0)).b
  );

  float blend = smoothstep(-0.004, 0.004, above);

  if (u_progress >= 1.0) {
    gl_FragColor = vec4(texture2D(u_to, v_uv).rgb, 1.0);
    return;
  }

  gl_FragColor = vec4(mix(to, from, blend), 1.0);
}
`;

type Frame = { handle: WebGLTexture; w: number; h: number };

type Renderer = {
  setFrom: (source: HTMLCanvasElement) => void;
  begin: (source: HTMLVideoElement | HTMLImageElement) => boolean;
  commit: () => void;
  draw: (progress: number) => void;
  resize: () => void;
  aspect: () => number;
  dispose: () => void;
};

function compile(gl: WebGLRenderingContext, kind: number, source: string): WebGLShader | null {
  const shader = gl.createShader(kind);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createRenderer(canvas: HTMLCanvasElement): Renderer | null {
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: "low-power",
    preserveDrawingBuffer: false,
  }) as WebGLRenderingContext | null;
  if (!gl) return null;

  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  if (!vertex || !fragment) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, "a_position");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  const uFrom = gl.getUniformLocation(program, "u_from");
  const uTo = gl.getUniformLocation(program, "u_to");
  const uResolution = gl.getUniformLocation(program, "u_resolution");
  const uProgress = gl.getUniformLocation(program, "u_progress");

  gl.uniform1i(uFrom, 0);
  gl.uniform1i(uTo, 1);

  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;

  const blank = (unit: number): Frame | null => {
    const handle = gl.createTexture();
    if (!handle) return null;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([8, 10, 16, 255]));
    return { handle, w: 1, h: 1 };
  };

  const upload = (unit: number, target: Frame, source: TexImageSource, w: number, h: number) => {
    if (w <= 0 || h <= 0) return;
    if (w > maxTexture || h > maxTexture) {
      const scale = Math.min(maxTexture / w, maxTexture / h);
      const scaled = document.createElement("canvas");
      scaled.width = Math.max(1, Math.floor(w * scale));
      scaled.height = Math.max(1, Math.floor(h * scale));
      const context = scaled.getContext("2d");
      if (!context) return;
      context.drawImage(source as CanvasImageSource, 0, 0, scaled.width, scaled.height);
      source = scaled;
      w = scaled.width;
      h = scaled.height;
    }
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, target.handle);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    target.w = w;
    target.h = h;
  };

  let from: Frame | null = blank(0);
  let to: Frame | null = blank(1);
  let width = 0;
  let height = 0;

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const nextWidth = Math.max(1, Math.round(rect.width * dpr));
    const nextHeight = Math.max(1, Math.round(rect.height * dpr));
    const capped = Math.min(1, 1600 / Math.max(nextWidth, 1));
    width = Math.max(1, Math.round(nextWidth * capped));
    height = Math.max(1, Math.round(nextHeight * capped));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  };

  const draw = (progress: number) => {
    if (!from || !to) return;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(uResolution, width, height);
    gl.uniform1f(uProgress, progress);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from.handle);
    gl.activeTexture(gl.TEXTURE0 + 1);
    gl.bindTexture(gl.TEXTURE_2D, to.handle);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };

  resize();

  return {
    setFrom: (source) => {
      if (from) upload(0, from, source, source.width, source.height);
    },
    begin: (source) => {
      if (!to) return false;
      if (source instanceof HTMLVideoElement) {
        if (source.readyState < 2 || !source.videoWidth) return false;
        upload(1, to, source, source.videoWidth, source.videoHeight);
        return true;
      }
      if (!source.naturalWidth) return false;
      upload(1, to, source, source.naturalWidth, source.naturalHeight);
      return true;
    },
    commit: () => {
      if (!from || !to) return;
      const swap = from;
      from = to;
      to = swap;
    },
    draw,
    resize,
    aspect: () => (height > 0 ? width / height : 16 / 10),
    dispose: () => {
      if (from) gl.deleteTexture(from.handle);
      if (to) gl.deleteTexture(to.handle);
      from = null;
      to = null;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** Load an image and hand it over already decoded. */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const ready = typeof image.decode === "function" ? image.decode() : Promise.resolve();
      ready.then(() => resolve(image), () => resolve(image));
    };
    image.onerror = () => reject(new Error(`reel image failed: ${src}`));
    image.src = src;
  });
}

/** Copy the frame a video is showing into a canvas, reusing the canvas if it can. */
function snapshot(video: HTMLVideoElement, reuse: HTMLCanvasElement | null): HTMLCanvasElement | null {
  if (!video.videoWidth || !video.videoHeight) return reuse;
  const canvas = reuse ?? document.createElement("canvas");
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) return reuse;
  try {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
  } catch {
    return reuse;
  }
  return canvas;
}

/** Seek a video and wait until the frame at that position is the one it will draw. */
function seekReady(video: HTMLVideoElement, value: number): Promise<void> {
  return new Promise((resolve) => {
    if (!video.duration) {
      resolve();
      return;
    }
    const target = clamp01(value) * video.duration;
    if (Math.abs(video.currentTime - target) < 0.02 && video.readyState >= 2) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener("seeked", done);
      resolve();
    };
    video.addEventListener("seeked", done, { once: true });
    setTimeout(done, 260);
    video.currentTime = target;
  });
}

type IdleWindow = Window & { requestIdleCallback?: (run: () => void) => number };
const onIdle = (run: () => void): number => {
  const idle = (window as IdleWindow).requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 200));
  return idle(run);
};
const cancelIdle = (handle: number) => {
  const cancel = window.cancelIdleCallback ?? window.clearTimeout;
  cancel(handle);
};

export function mountReel(root: HTMLElement): (() => void) | undefined {
  const dataEl = root.querySelector<HTMLScriptElement>("[data-studio-reel-data], [data-studio-reel]");
  if (!dataEl?.textContent) return;
  let data: ReelData;
  try {
    data = JSON.parse(dataEl.textContent) as ReelData;
  } catch {
    return;
  }
  const slides: ReelSlide[] = (data.slides ?? [])
    .filter((slide) => slide?.name && (slide.poster || slide.posterSmall || slide.poster1440 || slide.domain))
    .map((slide) => {
      const poster1440 = slide.poster1440 ?? slide.poster ?? "";
      const poster720 = slide.poster720 ?? slide.posterSmall ?? poster1440;
      return {
        key: slide.key ?? "",
        name: slide.name ?? "",
        domain: slide.domain ?? "",
        url: slide.url ?? "",
        note: slide.note ?? "",
        poster720,
        poster1440,
        film: slide.film ?? "",
        metric: slide.metric ?? null,
      };
    });
  if (slides.length === 0) return;
  const words: ReelWords = { ...DEFAULT_WORDS, ...(data.copy ?? {}), ...(data.words ?? {}) };

  const pick = <T extends Element>(primary: string, fallback: string): T | null =>
    root.querySelector<T>(primary) ?? root.querySelector<T>(fallback);

  const stage = pick<HTMLElement>("[data-reel-stage]", ".reel-stage");
  const canvas = pick<HTMLCanvasElement>("[data-reel-canvas]", ".reel-canvas");
  if (!stage) return;

  const urlEl = pick<HTMLElement>("[data-reel-url]", ".reel-url b");
  const indexEl = pick<HTMLElement>("[data-reel-index]", ".reel-caption-index");
  const nameEl = pick<HTMLAnchorElement>("[data-reel-name]", ".reel-caption-name");
  const nameTextEl = root.querySelector<HTMLElement>("[data-reel-name-text]");
  const noteEl = pick<HTMLElement>("[data-reel-note]", ".reel-caption-name small");
  const metricEl = pick<HTMLElement>("[data-reel-metric]", ".reel-caption-metric");
  const railEl = pick<HTMLElement>("[data-reel-rail]", ".reel-rail");
  const railBar = railEl?.querySelector<HTMLElement>("b") ?? railEl;
  const railBox = railEl?.closest<HTMLElement>(".reel-rail") ?? railEl;
  const liveExplicit = root.querySelector<HTMLElement>("[data-reel-live]");
  const footExplicit = root.querySelector<HTMLElement>("[data-reel-foot-label]");
  const pauseEl = pick<HTMLButtonElement>("[data-reel-pause]", ".reel-pause");
  const tickList = [...root.querySelectorAll<HTMLButtonElement>("[data-reel-tick]")];
  const ticks = tickList.length ? tickList : [...root.querySelectorAll<HTMLButtonElement>(".reel-ticks button")];

  /* The pack styles `.reel-hint` but does not render it; the original renders
     it with the panel, so create it when it is missing. */
  let hintEl = pick<HTMLElement>("[data-reel-hint]", ".reel-hint");
  if (!hintEl) {
    hintEl = document.createElement("span");
    hintEl.className = "reel-hint";
    hintEl.setAttribute("aria-hidden", "true");
    stage.append(hintEl);
  }

  /* ── state (the original's refs and useState, in one place) ── */
  let index = 0;
  let paused = false;
  let reduced = false;
  let drive: "auto" | "pointer" | "manual" = "auto";
  let progress = 0;
  let canPan = false;
  let filmReady = false;
  let live = false;
  let playable = false;
  let sweeping = false;
  let visible = true;
  let lastInputAt = 0;
  let hold = false;
  let committed: number | null = null;
  let position = 0;
  let startedAt = performance.now();
  let outgoing: HTMLCanvasElement | null = null;
  let renderer: Renderer | null = null;
  let film: HTMLVideoElement | null = null;
  let drag: { y: number; from: number } | null = null;
  let frame = 0;
  let shownPercent = -1;

  /** The two mounted still layers; the server renders the first. */
  const stills: HTMLImageElement[] = [];
  let currentStill = 0;

  const slide = () => slides[index]!;

  /* ── DOM writers ── */

  const publish = (value: number) => {
    progress = value;
    const whole = Math.round(value * 100);
    if (whole !== shownPercent) {
      shownPercent = whole;
      if (railBar) railBar.style.transform = `scaleY(${Math.max(0.08, 1 - value * 0.92)})`;
    }
  };

  const setDriveState = (next: "auto" | "pointer" | "manual") => {
    drive = next;
    lastInputAt = performance.now();
    stage.dataset.drive = next;
  };

  const setSweeping = (next: boolean) => {
    sweeping = next;
    canvas?.classList.toggle("is-drawing", next);
  };

  /** The first layer is the block's own still; later layers are created here,
      and only when a second slide is actually shown (as in the original). */
  const ensureStill = (layer: number): HTMLImageElement => {
    const existing = stills[layer];
    if (existing) return existing;
    if (layer === 0) {
      const server = stage.querySelector<HTMLImageElement>(".reel-still");
      if (server) {
        stills[0] = server;
        return server;
      }
    }
    const img = document.createElement("img");
    img.className = "reel-still";
    img.width = 1440;
    img.height = 900;
    img.decoding = "async";
    img.setAttribute("aria-hidden", "true");
    stage.prepend(img);
    stills[layer] = img;
    return img;
  };

  const setStillLayer = (layer: number, item: ReelSlide, current: boolean) => {
    const img = ensureStill(layer);
    img.src = item.poster720;
    img.srcset = `${item.poster720} 720w, ${item.poster1440} 1440w`;
    img.sizes = "(max-width: 900px) 92vw, 620px";
    img.alt = current ? `${item.name} — ${item.note}` : "";
    if (current) img.removeAttribute("aria-hidden");
    else img.setAttribute("aria-hidden", "true");
    img.fetchPriority = current ? "high" : "low";
    img.classList.toggle("is-current", current);
  };

  const syncFilm = () => {
    const showsFilm = filmReady && playable && !reduced;
    root.classList.toggle("is-film", showsFilm);
    if (!showsFilm) {
      if (film) {
        film.remove();
        film = null;
      }
      syncVisibility();
      return;
    }
    if (!film) {
      film = document.createElement("video");
      film.className = "reel-film";
      film.muted = true;
      film.playsInline = true;
      film.preload = "auto";
      film.tabIndex = -1;
      film.setAttribute("aria-hidden", "true");
      stage.append(film);
    }
    const item = slide();
    if (film.dataset.key !== item.key) {
      film.dataset.key = item.key;
      film.src = item.film;
      film.poster = item.poster1440;
      film.load();
    }
    syncVisibility();
  };

  /** The rail and the hint are the scrub affordance: the original only mounts
      them when the window can actually be scrubbed. */
  const syncVisibility = () => {
    const showsFilm = filmReady && playable && !reduced;
    if (railBox) railBox.style.display = canPan ? "" : "none";
    if (hintEl) hintEl.style.display = canPan && showsFilm ? "" : "none";
  };

  const syncChrome = () => {
    const item = slide();
    if (urlEl) urlEl.textContent = item.domain;
    if (indexEl) setLeadingText(indexEl, String(index + 1).padStart(2, "0"));
    if (nameEl) {
      nameEl.href = item.url;
      nameEl.setAttribute("aria-label", `${item.name} ↗`);
    }
    if (nameTextEl) nameTextEl.textContent = item.name;
    else if (nameEl) {
      /* Fall back to the original's structure: a bare text node before <small>. */
      for (const node of nameEl.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
          node.textContent = item.name;
          break;
        }
      }
    }
    if (noteEl) noteEl.textContent = item.note;
    if (metricEl) metricEl.textContent = item.metric ?? item.domain;
    ticks.forEach((tick, i) => {
      const active = i === index;
      tick.classList.toggle("is-active", active);
      if (active) tick.setAttribute("aria-current", "true");
      else tick.removeAttribute("aria-current");
    });
  };

  /** Replace an element's own leading number without disturbing the children
      around it (the caption's `/02` total lives in an `<em>` beside it). */
  const setLeadingText = (element: HTMLElement, text: string) => {
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent && node.textContent.trim()) {
        node.textContent = text;
        return;
      }
    }
    element.prepend(document.createTextNode(text));
  };

  const syncPause = () => {
    if (!pauseEl) return;
    pauseEl.setAttribute("aria-pressed", String(paused));
    pauseEl.setAttribute("aria-label", paused ? words.play : words.pause);
    pauseEl.textContent = paused ? "▶" : "❚❚";
  };

  const syncCanPan = () => {
    if (canPan) {
      stage.tabIndex = 0;
      stage.setAttribute("role", "group");
      stage.setAttribute("aria-label", words.browse);
    } else {
      stage.tabIndex = -1;
      stage.removeAttribute("role");
      stage.removeAttribute("aria-label");
    }
    syncVisibility();
  };

  const syncHint = () => {
    if (hintEl) hintEl.textContent = words.browse;
  };

  const setIndex = (next: number) => {
    index = ((next % slides.length) + slides.length) % slides.length;
    const item = slide();
    const incoming = (currentStill + 1) % 2;
    /* Only mount the incoming still when it is not the first slide, matching the
       original: on the first slide there is nothing to cross-fade from. */
    if (index === 0) {
      setStillLayer(0, item, true);
      currentStill = 0;
    } else {
      setStillLayer(incoming, item, true);
      setStillLayer(currentStill, slides[(index + slides.length - 1) % slides.length]!, false);
      currentStill = incoming;
    }
    syncChrome();
    syncFilm();
    void maybeBend();
  };

  /* ── the film is the clock ── */

  const seek = (value: number) => {
    const at = clamp01(value);
    position = at;
    setDriveState("manual");
    if (!film || !film.duration) return;
    film.pause();
    film.currentTime = at * film.duration;
    publish(at);
  };

  const playhead = () => {
    if (!film || !film.duration) return 0;
    return Math.max(position, film.currentTime / film.duration);
  };

  const restart = () => {
    position = 0;
    if (film) {
      film.currentTime = 0;
      if (!reduced && !paused) {
        const started = film.play();
        if (started && typeof started.catch === "function") started.catch(() => {});
      }
    }
    publish(0);
  };

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    if (!film) return;
    if (document.hidden || !visible || reduced) return;

    if (drive !== "auto") {
      const limit = drive === "pointer" ? POINTER_IDLE_MS : MANUAL_IDLE_MS;
      if (now - lastInputAt > limit) setDriveState("auto");
    }

    if (hold) return;

    if (drive === "auto") {
      if (paused) {
        film.pause();
        return;
      }
      if (film.paused) {
        const started = film.play();
        if (started && typeof started.catch === "function") started.catch(() => {});
      }
      const finished = film.ended || (film.duration > 0 && film.currentTime >= film.duration - 0.08);
      if (finished || now - startedAt > FILM_TIMEOUT_MS) {
        startedAt = now;
        outgoing = snapshot(film, outgoing);
        setIndex(index + 1);
        return;
      }
      publish(film.duration ? film.currentTime / film.duration : 0);
      return;
    }

    film.pause();
    publish(position);
  };

  /* ── the bend into the next site ── */

  const maybeBend = async () => {
    if (!live || !filmReady || !renderer) return;
    if (committed === index) return;
    if (!film) return;
    const gl = renderer;
    const target = index;
    let cancelled = false;
    hold = true;

    await seekReady(film, 0).catch(() => null);
    if (cancelled) {
      hold = false;
      return;
    }
    if (outgoing) gl.setFrom(outgoing);

    const incoming = stage.querySelector<HTMLImageElement>(".reel-still.is-current");
    let uploaded = gl.begin(film);
    if (!uploaded && incoming) {
      const ready = await incoming.decode().then(() => incoming, () => incoming);
      if (!cancelled) uploaded = gl.begin(ready);
    }
    if (!uploaded || cancelled) {
      hold = false;
      setSweeping(false);
      restart();
      startedAt = performance.now();
      return;
    }
    gl.draw(0);
    setSweeping(true);
    const began = performance.now();
    const step = (now: number) => {
      if (cancelled) return;
      const value = Math.min(1, (now - began) / SWEEP_MS);
      gl.draw(value);
      if (value < 1) frame = requestAnimationFrame(step);
      else {
        gl.commit();
        committed = target;
        hold = false;
        setSweeping(false);
        restart();
        startedAt = performance.now();
      }
    };
    frame = requestAnimationFrame(step);
  };

  /* ── boot ── */

  const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const panQuery = window.matchMedia("(min-width: 760px)");

  const onReduced = () => {
    reduced = reducedQuery.matches;
    syncFilm();
    maybeBend();
  };
  const onPan = () => {
    canPan = panQuery.matches;
    syncCanPan();
  };

  const bootRenderer = async () => {
    if (!canvas || reduced) return;
    const still = await loadImage(slides[0]!.poster1440).catch(() => null);
    if (!still) return;
    renderer = createRenderer(canvas);
    if (!renderer) return;
    const cropped = document.createElement("canvas");
    const aspect = renderer.aspect();
    const height = Math.round(still.naturalWidth / Math.max(aspect, 0.1));
    cropped.width = still.naturalWidth;
    cropped.height = Math.min(still.naturalHeight, height);
    const context = cropped.getContext("2d");
    if (!context) return;
    context.drawImage(still, 0, 0);
    renderer.begin(cropped as unknown as HTMLVideoElement);
    renderer.commit();
    renderer.begin(cropped as unknown as HTMLVideoElement);
    renderer.draw(1);
    committed = 0;
    canvas.classList.add("is-live");
    live = true;
    root.classList.add("is-live");
    await maybeBend();
  };

  const releaseFilms = () => {
    type SaveData = Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
    const connection = (navigator as SaveData).connection;
    if (connection?.saveData) return;
    if (connection?.effectiveType && /^(slow-2g|2g|3g)$/.test(connection.effectiveType)) return;
    filmReady = true;
    syncFilm();
    void maybeBend();
  };

  /* ── the pointer, the wheel, the keys ── */

  const fromPointer = (clientY: number) => {
    const box = stage.getBoundingClientRect();
    return clamp01((clientY - box.top) / Math.max(1, box.height));
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!canPan || reduced || event.pointerType === "touch") return;
    if (drag) {
      const delta = (drag.y - event.clientY) / Math.max(1, stage.clientHeight);
      setDriveState("manual");
      seek(drag.from + delta);
      return;
    }
    if (drive !== "pointer") setDriveState("pointer");
    else lastInputAt = performance.now();
    seek(fromPointer(event.clientY));
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!canPan || reduced || event.pointerType === "touch") return;
    stage.setPointerCapture(event.pointerId);
    drag = { y: event.clientY, from: position };
    setDriveState("manual");
  };

  const onPointerUp = () => {
    drag = null;
  };

  const onWheel = (event: WheelEvent) => {
    if (reduced || hold) return;
    if (!film || !film.duration) return;
    const at = playhead();
    const stepSize = event.deltaY / (film.duration * 220);
    const next = at + stepSize;
    if (next >= END && stepSize > 0) return;
    if (next <= 0 && stepSize < 0) return;
    event.preventDefault();
    setDriveState("manual");
    seek(next);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!canPan) return;
    const page = event.key === "PageDown" || event.key === "PageUp" ? 0.34 : 0.08;
    let next: number | null = null;
    if (event.key === "ArrowDown") next = position + page;
    if (event.key === "ArrowUp") next = position - page;
    if (event.key === "PageDown") next = position + page;
    if (event.key === "PageUp") next = position - page;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = END;
    if (next === null) return;
    event.preventDefault();
    seek(next);
  };

  const onPointerLeave = () => {
    if (!drag && drive !== "auto") setDriveState("auto");
  };

  const advance = (next: number) => {
    setIndex(next);
    setDriveState("manual");
  };

  const onPauseClick = () => {
    paused = !paused;
    syncPause();
    setDriveState("auto");
  };

  /* ── wire and start ── */

  setStillLayer(0, slides[0]!, true);
  syncChrome();
  syncPause();
  syncHint();
  syncCanPan();
  /* Only write the labels this module owns; the pack's `.reel-live` carries its
     own `<i>` dot and its own copy, so it is left as rendered. */
  if (liveExplicit) liveExplicit.textContent = words.live;
  if (footExplicit) footExplicit.textContent = words.label;
  stage.dataset.drive = "auto";

  reducedQuery.addEventListener("change", onReduced);
  panQuery.addEventListener("change", onPan);

  const probe = document.createElement("video");
  playable = typeof probe.canPlayType === "function" && probe.canPlayType('video/mp4; codecs="avc1.42E01E"') !== "";

  stage.addEventListener("pointermove", onPointerMove);
  stage.addEventListener("pointerdown", onPointerDown);
  stage.addEventListener("pointerup", onPointerUp);
  stage.addEventListener("pointercancel", onPointerUp);
  stage.addEventListener("pointerleave", onPointerLeave);
  stage.addEventListener("keydown", onKeyDown);
  stage.addEventListener("wheel", onWheel, { passive: false });
  pauseEl?.addEventListener("click", onPauseClick);
  ticks.forEach((tickEl, i) => tickEl.addEventListener("click", () => advance(i)));

  const observer = new IntersectionObserver((entries) => {
    visible = entries.some((entry) => entry.isIntersecting);
  });
  observer.observe(stage);
  const resizeObserver = new ResizeObserver(() => renderer?.resize());
  resizeObserver.observe(stage);

  onReduced();
  onPan();
  syncFilm();

  let loadHandle = 0;
  const release = () => {
    if (reduced || !playable) return;
    releaseFilms();
  };
  const onLoad = () => {
    loadHandle = onIdle(release);
  };
  if (document.readyState === "complete") loadHandle = onIdle(release);
  else window.addEventListener("load", onLoad, { once: true });

  let bootHandle = 0;
  if (!reduced) bootHandle = onIdle(() => void bootRenderer());

  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    resizeObserver.disconnect();
    reducedQuery.removeEventListener("change", onReduced);
    panQuery.removeEventListener("change", onPan);
    stage.removeEventListener("pointermove", onPointerMove);
    stage.removeEventListener("pointerdown", onPointerDown);
    stage.removeEventListener("pointerup", onPointerUp);
    stage.removeEventListener("pointercancel", onPointerUp);
    stage.removeEventListener("pointerleave", onPointerLeave);
    stage.removeEventListener("keydown", onKeyDown);
    stage.removeEventListener("wheel", onWheel);
    pauseEl?.removeEventListener("click", onPauseClick);
    window.removeEventListener("load", onLoad);
    cancelIdle(loadHandle);
    cancelIdle(bootHandle);
    renderer?.dispose();
    renderer = null;
    film?.remove();
    film = null;
  };
}
