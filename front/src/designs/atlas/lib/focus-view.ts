/**
 * The Unfolded focus presentation adapter (P04).
 *
 * Loaded only by a focus-experiment page (a separate client chunk; the default route never
 * imports it). It owns no navigation state and no camera tween: workspace.ts remains the one
 * owner of scope, selected IDs, filters, ordered homes, follow/manual mode and the navigation
 * revision, and the existing map/journey/reveal controllers remain the camera and map end.
 *
 * What this adapter adds:
 *  - measured safe-frame padding (focus-layout.ts), written only when the measurement changes;
 *  - server-rendered fragment updates for the focus panel (in-place city/hood/home changes),
 *    with stale-response/delayed-photo cancellation and axis-rescale animation;
 *  - link/keyboard/scroll/history all routed through the existing workspace command channel;
 *  - settled polite announcements, Escape/POI/focus restoration and reduced-motion behaviour.
 *
 * Returns an explicit disposer that removes every listener, observer, pending request and hook.
 */
import { isAbortedFetch } from "./abort.ts";
import { FOCUS_MOTION_MS } from "./focus-motion.ts";
import {
	FOCUS_MARKER,
	axisTransitions,
	clipRect,
	rectArea,
	solveClearFrame,
	validRect,
	type Padding,
	type Rect,
} from "./focus-layout.ts";

type Depth = "region" | "city" | "neighbourhood" | "home";
const DEPTH_ORDER: Record<Depth, number> = { region: 0, city: 1, neighbourhood: 2, home: 3 };

type WorkspaceSnapshot = {
	city: string;
	cityName: string;
	hood: string | null;
	hoodLabel: string | null;
	home: string | null;
	scope: "city" | "neighbourhood" | "home";
	camera: "following" | "manual";
	revision: number;
	poi: string | null;
	locale: "en" | "es";
	cards: { slug: string; name: string; hoodKey: string | null; hoodLabel: string | null; lng: number | null; lat: number | null; href: string }[];
	hoods: { key: string; label: string; centroid: [number, number] | null }[];
	center: [number, number] | null;
};

type WorkspaceApi = {
	state(): WorkspaceSnapshot;
	command(detail: Record<string, unknown>): void;
	measure(): void;
};

type FocusLinkTarget = { city: string | null; hood: string | null; dev: string | null };

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const phoneLayout = () => matchMedia("(max-width: 1023px)").matches;
const focusDepthOf = (state: Pick<WorkspaceSnapshot, "scope" | "home" | "hood">): Depth => (state.scope === "home" && state.home ? "home" : state.scope === "neighbourhood" && state.hood ? "neighbourhood" : "city");

function urlKey(url: URL): string {
	return `${url.pathname}?${[...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&")}`;
}

function selectionKey(url: URL): string {
	const params = url.searchParams;
	return `${params.get("city") ?? ""}|${params.get("hood") ?? ""}|${params.get("dev") ?? ""}`;
}

