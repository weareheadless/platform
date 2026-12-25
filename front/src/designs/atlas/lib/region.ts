/**
 * The living atlas entry: the coast at a distance, and one deliberate descent.
 *
 * The opening is server-rendered and still: no map engine, no tiles, no place layer. This
 * controller is the only JavaScript on that screen. A city choice is the moment the visit
 * becomes a map: it starts the engine download, reads the city's own server-rendered fragment
 * and the live map in parallel, keeps the (already decoded) coast in place while both arrive,
 * and hands over at the coast's own camera. The live map then continues the descent from that
 * matched view to the city. The still is never stretched into street detail.
 *
 * Reduced motion skips the transform and the approach: the city view is simply the next view.
 */

import { isAbortedFetch } from "./abort.ts";

export const REGION_VIEW = {
	center: [-87.54, 20.52] as [number, number],
	zoom: 9.1,
	pitch: 0,
	bearing: 0,
};

/** Web Mercator, the map's own projection, on a 1600 × 900 overview. */
export function regionPercent(lng: number, lat: number, width = 1600, height = 900) {
	const world = 512 * Math.pow(2, REGION_VIEW.zoom);
	const project = (lon: number, latitude: number) => {
		const x = ((lon + 180) / 360) * world;
		const clamped = Math.max(-85.0511, Math.min(85.0511, latitude));
		const y = (0.5 - Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360)) / (2 * Math.PI)) * world;
		return { x, y };
	};
	const center = project(REGION_VIEW.center[0], REGION_VIEW.center[1]);
	const point = project(lng, lat);
	return {
		x: ((width / 2 + point.x - center.x) / width) * 100,
		y: ((height / 2 + point.y - center.y) / height) * 100,
	};
}