export function initFocusView(): () => void {
	const root = document.querySelector<HTMLElement>("[data-workspace][data-focus-experiment='unfolded']");
	if (!root) return () => {};
	const existingDispose = (root as any).__atlasFocusDispose as (() => void) | undefined;
	if (existingDispose) existingDispose();

	let disposed = false;
	const cleanups: (() => void)[] = [];
	const on = (target: any, type: string, listener: any, options?: any) => {
		if (!target?.addEventListener) return;
		target.addEventListener(type, listener, options);
		cleanups.push(() => target.removeEventListener(type, listener, options));
	};
	const abortController = () => new AbortController();

	let state: WorkspaceSnapshot = {
		city: root.dataset.city ?? "",
		cityName: root.dataset.city ?? "",
		hood: root.dataset.hood || null,
		hoodLabel: null,
		home: root.dataset.dev || null,
		scope: (root.dataset.bootScope as WorkspaceSnapshot["scope"]) ?? "city",
		camera: "following",
		revision: 0,
		poi: null,
		locale: document.documentElement.lang.toLowerCase().startsWith("es") ? "es" : "en",
		cards: [],
		hoods: [],
		center: null,
	};
	let panel = root.querySelector<HTMLElement>("[data-focus-panel]");
	let latestRevision = 0;
	let panelRequestSeq = 0;
	let activeFetch: AbortController | null = null;
	const htmlCache = new Map<string, string>();
	const intent = { seq: 0 };
	let pendingPanel: { panel: HTMLElement; urlKey: string; selection: string; transition?: string; ms?: number; focusRestore?: FocusDescriptor | null } | null = null;
	let focusRestore: FocusDescriptor | null = null;
	let lastFocusedInPanel: FocusDescriptor | null = null;
	let collapsedOnce = false;
	let fallbackButton: HTMLButtonElement | null = null;
	let liveRegion: HTMLElement | null = null;
	let replanned = false;
	let pendingAnnouncement: string | null = null;
	let announceFrame = 0;
	let approachStarted = false;
	let replanArmed = false;
	let mapRaw: any = null;
	let mapRawHandlers: [string, any][] = [];
	let panelSyncQueued = false;
	let lastAnnouncement = "";
	let announceScheduled = 0;

	/* ---------- live region + fallback control ---------- */

	const ensureLive = () => {
		if (liveRegion?.isConnected) return liveRegion;
		liveRegion = document.createElement("p");
		liveRegion.className = "cf__sr";
		liveRegion.setAttribute("data-focus-live", "");
		liveRegion.setAttribute("aria-live", "polite");
		liveRegion.setAttribute("role", "status");
		root?.append(liveRegion);
		return liveRegion;
	};

	const announce = (text: string | null) => {
		pendingAnnouncement = text;
		if (announceFrame) return;
		announceFrame = requestAnimationFrame(() => {
			announceFrame = 0;
			if (disposed || !pendingAnnouncement) return;
			const live = ensureLive();
			live.textContent = "";
			requestAnimationFrame(() => {
				if (!disposed && live.isConnected) live.textContent = pendingAnnouncement ?? "";
			});
		});
	};

	const clearAreaFallback = () => {
		fallbackButton?.remove();
		fallbackButton = null;
		panel?.removeAttribute("data-frame-fallback");
	};

	const showAreaFallback = () => {
		if (!panel) return;
		panel.dataset.frameFallback = "area";
		if (fallbackButton?.isConnected) return;
		fallbackButton = document.createElement("button");
		fallbackButton.type = "button";
		fallbackButton.className = "cf__return-map";
		fallbackButton.dataset.focusReturnMap = "1";
		fallbackButton.textContent = state.locale === "es" ? "Volver al mapa" : "Return to map";
		performance.mark("atlas:focus-area-fallback");
		fallbackButton.addEventListener("click", () => {
			clearAreaFallback();
			(root as any).__atlasWorkspaceApi?.command?.({ action: "recenter" });
		});
		root.append(fallbackButton);
	};

	/* ---------- measured safe frame ---------- */

	const measureOccluders = (): Rect[] => {
		const mapEl = root.querySelector<HTMLElement>("[data-map]");
		const stage = root.querySelector<HTMLElement>("[data-stage]");
		if (!mapEl || !stage) return [];
		const mapRect = mapEl.getBoundingClientRect();
		if (!mapRect.width || !mapRect.height) return [];
		const rects: Rect[] = [];
		const add = (el: Element | null) => {
			if (!(el instanceof HTMLElement)) return;
			const style = getComputedStyle(el);
			if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return;
			const r = el.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0) return;
			const local = clipRect({
				left: r.left - mapRect.left,
				top: r.top - mapRect.top,
				right: r.right - mapRect.left,
				bottom: r.bottom - mapRect.top,
			}, { left: 0, top: 0, right: mapRect.width, bottom: mapRect.height });
			if (validRect(local)) rects.push(local);
		};
		if (panel) {
			if (phoneLayout()) add(panel.querySelector(".cf__sheet"));
			else {
				add(panel.querySelector(".cf__subject"));
				add(panel.querySelector(".cf__compare"));
				add(panel.querySelector(".cf__geo"));
				add(panel.querySelector(".cf__crumb"));
				add(panel.querySelector(".cf__credit"));
			}
		}
		add(root.querySelector(".cw__stage-tools"));
		for (const el of root.querySelectorAll(".cw__stage .ca-map__hud")) add(el);
		add(root.querySelector(".maplibregl-ctrl-scale"));
		add(document.querySelector(".ca-head"));
		return rects;
	};

	const solveFrame = () => {
		const mapEl = root.querySelector<HTMLElement>("[data-map]");
		if (!mapEl) return null;
		const mapRect = mapEl.getBoundingClientRect();
		if (!mapRect.width || !mapRect.height) return null;
		const canvas = { width: mapRect.width, height: mapRect.height };
		const preferred = phoneLayout()
			? { x: canvas.width * 0.5, y: canvas.height * 0.28 }
			: { x: canvas.width * 0.79, y: canvas.height * 0.5 };
		const solve = () => solveClearFrame({ canvas, occluders: measureOccluders(), preferred, marker: FOCUS_MARKER });
		let solution = solve();
		if (!solution.ok && panel && !collapsedOnce) {
			// Collapse optional content and remeasure exactly once; never loop on layout.
			collapsedOnce = true;
			panel.dataset.frameCollapsed = "1";
			solution = solve();
		}
		if (!solution.ok) {
			showAreaFallback();
		} else {
			clearAreaFallback();
		}
		const currentDepth = panel?.dataset.focusDepth;
		if (panel) panel.dataset.frameOk = solution.ok ? "1" : "0";
		if (root) root.dataset.focusClear = `${Math.round(solution.clearRect.left)},${Math.round(solution.clearRect.top)},${Math.round(solution.clearRect.right)},${Math.round(solution.clearRect.bottom)}`;
		if (root) root.dataset.focusTarget = `${Math.round(solution.targetPoint.x)},${Math.round(solution.targetPoint.y)}`;
		if (root) root.dataset.focusDepth = currentDepth ?? "";
		return solution;
	};

	const hooks = {
		measure() {
			if (disposed) return null;
			const solution = solveFrame();
			if (!solution) return null;
			return { padding: solution.padding, collapsed: Boolean(panel?.dataset.frameCollapsed) };
		},
		duration(kind: "city" | "hood", base: number) {
			if (disposed) return base;
			if (kind === "hood") return FOCUS_MOTION_MS["city-hood"];
			return Math.min(base, FOCUS_MOTION_MS["manual-forward"]);
		},
		flightMs() {
			return FOCUS_MOTION_MS["hood-home"];
		},
		flightRedirect: true,
		paddingApplied(info: { moving: boolean; padding: Padding }) {
			if (disposed) return;
			if (!info.moving) {
				replanned = false;
				replanArmed = false;
				return;
			}
			// A resize during travel changes the measured frame and MapLibre's padding write cancels
			// the in-flight ease. Replan once from the live pose; a panel change during continuous
			// scroll does not force a flight.
			if (!replanArmed || replanned) return;
			replanned = true;
			replanArmed = false;
			requestAnimationFrame(() => {
				if (disposed) return;
				(root as any).__atlasWorkspaceApi?.command?.({ action: "reframe" });
			});
		},
	};
	(root as any).__atlasViewHooks = hooks;

	/* ---------- focus + panel helpers ---------- */

	type FocusDescriptor = { href?: string | null; label?: string | null; selector?: string | null; homeSlug?: string | null; hadFocus?: boolean };
	const descriptorOf = (el: Element | null): FocusDescriptor | null => {
		if (!(el instanceof HTMLElement) || !panel?.contains(el)) return null;
		return {
			href: el.getAttribute("href") ?? (el instanceof HTMLAnchorElement ? el.href : null),
			label: el.textContent?.trim().replace(/\s+/g, " ").slice(0, 80) ?? null,
			selector: el.dataset.focusAnchor ?? null,
			hadFocus: true,
		};
	};

	const rowsOf = (panelEl: HTMLElement) => {
		const map = new Map<string, { row: HTMLElement; x: string | null; key: string }>();
		for (const row of panelEl.querySelectorAll<HTMLElement>("[data-focus-row]")) {
			const key = row.dataset.focusKey ?? "";
			if (!key) continue;
			const rule = row.querySelector<HTMLElement>(".cf__row-rule");
			map.set(key, { row, x: rule?.style.getPropertyValue("--cf-x") || null, key });
		}
		return map;
	};

	const restorePanelFocus = (descriptor: FocusDescriptor | null) => {
		if (!descriptor?.hadFocus || !panel) return;
		let target: HTMLElement | null = null;
		if (descriptor.href) {
			const wanted = descriptor.href;
			target = [...panel.querySelectorAll<HTMLAnchorElement>("a[href]")].find((a) => a.href === wanted || a.getAttribute("href") === wanted) ?? null;
			if (!target && wanted.includes("dev=")) {
				const slug = new URL(wanted, location.href).searchParams.get("dev");
				if (slug) target = [...panel.querySelectorAll<HTMLAnchorElement>("a[href]")].find((a) => new URL(a.href, location.href).searchParams.get("dev") === slug) ?? null;
			}
		}
		if (!target && descriptor.label) {
			target = [...panel.querySelectorAll<HTMLElement>("a,button,summary")].find((el) => el.textContent?.trim().replace(/\s+/g, " ").slice(0, 80) === descriptor.label) ?? null;
		}
		if (!target) target = panel.querySelector<HTMLElement>(".cf__crumb-link, .cf__entry-link.is-current, .cf__home-link.is-selected, .cf__crumb-current");
		if (target && !target.matches("a,button,summary,[tabindex]")) target.setAttribute("tabindex", "-1");
		target?.focus({ preventScroll: true });
	};

	const applyPanel = (nextPanel: HTMLElement, options: { oldPanel?: HTMLElement | null; depthFrom?: Depth | null; depthTo?: Depth | null; ms?: number; focusRestore?: FocusDescriptor | null } = {}) => {
		if (disposed) return;
		const oldPanel = options.oldPanel ?? panel;
		const oldRows = oldPanel ? rowsOf(oldPanel) : new Map<string, { row: HTMLElement; x: string | null; key: string }>();
		const oldDepth = (options.depthFrom ?? (oldPanel?.dataset.focusDepth as Depth | undefined) ?? null) as Depth | null;
		const newDepth = (options.depthTo ?? (nextPanel.dataset.focusDepth as Depth | undefined) ?? "city") as Depth;
		const oldDomain = oldPanel?.querySelector<HTMLElement>(".cf__axis-ends span:last-child")?.textContent ?? null;
		const newDomain = nextPanel.querySelector<HTMLElement>(".cf__axis-ends span:last-child")?.textContent ?? null;
		const reduced = reducedMotion();
		const ms = options.ms ?? (newDepth === "home" ? FOCUS_MOTION_MS["hood-home"] : newDepth === "neighbourhood" ? FOCUS_MOTION_MS["city-hood"] : FOCUS_MOTION_MS["manual-forward"]);
		const transitions = axisTransitions(
			[...oldRows.values()].map(({ key, x }) => ({ key, xPercent: x ? parseFloat(x) : null, available: Boolean(x) })),
			[...rowsOf(nextPanel).values()].map(({ key, x }) => ({ key, xPercent: x ? parseFloat(x) : null, available: Boolean(x) })),
		).filter((entry) => entry.changed);

		nextPanel.dataset.focusRevision = String(latestRevision);
		nextPanel.style.setProperty("--cf-motion-ms", `${ms}ms`);
		// Apply the transition's starting positions before insertion so the browser can
		// interpolate old and new positions together instead of cutting the axis.
		if (!reduced && transitions.length) {
			for (const entry of transitions) {
				const row = nextPanel.querySelector<HTMLElement>(`[data-focus-row][data-focus-key="${CSS.escape(entry.key)}"]`);
				if (!row) continue;
				const rule = row.querySelector<HTMLElement>(".cf__row-rule");
				if (rule) row.dataset.cfTargetX = rule.style.getPropertyValue("--cf-x") || (entry.to !== null ? `${entry.to}%` : "");
				for (const el of row.querySelectorAll<HTMLElement>(".cf__row-rule, .cf__row-dot, .cf__row-value")) {
					if (entry.from !== null) el.style.setProperty("--cf-x", `${entry.from}%`);
				}
			}
		}
		const depthGrew = Boolean(oldDepth && DEPTH_ORDER[newDepth] > DEPTH_ORDER[oldDepth]);
		if (!reduced && depthGrew) {
			nextPanel.classList.add("is-entering-deeper", `is-entering-${newDepth}`);
			if (newDepth === "neighbourhood") {
				nextPanel.querySelector(".cf__first-home")?.classList.add("cf-enter-thumb");
				for (const row of nextPanel.querySelectorAll<HTMLElement>('.cf__row[data-focus-key^="hood:"]')) row.classList.add("cf-enter-local");
				for (const note of nextPanel.querySelectorAll<HTMLElement>(".cf__subject-note")) note.classList.add("cf-enter-sample");
			} else if (newDepth === "home") {
				nextPanel.querySelector(".cf__photo--home")?.classList.add("cf-enter-photo");
				nextPanel.querySelector(".cf__subject-media")?.classList.add("cf-enter-media");
			}
		}
		if (!reduced && oldDepth && DEPTH_ORDER[newDepth] < DEPTH_ORDER[oldDepth]) {
			nextPanel.classList.add("is-folding");
		}

		// Late decodes are dropped: the old panel's nodes are detached, and any image that
		// finishes after its revision was superseded has its source removed.
		const rev = String(latestRevision);
		for (const img of nextPanel.querySelectorAll<HTMLImageElement>("img")) {
			if (img.complete) continue;
			img.addEventListener("load", () => {
				if (!nextPanel.isConnected || nextPanel.dataset.focusRevision !== rev) img.removeAttribute("src");
			}, { once: true });
		}

		collapsedOnce = false;
		nextPanel.removeAttribute("data-frame-collapsed");
		nextPanel.removeAttribute("data-frame-fallback");
		let ghost: HTMLElement | null = null;
		if (oldPanel && oldPanel.isConnected) {
			if (!reduced && depthGrew) {
				// Keep the old depth visible underneath while the new one enters, so the old city
				// never disappears at the cut. The ghost is inert, unlabelled and removed at the
				// end of the first half of the motion.
				ghost = oldPanel;
				ghost.classList.add("cf--outgoing");
				ghost.removeAttribute("data-focus-panel");
				ghost.setAttribute("aria-hidden", "true");
				if ("inert" in ghost) (ghost as any).inert = true;
				oldPanel.before(nextPanel);
			} else {
				oldPanel.replaceWith(nextPanel);
			}
		} else root.prepend(nextPanel);
		panel = nextPanel;
		performance.mark("atlas:focus-panel-applied");
		root.dataset.focusUnfolded = newDepth;
		root.dataset.focusDepth = newDepth;
		clearAreaFallback();
		// Force style/layout with the starting values so the next frame transitions from them.
		if (transitions.length && !reduced) void nextPanel.offsetWidth;

		if (ghost) {
			window.setTimeout(() => {
				if (ghost?.isConnected) ghost.remove();
			}, Math.max(240, Math.min(480, Math.round(ms * 0.55))));
		}
		if (!reduced) {
			if (transitions.length) {
				// Starting value already forced a layout; the target value transitions next frame.
				requestAnimationFrame(() => {
					if (disposed || !nextPanel.isConnected) return;
					nextPanel.classList.add("is-rescaling");
					for (const entry of transitions) {
						const row = nextPanel.querySelector<HTMLElement>(`[data-focus-row][data-focus-key="${CSS.escape(entry.key)}"]`);
						const target = entry.to !== null ? `${entry.to}%` : null;
						if (!row || !target) continue;
						const finalX = row.dataset.cfTargetX || target;
						for (const el of row.querySelectorAll<HTMLElement>(".cf__row-rule, .cf__row-dot, .cf__row-value")) {
							el.style.setProperty("--cf-x", finalX);
						}
					}
				});
			}
			// Remove one-shot animation classes after the transition window.
			window.setTimeout(() => {
				if (disposed || !nextPanel.isConnected) return;
				nextPanel.classList.remove("is-entering-deeper", "is-entering-neighbourhood", "is-entering-home", "is-folding", "is-rescaling", "is-approach");
				for (const el of nextPanel.querySelectorAll(".cf-enter-thumb, .cf-enter-local, .cf-enter-sample, .cf-enter-photo, .cf-enter-media")) el.classList.remove("cf-enter-thumb", "cf-enter-local", "cf-enter-sample", "cf-enter-photo", "cf-enter-media");
			}, ms + 120);
		}
		if (oldDomain && newDomain && oldDomain !== newDomain) {
			nextPanel.dataset.axisRescaled = "1";
		}
		const here = new URL(window.location.href);
		nextPanel.dataset.focusSelection = selectionKey(here);
		nextPanel.dataset.focusUrl = urlKey(here);
		nextPanel.dataset.focusApplied = "1";
		// Measure the new occluders before any flight is commanded (synchronous inside the
		// workspace state notification when a prefetched panel is ready).
		root.dispatchEvent(new CustomEvent("atlas:workspace-measure"));
		const restore = options.focusRestore ?? focusRestore;
		focusRestore = null;
		if (restore) restorePanelFocus(restore);
		scheduleSettledAnnouncement(ms + 140);
	};

	/* ---------- fragment loading / state transaction ---------- */

	const fetchPanel = async (url: URL, signal: AbortSignal): Promise<HTMLElement | null> => {
		const key = urlKey(url);
		let html = htmlCache.get(key);
		if (!html) {
			const response = await fetch(url.toString(), { headers: { accept: "text/html" }, credentials: "same-origin", signal });
			if (!response.ok) return null;
			html = await response.text();
			if (htmlCache.size > 16) htmlCache.delete(htmlCache.keys().next().value!);
			htmlCache.set(key, html);
		}
		const parsed = new DOMParser().parseFromString(html, "text/html");
		const next = parsed.querySelector<HTMLElement>("[data-workspace] [data-focus-panel]") ?? parsed.querySelector<HTMLElement>("[data-focus-panel]");
		return next;
	};

	const depthFromOldToNew = (from: Depth | null, to: Depth) => {
		if (!from) return { grew: false, folded: false };
		return { grew: DEPTH_ORDER[to] > DEPTH_ORDER[from], folded: DEPTH_ORDER[to] < DEPTH_ORDER[from] };
	};

	const loadAndApplyForState = () => {
		if (disposed) return;
		const url = new URL(window.location.href);
		const targetKey = urlKey(url);
		const seq = ++panelRequestSeq;
		activeFetch?.abort();
		activeFetch = abortController();
		const signal = activeFetch.signal;
		const oldDepth = (panel?.dataset.focusDepth as Depth | undefined) ?? null;
		const fromDepth = focusDepthOf(state);
		const restore = focusRestore;
		fetchPanel(url, signal)
			.then((next) => {
				if (disposed || signal.aborted || seq !== panelRequestSeq) return;
				if (urlKey(new URL(window.location.href)) !== targetKey) return;
				if (!next) return;
				pendingPanel = null;
				const latest = ((root as any).__atlasWorkspaceApi?.state?.() ?? state) as WorkspaceSnapshot;
				state = latest;
				const depth = focusDepthOf(latest);
				applyPanel(next, { oldPanel: panel, depthFrom: oldDepth ?? fromDepth, depthTo: depth, ms: depth === "home" ? FOCUS_MOTION_MS["hood-home"] : depth === "neighbourhood" ? FOCUS_MOTION_MS["city-hood"] : FOCUS_MOTION_MS["manual-forward"], focusRestore: restore });
			})
			.catch((error) => {
				if (isAbortedFetch(error, signal) || disposed) return;
				// A failed fragment keeps the server-rendered page usable; the link fallback still exists.
				console.warn("[atlas] focus fragment failed", error);
			});
	};

	const queueSettledAnnouncement = () => {
		// Only a settled selection is announced (polite, short). The journey's own settle event
		// drives this; passive scrolling does not produce a stream of alerts.
		if (root.dataset.journey === "moving") return;
		const current = selectionKey(new URL(window.location.href));
		if (panel?.dataset.focusSelection && panel.dataset.focusSelection !== current) return;
		const title = panel?.querySelector<HTMLElement>(".cf__title")?.textContent?.trim() ?? "";
		const price = panel?.querySelector<HTMLElement>(".cf__price")?.textContent?.trim().replace(/\s+/g, " ") ?? "";
		if (!title) return;
		const text = price ? `${title} · ${price}` : title;
		const key = `${current}|${text}`;
		if (key === lastAnnouncement) return;
		lastAnnouncement = key;
		announce(text);
	};
	const scheduleSettledAnnouncement = (delay = 160) => {
		if (disposed) return;
		if (announceScheduled) window.clearTimeout(announceScheduled);
		announceScheduled = window.setTimeout(() => {
			announceScheduled = 0;
			if (!disposed) queueSettledAnnouncement();
		}, delay);
	};

	const onState = (event: Event) => {
		if (disposed) return;
		const detail = (event as CustomEvent).detail as Partial<WorkspaceSnapshot> & { state?: WorkspaceSnapshot };
		const snapshot = ((root as any).__atlasWorkspaceApi?.state?.() ?? detail) as WorkspaceSnapshot;
		state = snapshot;
		latestRevision = state.revision;
		replanned = false;
		replanArmed = false;
		const depth = focusDepthOf(state);
		if (panel && pendingPanel) {
			const current = new URL(window.location.href);
			if (selectionKey(current) === pendingPanel.selection) {
				const next = pendingPanel.panel;
				const restore = pendingPanel.focusRestore ?? null;
				const ms = pendingPanel.ms ?? (depth === "home" ? FOCUS_MOTION_MS["hood-home"] : depth === "neighbourhood" ? FOCUS_MOTION_MS["city-hood"] : FOCUS_MOTION_MS["manual-forward"]);
				pendingPanel = null;
				applyPanel(next, { oldPanel: panel, depthFrom: (panel.dataset.focusDepth as Depth | undefined) ?? null, depthTo: depth, ms, focusRestore: restore });
				return;
			}
		}
		if (panel) {
			// Synchronously reflect the new depth so the sheet/occluder geometry measured by the
			// workspace before the flight already belongs to the destination.
			panel.dataset.focusDepth = depth;
			root.dataset.focusUnfolded = depth;
			root.dataset.focusDepth = depth;
		}
		// Some workspace transactions (passive scroll) call syncChrome just before they
		// replaceState the URL. Re-read the URL after the current task so the fragment fetch
		// always names the destination, never the previous home.
		if (pendingPanel) {
			const current = new URL(window.location.href);
			if (selectionKey(current) !== pendingPanel.selection) {
				pendingPanel = null;
				intent.seq += 1;
			}
		}
		if (panelSyncQueued) return;
		panelSyncQueued = true;
		queueMicrotask(() => {
			panelSyncQueued = false;
			if (disposed) return;
			const current = new URL(window.location.href);
			const currentDepth = focusDepthOf(((root as any).__atlasWorkspaceApi?.state?.() ?? state) as WorkspaceSnapshot);
			// A panel is a presentation of the URL selection/depth, not of unrelated state revisions
			// (POI/category/camera state must not reload or replace the panel).
			if (panel?.dataset.focusApplied === "1" && panel.dataset.focusUrl === urlKey(current) && panel.dataset.focusDepth === currentDepth) return;
			loadAndApplyForState();
		});
	};

	/* ---------- link / keyboard / history selection transaction ---------- */

	const focusedDescriptor = (): FocusDescriptor | null => descriptorOf(document.activeElement);

	const focusLinkFor = (event: Event): HTMLAnchorElement | null => {
		const target = event.target as HTMLElement | null;
		return target?.closest<HTMLAnchorElement>("[data-focus-panel] a[href]") ?? null;
	};

	const onClick = (event: MouseEvent) => {
		if (disposed) return;
		if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		const link = focusLinkFor(event);
		if (!link) return;
		const url = new URL(link.href, window.location.href);
		if (url.origin !== window.location.origin) return;
		if (!/^\/(es\/)?explore\/?$/.test(url.pathname)) return;
		// Region link (no city) keeps its normal full-navigation fallback (the existing region
		// entry document has its own entry controller and still/map lifecycle).
		const city = url.searchParams.get("city");
		if (!city) return;
		event.preventDefault();
		event.stopPropagation();
		const hood = url.searchParams.get("hood");
		const dev = url.searchParams.get("dev");
		const fromKeyboard = event.detail === 0;
		focusRestore = fromKeyboard ? focusedDescriptor() : null;
		if (city !== state.city) {
			(root as any).__atlasWorkspaceApi?.command?.({ action: "city", townSlug: city });
			return;
		}
		const current: URL = new URL(window.location.href);
		// Build the destination from the current URL so the whitelisted experiment flag,
		// units/currency, clock and language all survive the in-place transition.
		const targetUrl = new URL(window.location.href);
		targetUrl.searchParams.set("city", city);
		if (hood) targetUrl.searchParams.set("hood", hood);
		else targetUrl.searchParams.delete("hood");
		if (dev) targetUrl.searchParams.set("dev", dev);
		else targetUrl.searchParams.delete("dev");
		if (selectionKey(targetUrl) === selectionKey(current)) return;
		// Immediate highlight (<= 100 ms): the clicked control is marked pending while the
		// server-rendered fragment resolves; nothing is committed until it arrives.
		const seq = ++intent.seq;
		const originKey = urlKey(current);
		performance.mark("atlas:focus-selection-intent");
		for (const el of panel?.querySelectorAll<HTMLElement>(".is-pending") ?? []) {
			el.classList.remove("is-pending");
			el.removeAttribute("aria-busy");
		}
		link.classList.add("is-pending");
		link.setAttribute("aria-busy", "true");
		performance.mark("atlas:focus-pending");
		activeFetch?.abort();
		activeFetch = abortController();
		const signal = activeFetch.signal;
		const restore = focusRestore;
		fetchPanel(targetUrl, signal)
			.then((next) => {
				if (disposed || signal.aborted || seq !== intent.seq) return;
				if (urlKey(new URL(window.location.href)) !== originKey) return;
				if (!next) {
					window.location.assign(targetUrl.toString());
					return;
				}
				pendingPanel = { panel: next, urlKey: urlKey(targetUrl), selection: selectionKey(targetUrl), focusRestore: restore };
				const action = dev ? { action: "home", slug: dev } : hood ? { action: "hood", key: hood } : { action: "city", townSlug: city };
				(root as any).__atlasWorkspaceApi?.command?.(action);
			})
			.catch((error) => {
				if (isAbortedFetch(error, signal) || disposed) return;
				window.location.assign(url.toString());
			});
	};

	const onKeydown = (event: KeyboardEvent) => {
		if (disposed || event.key !== "Escape") return;
		// Escape exits the topmost reading/POI surface first. In the focus view the POI card is
		// part of the same committed state; close it before the home/record or the reveal fold.
		if (state.poi) {
			event.preventDefault();
			event.stopPropagation();
			const close = root.querySelector<HTMLButtonElement>("[data-poi-close]");
			focusRestore = focusedDescriptor() ?? (fallbackFocusDescriptor());
			if (close) close.click();
			else (root as any).__atlasWorkspaceApi?.command?.({ action: "recenter" });
			return;
		}
		if (state.home) {
			// In the focus presentation the reading surface is the panel itself; Escape closes the
			// record/POI topmost rather than an invisible duplicate R7 card.
			event.preventDefault();
			event.stopPropagation();
			focusRestore = focusedDescriptor() ?? lastFocusedInPanel ?? fallbackFocusDescriptor();
			(root as any).__atlasWorkspaceApi?.command?.({ action: "closeHome" });
		}
	};

	const fallbackFocusDescriptor = (): FocusDescriptor | null => {
		if (!panel) return null;
		const link = panel.querySelector<HTMLAnchorElement>(".cf__home-link.is-selected, .cf__entry-link.is-current, .cf__crumb-link");
		return link ? descriptorOf(link) : null;
	};

	const onDocumentClick = (event: MouseEvent) => {
		if (disposed || !panel?.contains(event.target as Node)) return;
		// Track the last control the reader activated so close/Escape can restore focus.
		const interactive = (event.target as HTMLElement | null)?.closest<HTMLElement>("a,button,summary");
		if (interactive) lastFocusedInPanel = descriptorOf(interactive);
	};

	/* ---------- workspace lifecycle and events ---------- */

	const onMounted = (event: Event) => {
		if (disposed) return;
		const snapshot = ((event as CustomEvent).detail ?? (root as any).__atlasWorkspaceApi?.state?.()) as WorkspaceSnapshot;
		if (snapshot) {
			state = snapshot;
			latestRevision = snapshot.revision;
		}
		panel = root.querySelector<HTMLElement>("[data-focus-panel]");
		if (panel) {
			const here = new URL(window.location.href);
			panel.dataset.focusSelection = selectionKey(here);
			panel.dataset.focusUrl = urlKey(here);
			panel.dataset.focusApplied = "1";
			panel.dataset.focusRevision = String(latestRevision);
			root.dataset.focusUnfolded = panel.dataset.focusDepth ?? state.scope;
		}
		ensureLive();
		attachMapRaw();
		if (root.dataset.atlasFocusApproach === "1" && !approachStarted) startApproach();
		root.dispatchEvent(new CustomEvent("atlas:workspace-measure"));
	};

	const onSettled = () => {
		if (disposed) return;
		if (pendingAnnouncement) {
			announce(pendingAnnouncement);
			pendingAnnouncement = null;
		}
		queueSettledAnnouncement();
	};

	/* ---------- region -> city dashboard approach (capped 1.76 s) ---------- */

	const startApproach = () => {
		approachStarted = true;
		if (disposed) return;
		delete root.dataset.atlasFocusApproach;
		const show = () => {
			if (disposed || !panel || reducedMotion()) return;
			panel.classList.add("is-approach");
			panel.style.setProperty("--cf-motion-ms", `${FOCUS_MOTION_MS["region-city"]}ms`);
			performance.mark("atlas:focus-approach-start");
			window.setTimeout(() => {
				panel?.classList.remove("is-approach");
			}, FOCUS_MOTION_MS["region-city"] + 80);
		};
		const mapEl = root.querySelector<HTMLElement>("[data-map]");
		if (!mapEl || mapEl.dataset.atlasLive === "1") show();
		else mapEl.addEventListener("atlas:map-live", show, { once: true });
	};

	/* ---------- attach ---------- */

	const mapEl = root.querySelector<HTMLElement>("[data-map]");
	const armReplan = () => {
		if (!disposed) replanArmed = true;
	};
	on(window, "resize", armReplan);
	let mapObserver: ResizeObserver | null = null;
	if (typeof ResizeObserver !== "undefined" && mapEl) {
		mapObserver = new ResizeObserver(armReplan);
		mapObserver.observe(mapEl);
	}
	const attachMapRaw = () => {
		const raw = (window as any).__atlasMap?.raw;
		if (!raw || raw === mapRaw || disposed) return;
		detachMapRaw();
		mapRaw = raw;
		const onMoveEnd = () => {
			if (disposed || root.dataset.journey === "moving") return;
			queueSettledAnnouncement();
		};
		try {
			raw.on("moveend", onMoveEnd);
			mapRawHandlers.push(["moveend", onMoveEnd]);
		} catch {
			// The map may already be disposed during a city teardown.
		}
	};
	const detachMapRaw = () => {
		if (!mapRaw) return;
		for (const [type, handler] of mapRawHandlers) {
			try {
				mapRaw.off(type, handler);
			} catch {}
		}
		mapRawHandlers = [];
		mapRaw = null;
	};
	on(mapEl, "atlas:map-live", attachMapRaw);
	on(root, "atlas:workspace-mounted", attachMapRaw);
	on(root, "atlas:workspace-state", onState);
	on(root, "atlas:workspace-mounted", onMounted);
	on(root, "atlas:workspace-settled", onSettled);
	on(root, "click", onClick);
	on(document, "click", onDocumentClick, true);
	on(document, "keydown", onKeydown, true);
	on(mapEl, "atlas:reveal", onSettled);
	on(mapEl, "atlas:workspace-framed", onSettled);
	on(window, "atlas:select-property", onSettled);
	on(root, "focusin", () => {
		if (panel && panel.contains(document.activeElement)) lastFocusedInPanel = focusedDescriptor();
	});

	// Panel links are keyboard reachable and each panel keeps its semantic markup; nothing
	// moves focus on passive state updates. Only close restores the saved initiating control.

	(root as any).__atlasFocusDispose = () => {
		if (disposed) return;
		disposed = true;
		activeFetch?.abort();
		if (announceFrame) cancelAnimationFrame(announceFrame);
		announceFrame = 0;
		if (announceScheduled) window.clearTimeout(announceScheduled);
		announceScheduled = 0;
		for (const cleanup of cleanups.splice(0)) cleanup();
		mapObserver?.disconnect();
		detachMapRaw();
		if ((root as any).__atlasViewHooks === hooks) delete (root as any).__atlasViewHooks;
		fallbackButton?.remove();
		liveRegion?.remove();
		delete (root as any).__atlasFocusDispose;
	};

	// Initial state (in case the workspace controller already mounted before this module).
	const initial = (root as any).__atlasWorkspaceApi?.state?.() as WorkspaceSnapshot | undefined;
	if (initial) {
		state = initial;
		latestRevision = initial.revision;
	}
	if (panel) {
		const here = new URL(window.location.href);
		panel.dataset.focusSelection = selectionKey(here);
		panel.dataset.focusUrl = urlKey(here);
		panel.dataset.focusApplied = "1";
		panel.dataset.focusRevision = String(latestRevision);
		root.dataset.focusUnfolded = panel.dataset.focusDepth ?? state.scope;
	}
	ensureLive();
	attachMapRaw();
	if (root.dataset.atlasFocusApproach === "1") startApproach();
	// One initial measurement so the map opens on the approved clear frame.
	requestAnimationFrame(() => {
		if (disposed) return;
		(root as any).__atlasWorkspaceApi?.measure?.();
		root.dispatchEvent(new CustomEvent("atlas:workspace-measure"));
	});

	return () => (root as any).__atlasFocusDispose?.();
}