type WorkspaceModule = typeof import("./workspace");

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function initRegion() {
	const root = document.querySelector<HTMLElement>("[data-atlas-entry]");
	if (!root) return;
	const status = root.querySelector<HTMLElement>("[data-entry-status]");
	const media = root.querySelector<HTMLElement>("[data-entry-media]");
	const eyebrow = root.querySelector<HTMLElement>("[data-entry-eyebrow]");
	const progressEl = root.querySelector<HTMLElement>("[data-entry-progress]");
	const progressFill = root.querySelector<HTMLElement>("[data-entry-progress-fill]");
	const main = root.closest("main") ?? document.body;
	let busy = false;
	let slowTimer = 0;
	let progressValue = 0;
	let chosenName = "";

	const announce = (text: string) => {
		if (status) status.textContent = text;
	};
	/**
	 * Real milestones only. The bar never runs on a timer: it moves when the fragment arrives,
	 * the engine is parsed, the map is ready and useful geography is painted. Values are
	 * monotonic so a parallel milestone cannot move it backwards.
	 */
	const progress = (value: number, label: string) => {
		const next = Math.max(progressValue, Math.min(100, Math.round(value)));
		if (next === progressValue && progressEl && !progressEl.hidden) {
			if (status) status.setAttribute("aria-valuetext", label);
			return;
		}
		progressValue = next;
		if (progressEl) {
			progressEl.hidden = false;
			progressEl.setAttribute("aria-valuenow", String(next));
			progressEl.setAttribute("aria-valuetext", label);
		}
		if (progressFill) progressFill.style.width = `${next}%`;
		if (status) status.setAttribute("aria-valuetext", label);
		if (chosenName) announce(`${chosenName} · ${label}…`);
	};
	const restore = (url: URL) => {
		window.location.assign(url.toString());
	};
	const engineReady = () => progress(65, "Map engine ready");
	document.addEventListener("atlas:engine-ready", engineReady, { once: true });

	let finish = () => {};
	const startSlow = (url: URL, map: HTMLElement | null, name: string) => {
		if (!root.isConnected) return;
		root.classList.add("is-slow");
		announce(`${name} · ${status?.dataset.slow ?? ""}`.trim());
		if (!root.querySelector("[data-entry-slow-actions]")) {
			const actions = document.createElement("div");
			actions.className = "atlas-entry__slow-actions";
			actions.dataset.entrySlowActions = "1";
			const cont = document.createElement("button");
			cont.type = "button";
			cont.className = "atlas-entry__button";
			cont.textContent = status?.dataset.continue ?? "Continue";
			cont.addEventListener("click", () => finish());
			const retry = document.createElement("button");
			retry.type = "button";
			retry.className = "atlas-entry__button atlas-entry__button--quiet";
			retry.textContent = status?.dataset.retry ?? "Retry";
			retry.addEventListener("click", () => {
				announce(`${name} · ${status?.dataset.preparing ?? ""}`.trim());
				map?.dispatchEvent(new CustomEvent("atlas:map-retry"));
				armSlow(url, map, name);
			});
			actions.append(cont, retry);
			root.append(actions);
		}
	};
	const armSlow = (url: URL, map: HTMLElement | null, name: string) => {
		clearTimeout(slowTimer);
		slowTimer = window.setTimeout(() => startSlow(url, map, name), 9000);
	};

	const activate = async (event: MouseEvent) => {
		const target = event.target as HTMLElement | null;
		const link = target?.closest<HTMLAnchorElement>("[data-entry-city], [data-focus-entry]");
		if (!link) return;
		if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		if (link.matches("[data-focus-entry]") && !link.dataset.focusEntry?.startsWith("city:")) return;
		const url = new URL(link.href, window.location.href);
		// Carry presentation-language/currency params (units, clock, focus flag) from the
		// opening URL into the in-place city URL so the handover does not reset them.
		for (const [key, value] of new URL(window.location.href).searchParams) {
			if (!url.searchParams.has(key)) url.searchParams.set(key, value);
		}
		event.preventDefault();
		if (busy) return;
		busy = true;
		const name = link.dataset.cityName ?? link.dataset.entryName ?? link.querySelector(".cf__entry-name")?.textContent?.trim() ?? link.textContent?.trim() ?? "";
		chosenName = name;
		root.setAttribute("aria-busy", "true");
		root.classList.add("is-approaching");
		announce(`${status?.dataset.loading ?? "Opening"} ${name}…`);
		progress(5, "Request received");
		// The synchronous feedback the 100 ms budget refers to: class, status, selected name.
		performance.mark("atlas:city-feedback");
		// Immediate, measured feedback: the intent mark is the clock the rest is compared to.
		performance.mark("atlas:city-intent");
		performance.mark("atlas:overview-transition-start");
		if (eyebrow) eyebrow.textContent = name;
		if (media && !reduced()) {
			const lng = Number(link.dataset.lng);
			const lat = Number(link.dataset.lat);
			if (Number.isFinite(lng) && Number.isFinite(lat)) {
				const point = regionPercent(lng, lat);
				media.style.setProperty("--entry-origin-x", `${point.x.toFixed(2)}%`);
				media.style.setProperty("--entry-origin-y", `${point.y.toFixed(2)}%`);
			}
		}
		// One visit can carry the descent: the workspace reads this and clears it. Direct links
		// never set it, so a shared city/area/home URL opens at its destination without an intro.
		try {
			sessionStorage.setItem("atlas:descent", url.searchParams.get("city") ?? "");
		} catch {
			// no storage: the city simply opens at its destination view
		}

		performance.mark("atlas:fragment-request");
		const html = fetch(url.toString(), { headers: { accept: "text/html" }, credentials: "same-origin" }).then((response) => {
			if (!response.ok) throw new Error(`city ${response.status}`);
			performance.mark("atlas:fragment-response");
			progress(30, "City data received");
			return response.text();
		});
		// Both start now, not after the HTML arrives: the engine and the city fragment are one
		// intent. `preloadMapEngine` begins the MapLibre download; the workspace call below
		// reuses that same promise and never creates a second engine.
		const workspace = (import("./workspace") as Promise<WorkspaceModule>).then((module) => {
			performance.mark("atlas:workspace-module");
			return module;
		});
		void import("./map-client").then((module) => {
			performance.mark("atlas:map-client-module");
			return module.preloadMapEngine();
		}).catch(() => {});
		try {
			const [body, module] = await Promise.all([html, workspace]);
			performance.mark("atlas:fragment-body");
			if (document.querySelector("[data-workspace]")) return;
			const page = new DOMParser().parseFromString(body, "text/html");
			const next = page.querySelector<HTMLElement>("[data-workspace]");
			if (!next || next.dataset.city !== url.searchParams.get("city")) throw new Error("city fragment is not this city");
			const nextMap = next.querySelector<HTMLElement>("[data-map]");
			if (!nextMap) throw new Error("city fragment has no map");
			// P04: a focus experiment descent carries the dashboard handover schedule (capped
			// at 1.76 s) on the adopted workspace; the map keeps its full opening shot.
			if (next.dataset.focusExperiment === "unfolded") next.dataset.atlasFocusApproach = "1";
			performance.mark("atlas:fragment-parsed");
			// The city page's own stylesheet arrives with its fragment. The opening carries only
			// the entry CSS; this is the first moment the workspace CSS is needed, so it is
			// added now rather than paid for by every visitor who never chooses a city.
			const workspaceStyle = [...page.querySelectorAll("style")].find((style) => style.textContent?.includes("cw__rail"));
			if (workspaceStyle) {
				const existingWorkspace = document.querySelector("style[data-atlas-workspace-css]");
				if (!existingWorkspace) {
					const style = document.createElement("style");
					style.dataset.atlasWorkspaceCss = "1";
					style.textContent = workspaceStyle.textContent;
					document.head.append(style);
				} else if (existingWorkspace.textContent !== workspaceStyle.textContent) {
					// The focus entry carries entryCss + focusCss; the city fragment adds workspaceCss
					// (and the same focusCss). Replace with the city's complete stylesheet so the
					// focus panel does not lose its rules while both documents share one head.
					existingWorkspace.textContent = workspaceStyle.textContent;
				}
			}
			performance.mark("atlas:fragment-styled");
			nextMap.dataset.atlasDescent = JSON.stringify({ view: REGION_VIEW });
			document.title = page.title || document.title;
			const description = page.querySelector('meta[name="description"]')?.getAttribute("content");
			if (description) document.querySelector('meta[name="description"]')?.setAttribute("content", description);
			history.pushState({ city: url.searchParams.get("city") }, "", `${url.pathname}${url.search}`);
			// The language switch follows the new view without a reload.
			const lang = document.querySelector<HTMLAnchorElement>(".ca-lang");
			if (lang) {
				const other = lang.getAttribute("hreflang");
				if (other) lang.href = `${other === "es" ? "/es" : ""}${url.pathname.replace(/^\/es(?=\/)/, "")}${url.search}`;
			}
			root.classList.add("is-handover");
			main.append(next);
			performance.mark("atlas:fragment-appended");
			root.inert = true;
			root.setAttribute("aria-hidden", "true");
			progress(52, "Building the city");
			const mapReady = () => progress(80, "Placing the city");
			if (nextMap.dataset.atlasReady === "1" || nextMap.dataset.atlasLive === "1") mapReady();
			else nextMap.addEventListener("atlas:map-ready", mapReady, { once: true });
			if (next.dataset.focusExperiment === "unfolded") {
				// The focus presentation adapter is a separate default-off client chunk; load it
				// only for the experiment and register its hooks before the workspace mounts.
				try {
					const focus = await import("./focus-view");
					focus.initFocusView();
				} catch (error) {
					console.warn("[atlas] focus view module failed", error);
				}
			}
			module.initWorkspace();
			performance.mark("atlas:fragment-init");
			const mapLive = new Promise<void>((resolve) => {
				if (nextMap.dataset.atlasLive === "1") resolve();
				else nextMap.addEventListener("atlas:map-live", () => resolve(), { once: true });
			});
			armSlow(url, nextMap, name);
			finish = () => {
				clearTimeout(slowTimer);
				root.classList.add("is-live");
				window.setTimeout(() => root.remove(), reduced() ? 0 : 460);
			};
			const live = await Promise.race([mapLive.then(() => true), new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 12000))]);
			if (live || nextMap.dataset.atlasLive === "1") {
				progress(100, "Live map");
				finish();
				if (event.detail === 0) next.querySelector<HTMLElement>("[data-trail-city]")?.focus({ preventScroll: true });
			} else {
				// The slow notice offers Continue/Retry, but a map that does arrive late still
				// completes the handover on its own (the still must not stay stacked over the
				// live workspace when the engine merely took longer than the notice window).
				startSlow(url, nextMap, name);
				void mapLive.then(() => {
					if (!root.isConnected || nextMap.dataset.atlasLive !== "1") return;
					progress(100, "Live map");
					finish();
				});
			}
		} catch (error) {
			if (isAbortedFetch(error)) return;
			console.warn("[atlas] city descent failed", error);
			restore(url);
		}
	};

	root.addEventListener("click", (event) => void activate(event));
	// Back from the fragment view is the regional page again. The city controller handles
	// city → area; only leaving the swapped page needs the original document.
	window.addEventListener("popstate", () => {
		const hasWorkspace = Boolean(document.querySelector("[data-workspace]"));
		const hasCity = Boolean(new URL(window.location.href).searchParams.get("city"));
		// Back to the opening, or forward into a city from a page that never swapped, needs the
		// original document. City → city and city → area are the workspace controller's.
		if (!hasWorkspace || !hasCity) window.location.reload();
	});
}
