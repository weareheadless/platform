/**
 * W2 Explore client orchestration: in-place selection/history over the SSR model, detail
 * return state (camera/filters/selection) and the combined Three world mount.
 * The world opens by itself on a town whose geometry ships (idle-time import, after the
 * still plate has painted); the explicit control stays as the retry path. No second
 * renderer is created and every failure keeps the SSR catalogue, links and selection usable.
 */

import { renderListingDetail, type DetailStrings } from "./listing-detail-html";
import type { ListingDetail } from "./listing-detail";
import { routeLeaders, type LeaderRoute } from "./leader-router";
import {
	compareStrings,
	computeCompareMarks,
	renderComparePhoneBody,
	renderCompareSheetBody,
	type CompareHome,
	type CompareMarks,
	type CompareStrings,
} from "./explore-compare";
import { railLabels, railRowsHtml, type ExploreRail } from "./explore-rail";
import { worldPoint } from "./world-extent";
import type { AtlasLiveData, WorldTrafficSignal } from "./live-types";
import { compactWorldTraffic } from "./live-model";

type BenchmarkPayload = {
	scope: string;
	key: string;
	label: string;
	total: number;
	priced: number;
	withheld: number;
	medianUsd: number | null;
	medianDisplay: string | null;
	sample: string;
	status: string;
	statusLabel: string | null;
	asOf: string | null;
	asOfDisplay: string | null;
	missing: { reason: string; count: number; label: string }[];
	exclusionText: string;
};
type HomePayload = {
	slug: string;
	title: string;
	town: string;
	townSlug: string;
	hoodKey: string | null;
	hoodLabel: string | null;
	detailHref: string;
	exploreHref: string;
	exploreHrefWithPage: string;
	askUsd: number | null;
	askDisplay: string;
	priceDisplay: string;
	isFrom: boolean;
	available: boolean;
	unavailableReason: string | null;
	priceState: string;
	priceStateLabel: string;
	priceSecondary: string | null;
	priceSheetDate: string | null;
	priceSheetDateDisplay: string | null;
	sourceAskDisplay: string | null;
	priceListPrefix: string;
	deltaFormatted: string | null;
	deltaText: string | null;
	deltaCaption: string | null;
	facts: { label: string; value: string }[];
	photo: string | null;
	photoAlt: string | null;
	photoPosition?: string | null;
	noCoords: boolean;
	noCoordsLabel: string;
	precisionLabel: string;
	noVerifiedRooftop: boolean;
	areaLabel: string;
	coordinates: string | null;
	lat: number | null;
	lng: number | null;
	neighbourhood: string | null;
	outsideWorld: boolean;
	confidence: { level: "high" | "medium" | "low"; label: string } | null;
};
type Payload = {
	locale: "en" | "es";
	units: "usd" | "mxn";
	citySlug: string;
	cityName: string;
	homeHref: string;
	detailBase: string;
	explorePath: string;
	queryString: string;
	selectedSlug: string | null;
	filters: { city: string | null; hood: string | null; type: string | null; state: string | null; beds: number | null; sort: string; page: number };
	fxAsOf: string | null;
	fxFresh: boolean;
	fxLine: string;
	fxRate: number | null;
	fxBase: string;
	worldListings: { slug: string; title: string; lat: number | null; lng: number | null; neighbourhood: string | null; hoodKey: string | null; state: string; priceLabel: string; priceOnRequest: boolean; outsideWorld: boolean; updatedAt: string | null }[];
	latestHomes: LatestHomePayload[];
	latestLabels: { heading: string; updatedPrefix: string; priceOnRequest: string };
	nearbyPois: Record<string, NearbyPoiPayload[]>;
	rail: ExploreRail;
	comparePicks: string[];
	compareHomes: Record<string, CompareHome>;
	compareStrings: CompareStrings;
	compareMarks: CompareMarks;
	compareSnapshotTotal: number;
	worldModelled: boolean;
	markerPoints: Record<string, { x: number; y: number }>;
	region: BenchmarkPayload;
	city: BenchmarkPayload;
	hoods: Record<string, BenchmarkPayload>;
	homes: Record<string, HomePayload>;
	details: Record<string, ListingDetail>;
	detailStrings: DetailStrings;
	hoodLabels: Record<string, string>;
	strings: Record<string, string>;
};

type WorldCamera = {
	pose: { x: number; y: number; z: number; headingDeg: number; pitchDeg: number };
	restView: "city" | "neighbourhood" | "listing";
	activeView: "city" | "neighbourhood" | "listing" | null;
	free: boolean;
};
type WorldSelection = {
	id?: string | null;
	slug?: string | null;
	name?: string;
	areaLabel?: string;
	lng?: number | null;
	lat?: number | null;
	precisionNote?: string;
	href?: string;
	priceLabel?: string;
	nearbyPois?: NearbyPoiPayload[];
};
type WorldState = { status?: string; fallbackReason?: string | null; opening?: unknown };
type WorldEvent = { type: string; [key: string]: unknown };
type LatestHomePayload = {
	slug: string;
	title: string;
	detailHref: string;
	exploreHref: string;
	photo: string;
	photoAlt: string | null;
	photoPosition?: string | null;
	priceLabel: string;
	priceOnRequest: boolean;
	updatedAt: string;
	updatedLabel: string;
	lat: number;
	lng: number;
	neighbourhood: string | null;
};
type NearbyPoiPayload = {
	lng: number;
	lat: number;
	name: string | null;
	category: string;
	meters: number;
	distance: string;
	label: string;
};
type WorldPin = { id: string; slug: string; name: string; lng: number; lat: number; priceLabel?: string; priceOnRequest?: boolean; updatedAt?: string | null };
type OpeningHome = {
	slug: string;
	title: string;
	photo: string;
	photoAlt: string | null;
	photoPosition?: string | null;
	priceLabel: string;
	updatedLabel: string;
	lng: number;
	lat: number;
};
type WorldHandle = {
	ready?: Promise<WorldState | unknown>;
	start?: () => Promise<unknown>;
	update?: (patch: Record<string, unknown>) => unknown;
	select?: (selection: WorldSelection | null, opts?: { frame?: boolean; immediate?: boolean }) => unknown;
	setView?: (view: string, opts?: { frameSelection?: boolean; immediate?: boolean }) => unknown;
	getCamera?: () => WorldCamera | null;
	restoreCamera?: (camera: WorldCamera) => unknown;
	projectGround?: (x: number, z: number, y?: number) => { x: number; y: number; behind: boolean } | null;
	pinScreen?: (slug: string) => { x: number; y: number; behind: boolean; onScreen?: boolean; height?: number } | null;
	projection?: () => { fovDeg: number; aspect: number; width: number; height: number } | null;
	setPickedPins?: (entries: Array<{ slug: string; order?: number }>) => number;
	setFrameHook?: (fn: (() => void) | null) => boolean;
	setTraffic?: (traffic: WorldTrafficSignal | null) => unknown;
	coordinateFrame?: () => { originLonLat: [number, number]; mPerDeg: { m_lon: number; m_lat: number } } | null;
	getState?: () => WorldState;
	retry?: () => Promise<unknown>;
	interrupt?: () => void;
	skipOpening?: () => unknown;
	replayOpening?: (opts?: { immediate?: boolean }) => unknown;
	getOpening?: () => unknown;
	resize?: () => unknown;
	destroy?: () => unknown;
};
type Pose = WorldCamera;
const WORLD_VIEW = "city" | "neighbourhood" | "listing";
const POSE_KEY = "atlas:explore:poses";
const RETURN_KEY = "atlas:explore:return";
const SHEET_KEY = "atlas:explore:sheet";
const SIDE_KEY = "atlas:explore:side";

const esc = (value: unknown): string =>
	String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

function readStorage<T>(key: string, fallback: T): T {
	try {
		const raw = window.sessionStorage.getItem(key);
		return raw ? (JSON.parse(raw) as T) : fallback;
	} catch {
		return fallback;
	}
}
function writeStorage(key: string, value: unknown) {
	try {
		window.sessionStorage.setItem(key, JSON.stringify(value));
	} catch {
		// storage can be unavailable; history.state still carries the pose
	}
}

function hasWebGL(): boolean {
	try {
		const canvas = document.createElement("canvas");
		const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
		if (!gl) return false;
		const lose = (gl as WebGLRenderingContext).getExtension?.("WEBGL_lose_context");
		lose?.loseContext();
		return true;
	} catch {
		return false;
	}
}

function isCamera(value: unknown): value is WorldCamera {
	if (!value || typeof value !== "object") return false;
	const source = value as Record<string, unknown>;
	const pose = source.pose as Record<string, unknown> | undefined;
	return Boolean(pose && typeof pose === "object" && ["x", "y", "z", "headingDeg", "pitchDeg"].every((key) => typeof pose[key] === "number" && Number.isFinite(pose[key] as number)));
}

export function initExplore() {
	const root = document.querySelector<HTMLElement>("[data-explore]");
	if (!root) return;
	const payloadNode = root.querySelector<HTMLScriptElement>("[data-explore-payload]");
	if (!payloadNode?.textContent) return;
	let payload: Payload;
	try {
		payload = JSON.parse(payloadNode.textContent) as Payload;
	} catch {
		return;
	}
	const q = (selector: string) => root.querySelector<HTMLElement>(selector);
	const qa = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
	let livePayload: AtlasLiveData | null = null;
	function readLivePayload(): AtlasLiveData | null {
		if (livePayload) return livePayload;
		const node = root?.querySelector<HTMLScriptElement>("[data-live-payload]") ?? document.querySelector<HTMLScriptElement>("[data-live-payload]");
		if (!node?.textContent) return null;
		try {
			const parsed = JSON.parse(node.textContent) as AtlasLiveData;
			if (parsed?.schema === "atlas-live-data/1") livePayload = parsed;
		} catch {
			// panel payload malformed or absent: fall back to simulated traffic
		}
		return livePayload;
	}
	function currentWorldTraffic(): WorldTrafficSignal | null {
		const data = readLivePayload();
		return data ? compactWorldTraffic(data) : null;
	}
	function applyLiveTraffic(data: AtlasLiveData): void {
		livePayload = data;
		const traffic = compactWorldTraffic(data);
		try { world?.setTraffic?.(traffic); } catch { /* traffic update must never break selection */ }
	}
	window.addEventListener("atlas:live-data", (event) => {
		const detail = (event as CustomEvent<AtlasLiveData>).detail;
		if (detail && detail.schema === "atlas-live-data/1") applyLiveTraffic(detail);
	});
	const es = payload.locale === "es";
	const strings = payload.strings;
	const subjectEl = q("[data-explore-subject]");
	// The world-first home keeps the destination picker above the part of the subject the
	// controller rewrites on every selection.
	const subjectBodyEl = q("[data-explore-subject-body]") ?? subjectEl;
	const compareRowsEl = q("[data-explore-compare-rows]");
	const notesEl = q("[data-explore-notes]");
	const geoActiveEl = q("[data-geo-active]");
	const crumbsEl = q("[data-explore-crumbs] ol");
	const statusEl = q("[data-explore-status]");
	const worldMount = q("[data-world-mount]");
	const worldButton = q<HTMLButtonElement>("[data-world-activate]");
	const worldError = q("[data-world-error]");
	const worldErrorText = q("[data-world-error-text]");
	const worldRetry = q<HTMLButtonElement>("[data-world-retry]");
	const fallbackEl = q("[data-world-fallback]");
	const detailEl = q("[data-explore-detail]");
	const browserEl = q("[data-explore-browser]");
	const sideEl = q("[data-explore-side]");
	const sheetToggle = q<HTMLButtonElement>("[data-explore-sheet-toggle]");
	const sheetBody = q("[data-explore-sheet-body]");
	const sheetLabel = q("[data-sheet-toggle-label]");
	const sheetSummary = q("[data-sheet-summary]");
	const sheetText = {
		hide: es ? "Ocultar panel" : "Hide panel",
		show: es ? "Mostrar panel" : "Show panel",
	};

	let currentSlug: string | null = payload.selectedSlug;
	/** On-demand gallery cache (per slug) and the single in-flight request for the open panel. */
	const galleryCache = new Map<string, ListingDetail["photos"]>();
	let galleryRequest: { slug: string; controller: AbortController } | null = null;
	let world: WorldHandle | null = null;
	let worldModule: Record<string, unknown> | null = null;
	let worldBusy = false;
	// Slug whose listing frame was already requested while the world was still assembling.
	// One selection must produce one opening redirect, so mountWorld must not re-frame it.
	let framedDuringMount: string | null = null;
	let pose: Pose | null = null;
	let liveRestore: Pose | null = null;
	let liveStatusTimer = 0;
	// Compare state (docs/design/browse-compare.md §7): stable pick order, URL-owned.
	const compareLabels = compareStrings(payload.locale);
	let picks: string[] = (payload.comparePicks ?? []).filter((slug) => Boolean(payload.compareHomes?.[slug])).slice(0, 4);
	if (payload.rail) payload.rail.labels = railLabels(payload.locale);
	let compareOpen = root.dataset.compare === "open" && picks.length >= 2;
	let compareDiff = false;
	let phoneTab: "browse" | "detail" | "compare" = (root.dataset.phoneTab as "browse" | "detail" | "compare") || "browse";
	let phonePairIndex = 0;
	let compareOpener: HTMLElement | null = null;
	let preSheetCamera: WorldCamera | null = null;
	let preDetailCamera: WorldCamera | null = null;
	let pickEaseBaseCamera: WorldCamera | null = null;
	let cameraAnim = 0;

	function urlKey(): string {
		return `${location.pathname}${location.search}`;
	}
	function savePose() {
		if (!pose) return;
		const poses = readStorage<Record<string, Pose>>(POSE_KEY, {});
		poses[urlKey()] = pose;
		// Bound session storage to the latest 30 scopes/selections.
		const keys = Object.keys(poses);
		for (const key of keys.slice(0, Math.max(0, keys.length - 30))) delete poses[key];
		writeStorage(POSE_KEY, poses);
	}
	/**
	 * Camera to restore on mount only for an explicit return from detail or a
	 * history/state restore of the same URL. A plain warm revisit keeps no restore so
	 * the bounded opening plays on every normal visit (renderer handoff).
	 */
	function explicitReturnPose(): Pose | null {
		const rec = readStorage<{ href?: string; pose?: unknown; savedAt?: number } | null>(RETURN_KEY, null);
		if (rec && typeof rec.href === "string" && rec.href === urlKey() && isCamera(rec.pose)) {
			try {
				window.sessionStorage.removeItem(RETURN_KEY);
			} catch {
				// ignore storage restrictions
			}
			return rec.pose;
		}
		const state = history.state as { atlasExplore?: { pose?: unknown; key?: string } } | null;
		if (isCamera(state?.atlasExplore?.pose) && state?.atlasExplore?.key === urlKey()) return state.atlasExplore.pose;
		return null;
	}
	function selectionFor(slug: string | null): WorldSelection | null {
		const home = slug ? payload.homes[slug] ?? null : null;
		if (!home) return null;
		// Outside the packaged region there is no pin to select and no place to fly to; the
		// rail row says so instead of pointing the camera at a clamped coordinate.
		if (home.outsideWorld) return null;
		return {
			id: home.slug,
			slug: home.slug,
			name: home.title,
			areaLabel: home.areaLabel || home.hoodLabel || payload.cityName,
			lng: home.lng,
			lat: home.lat,
			precisionNote: strings.precisionNote ?? undefined,
			href: home.detailHref,
			// The popup prints a price only when the listing has a starting ask.
			priceLabel: home.available ? home.priceDisplay : undefined,
			nearbyPois: (payload.nearbyPois[home.slug] ?? []).slice(0, 12),
		};
	}
	function worldViewFor(slug: string | null): (typeof WORLD_VIEW)[number] {
		return slug ? "listing" : payload.filters.hood ? "neighbourhood" : "city";
	}
	function syncWorldSelection(slug: string | null, opts: { frame?: boolean; restore?: Pose | null } = {}) {
		if (!world) return;
		const selection = selectionFor(slug);
		const view = worldViewFor(slug);
		try {
			if (opts.restore) {
				world.update?.({ camera: opts.restore, selection, view, frameSelection: false });
				return;
			}
			const frameSelection = Boolean(slug) && (opts.frame ?? true);
			world.update?.({ selection, view, frameSelection });
			// Record that this slug was framed so a selection made mid-assembly is not
			// framed a second time by mountWorld's post-boot branch.
			if (frameSelection && typeof world.update === "function") framedDuringMount = slug;
		} catch {
			// world failure must not block selection
		}
	}
	function pushHistoryState(slug: string | null) {
		try {
			history.replaceState({ ...(history.state ?? {}), atlasExplore: { slug, pose, picks: [...picks], compareOpen, key: urlKey() } }, "", location.href);
		} catch {
			// ignore history state restrictions
		}
	}

	function announce(message: string) {
		if (!statusEl) return;
		if (liveStatusTimer) window.clearTimeout(liveStatusTimer);
		statusEl.textContent = message;
		liveStatusTimer = window.setTimeout(() => {
			if (statusEl) statusEl.textContent = "";
		}, 3200);
	}

	/* ---------- browse + compare (docs/design/browse-compare.md) ---------- */
	const isPhone = () => window.matchMedia("(max-width: 1023px)").matches;
	const isNarrowPhone = () => window.matchMedia("(max-width: 760px)").matches;
	const isHomeSurface = () => root.dataset.surface === "home";
	const isReduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	type SheetSnap = "peek" | "half" | "full";
	let actionObserver: MutationObserver | null = null;
	/**
	 * The runtime's action buttons carry long text labels; on narrow Home they become compact
	 * icon buttons, so keep accessible names localized on the button itself (EN/ES).
	 */
	function syncWorldActionLabels() {
		const fly = q<HTMLButtonElement>("#btn-fly");
		const reset = q<HTMLButtonElement>("#btn-reset");
		if (fly) {
			const on = fly.getAttribute("aria-pressed") === "true" || fly.classList.contains("fly-on");
			const label = on
				? es ? "Detener recorrido aéreo" : "Stop aerial tour"
				: es ? "Recorrido aéreo" : "Aerial tour";
			fly.setAttribute("aria-label", label);
			fly.setAttribute("title", label);
		}
		if (reset) {
			const label = es ? "Reiniciar vista" : "Reset view";
			reset.setAttribute("aria-label", label);
			reset.setAttribute("title", label);
		}
	}
	function watchWorldActionLabels() {
		syncWorldActionLabels();
		if (actionObserver) {
			actionObserver.disconnect();
			actionObserver = null;
		}
		const fly = q<HTMLButtonElement>("#btn-fly");
		if (!fly || typeof MutationObserver === "undefined") return;
		actionObserver = new MutationObserver(() => syncWorldActionLabels());
		actionObserver.observe(fly, { attributes: true, attributeFilter: ["aria-pressed", "class"] });
	}
	/** Home opens at peek or half, whichever leaves the world at least 55% of the viewport. */
	function narrowHomeInitialSnap(): SheetSnap {
		const vh = window.innerHeight || 1;
		const stageH = root.clientHeight || vh;
		return stageH * 0.5 >= vh * 0.55 ? "half" : "peek";
	}
	// World chrome yields to the Compare tab and to the full-sheet state on narrow phones;
	// on the older tablet layout it keeps its original 30% rule. Crowded peek secondary chrome
	// is hidden in CSS (data-snap="peek") so the world stays clear.
	function phoneChromeCompact(): boolean {
		if (!isPhone()) return false;
		if (isNarrowPhone()) return phoneTab === "compare" || phoneTab === "detail" || root.dataset.snap === "full";
		if (phoneTab === "compare") return true;
		if (root.dataset.sheet === "closed") return false;
		const pct = parseFloat(getComputedStyle(root).getPropertyValue("--p-top").trim());
		return Number.isFinite(pct) && pct / 100 <= 0.3;
	}
	function syncPhoneChrome(): void {
		if (!isPhone()) {
			delete root.dataset.phoneChrome;
			return;
		}
		root.dataset.phoneChrome = phoneChromeCompact() ? "compact" : "full";
	}
	const pickOrder = (slug: string | null | undefined): number | null => {
		if (!slug) return null;
		const index = picks.indexOf(slug);
		return index >= 0 ? index + 1 : null;
	};
	function cloneCamera(camera: WorldCamera): WorldCamera {
		return {
			pose: { ...camera.pose },
			restView: camera.restView,
			activeView: camera.activeView,
			free: camera.free,
		};
	}
	function currentCamera(): WorldCamera | null {
		if (!world?.getCamera) return null;
		try {
			const cam = world.getCamera();
			return isCamera(cam) ? cloneCamera(cam) : null;
		} catch {
			return null;
		}
	}
	function cancelCameraAnim() {
		if (cameraAnim) {
			window.cancelAnimationFrame(cameraAnim);
			cameraAnim = 0;
		}
	}
	function applyCameraNow(camera: WorldCamera) {
		if (!world) return;
		try {
			if (world.restoreCamera) world.restoreCamera(camera);
			else world.update?.({ camera });
		} catch {
			try { world.update?.({ camera }); } catch { /* renderer owns camera */ }
		}
		pose = cloneCamera(camera);
	}
	function easeCameraTo(target: WorldCamera | null, duration = 460) {
		if (!target || !world || !root.classList.contains("is-world-live")) return;
		cancelCameraAnim();
		const from = currentCamera();
		if (!from || isReduced()) {
			applyCameraNow(target);
			updateCompareOverlay();
			return;
		}
		const started = performance.now();
		const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
		let dh = ((target.pose.headingDeg - from.pose.headingDeg + 540) % 360) - 180;
		const step = (now: number) => {
			const t = Math.max(0, Math.min(1, (now - started) / duration));
			const k = t * t * (3 - 2 * t);
			const cam: WorldCamera = {
				pose: {
					x: lerp(from.pose.x, target.pose.x, k),
					y: lerp(from.pose.y, target.pose.y, k),
					z: lerp(from.pose.z, target.pose.z, k),
					headingDeg: from.pose.headingDeg + dh * k,
					pitchDeg: lerp(from.pose.pitchDeg, target.pose.pitchDeg, k),
				},
				restView: target.restView,
				activeView: target.activeView,
				free: true,
			};
			try { world?.update?.({ camera: cam }); } catch { /* ignore */ }
			updateCompareOverlay();
			if (t < 1) cameraAnim = window.requestAnimationFrame(step);
			else {
				cameraAnim = 0;
				applyCameraNow(target);
				updateCompareOverlay();
			}
		};
		cameraAnim = window.requestAnimationFrame(step);
	}
	function stageBox() {
		const stage = q(".ce__stage") ?? root;
		const rect = stage.getBoundingClientRect();
		return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, rect };
	}
	function worldPointFor(home: CompareHome) {
		if (home.lng === null || home.lat === null) return null;
		return worldPoint(home.lng, home.lat);
	}
	/** The runtime camera's real fov/aspect (null until the live world exposes it). */
	function runtimeProjection() {
		if (!world?.projection) return null;
		try {
			const p = world.projection();
			if (p && Number.isFinite(p.fovDeg) && p.fovDeg > 0 && Number.isFinite(p.aspect) && p.aspect > 0) return p;
		} catch {
			// runtime not ready
		}
		return null;
	}
	/** Project a candidate pose for camera fitting with the runtime's real fov and aspect. */
	function projectPosePoint(pose: { x: number; y: number; z: number; headingDeg: number; pitchDeg: number }, px: number, pz: number, w: number, h: number, projection = runtimeProjection()) {
		const FOV_TAN = Math.tan((((projection?.fovDeg ?? 46)) * Math.PI) / 360);
		const hd = (pose.headingDeg * Math.PI) / 180;
		const pd = (pose.pitchDeg * Math.PI) / 180;
		// Camera basis from the runtime's applyPose(): dir = (sin h cos p, sin p, -cos h cos p).
		const fx = Math.sin(hd) * Math.cos(pd), fy = Math.sin(pd), fz = -Math.cos(hd) * Math.cos(pd);
		// right = normalize(cross(forward, up)) with up=(0,1,0)
		let rx = -fz, ry = 0, rz = fx;
		const rl = Math.hypot(rx, rz) || 1;
		rx /= rl; rz /= rl;
		// up = cross(right, forward)
		const ux = ry * fz - rz * fy;
		const uy = rz * fx - rx * fz;
		const uz = rx * fy - ry * fx;
		const vx = px - pose.x, vy = 0 - pose.y, vz = pz - pose.z;
		const xc = vx * rx + vy * ry + vz * rz;
		const yc = vx * ux + vy * uy + vz * uz;
		const depth = vx * fx + vy * fy + vz * fz;
		if (!(depth > 0.001)) return { x: 0, y: 0, behind: true };
		const aspect = projection?.aspect ?? w / Math.max(1, h);
		const ndcX = xc / (FOV_TAN * aspect * depth);
		const ndcY = yc / (FOV_TAN * depth);
		return { x: (ndcX * 0.5 + 0.5) * w, y: (-ndcY * 0.5 + 0.5) * h, behind: false };
	}
	function fitCameraForSinglePoint(point: { x: number; z: number }, stageW: number, stageH: number, rect: { x0: number; y0: number; x1: number; y1: number }, prev: WorldCamera | null, altitude = 900, pitchDeg = -34): WorldCamera | null {
		if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) return null;
		const cyScreen = (rect.y0 + rect.y1) / 2;
		const projection = runtimeProjection();
		const FOV_TAN = Math.tan((((projection?.fovDeg ?? 46)) * Math.PI) / 360);
		const frac = cyScreen / Math.max(1, stageH);
		const m = 2 * FOV_TAN * (frac - 0.5);
		const pd = (pitchDeg * Math.PI) / 180;
		const S = Math.sin(pd), C = Math.cos(pd);
		const num = C + m * S;
		const denom = S - m * C;
		const dz = Math.abs(denom) < 1e-6 ? -altitude : (altitude * num) / denom;
		const pose = { x: point.x, y: altitude, z: point.z - dz, headingDeg: 0, pitchDeg };
		const check = projectPosePoint(pose, point.x, point.z, stageW, stageH, projection);
		if (check.behind || !Number.isFinite(check.x) || !Number.isFinite(check.y)) return null;
		return {
			pose,
			restView: prev?.restView ?? "city",
			activeView: prev?.activeView ?? "city",
			free: true,
		};
	}
	function fitCameraForPoints(points: { x: number; z: number }[], stageW: number, stageH: number, rect: { x0: number; y0: number; x1: number; y1: number }, prev: WorldCamera | null): WorldCamera | null {
		if (!points.length) return null;
		if (points.length === 1) {
			// A lone point needs no wide fit when it already projects inside the strip; otherwise
			// frame it there (never draw a pin at a guessed point).
			const pad = 14;
			const check = prev ? projectPosePoint(prev.pose, points[0].x, points[0].z, stageW, stageH) : null;
			if (check && !check.behind && check.x >= rect.x0 + pad && check.x <= rect.x1 - pad && check.y >= rect.y0 + pad && check.y <= rect.y1 - pad) return cloneCamera(prev!);
			return fitCameraForSinglePoint(points[0], stageW, stageH, rect, prev);
		}
		const minX = Math.min(...points.map((p) => p.x)), maxX = Math.max(...points.map((p) => p.x));
		const minZ = Math.min(...points.map((p) => p.z)), maxZ = Math.max(...points.map((p) => p.z));
		const cx = (minX + maxX) / 2;
		const cz = (minZ + maxZ) / 2;
		const rw = Math.max(60, rect.x1 - rect.x0), rh = Math.max(40, rect.y1 - rect.y0);
		const pad = Math.min(22, Math.max(10, Math.min(rw, rh) * 0.09));
		const targetX0 = rect.x0 + pad, targetX1 = rect.x1 - pad;
		const targetY0 = rect.y0 + pad, targetY1 = rect.y1 - pad;
		const cyScreen = (rect.y0 + rect.y1) / 2;
		const headingDeg = 0;
		const projection = runtimeProjection();
		const FOV_TAN = Math.tan((((projection?.fovDeg ?? 46)) * Math.PI) / 360);
		const frac = cyScreen / Math.max(1, stageH);
		const m = 2 * FOV_TAN * (frac - 0.5);
		let best: { alt: number; pose: WorldCamera["pose"] } | null = null;
		// Try a shallow range of downward pitches; the narrow phone strip needs the flatter
		// top-down-ish pitch to fit the coast's east-west spread under the 3600 m clamp.
		const tryPitch = (pitchDeg: number) => {
			const pd = (pitchDeg * Math.PI) / 180;
			const S = Math.sin(pd), C = Math.cos(pd);
			const num = C + m * S;
			const denom = S - m * C;
			const dzFor = (alt: number) => (Math.abs(denom) < 1e-6 ? -alt : (alt * num) / denom);
			const fits = (alt: number) => {
				const pose = { x: cx, y: alt, z: cz - dzFor(alt), headingDeg, pitchDeg };
				return points.every((p) => {
					const q = projectPosePoint(pose, p.x, p.z, stageW, stageH, projection);
					return !q.behind && q.x >= targetX0 && q.x <= targetX1 && q.y >= targetY0 && q.y <= targetY1;
				});
			};
			if (!fits(3600)) return;
			let lo = 32, hi = 3600;
			for (let i = 0; i < 32; i += 1) {
				const mid = (lo + hi) / 2;
				if (fits(mid)) hi = mid; else lo = mid;
			}
			const alt = Math.min(3600, hi * 1.03);
			if (!best || alt < best.alt) best = { alt, pose: { x: cx, y: alt, z: cz - dzFor(alt), headingDeg, pitchDeg } };
		};
		for (const pitchDeg of [-34, -38, -42, -46, -48, -52, -56, -60]) tryPitch(pitchDeg);
		// A wide pick spread on a narrow portrait strip needs the camera further back than the
		// steeper pitches allow under the 3600 m ceiling; only try the shallower pitches if
		// none of the standard ones could frame the set (keeps every other layout unchanged).
		if (!best) for (const pitchDeg of [-30, -28, -26, -24, -22, -20]) tryPitch(pitchDeg);
		if (!best) return null;
		return {
			pose: best.pose,
			restView: prev?.restView ?? "city",
			activeView: prev?.activeView ?? "city",
			free: true,
		};
	}
	const compareViewActive = () => compareOpen || (isPhone() && phoneTab === "compare");
	function compareStripRect() {
		const stage = stageBox();
		if (isPhone()) {
			const head = q(".ce__phone-head");
			const headTop = head ? head.getBoundingClientRect().top - stage.top : NaN;
			const targetTop = root.dataset.sheet !== "closed" && Number.isFinite(headTop) && headTop >= 0
				? headTop
				: stage.height * 0.3;
			const strip = Math.max(120, Math.min(stage.height - 80, targetTop));
			return { x0: 0, y0: 0, x1: stage.width, y1: strip };
		}
		const sheet = q("[data-compare-sheet]");
		const sheetTop = sheet && compareOpen ? sheet.getBoundingClientRect().top - stage.top : 220;
		const strip = Math.max(120, Math.min(stage.height - 120, sheetTop > 80 ? sheetTop : 220));
		return { x0: 0, y0: 0, x1: stage.width, y1: strip };
	}
	function browseBandRect() {
		const stage = stageBox();
		const desktop = window.matchMedia("(min-width: 1024px)").matches;
		if (desktop) {
			const subjectRect = q(".ce__subject")?.getBoundingClientRect();
			const sideRect = root.dataset.side !== "closed" ? sideEl?.getBoundingClientRect() : null;
			const left = subjectRect ? Math.max(0, subjectRect.right - stage.left) + 14 : 0;
			const right = sideRect ? Math.min(stage.width, sideRect.left - stage.left) - 14 : stage.width - 14;
			return { x0: left, y0: 14, x1: Math.max(left + 80, right), y1: stage.height - 14 };
		}
		const head = q(".ce__phone-head");
		let top = head ? head.getBoundingClientRect().top - stage.top : stage.height * 0.4;
		// On the narrow phone sheet the world band used for framing is the half-sheet band;
		// a peek or full sheet must not reframe the browse camera to a collapsed/zero strip.
		if (isNarrowPhone() && (root.dataset.snap === "full" || root.dataset.snap === "peek")) top = stage.height * 0.5;
		return { x0: 8, y0: 8, x1: stage.width - 8, y1: Math.max(40, Math.min(stage.height - 40, top - 8)) };
	}
	function phoneDetailBandRect() {
		const stage = stageBox();
		// Upper half of the stage above the half sheet, slightly below its midpoint so the pin's
		// halo and the leader drop both clear the slim site header and the top-right controls.
		const cy = Math.max(70, Math.min(stage.height * 0.5 - 18, stage.height * 0.33));
		return { x0: 8, y0: cy - 24, x1: stage.width - 8, y1: cy + 24 };
	}
	function fitCameraToPicks(rect: { x0: number; y0: number; x1: number; y1: number }, prev: WorldCamera | null): WorldCamera | null {
		const stage = stageBox();
		const points: { x: number; z: number }[] = [];
		for (const slug of picks) {
			const home = payload.compareHomes[slug];
			if (!home || home.outsideWorld) continue;
			const wp = worldPointFor(home);
			if (wp) points.push(wp);
		}
		return fitCameraForPoints(points, stage.width, stage.height, rect, prev);
	}
	function enterCompareCamera() {
		if (!world || !root.classList.contains("is-world-live")) return;
		// The strip belongs to the picks; the selected listing's popup would sit over it.
		try { world.update?.({ selection: null }); } catch { /* world owns selection */ }
		if (!preSheetCamera) preSheetCamera = currentCamera();
		const prev = currentCamera();
		const target = fitCameraToPicks(compareStripRect(), prev);
		if (target) easeCameraTo(target);
		else updateCompareOverlay();
	}
	function leaveCompareCamera() {
		cancelCameraAnim();
		if (preSheetCamera) {
			applyCameraNow(preSheetCamera);
			preSheetCamera = null;
		}
		// Put the selected listing's pin/popup back exactly where it was before compare.
		if (world && currentSlug && !payload.homes[currentSlug]?.outsideWorld) {
			// Selection only: `update({view})` would re-frame the listing and overwrite the restored pose.
			try {
				if (world.select) world.select(selectionFor(currentSlug), { frame: false });
				else world.update?.({ selection: selectionFor(currentSlug) });
			} catch { /* ignore */ }
		}
		updateCompareOverlay();
	}
	function fitPhoneBrowseCamera() {
		if (!world || !root.classList.contains("is-world-live") || !isPhone() || phoneTab !== "browse") return null;
		const rect = browseBandRect();
		const home = currentSlug ? payload.compareHomes[currentSlug] ?? null : null;
		const wp = home && !home.outsideWorld ? worldPointFor(home) : null;
		if (wp) {
			const stage = stageBox();
			const target = fitCameraForSinglePoint(wp, stage.width, stage.height, rect, currentCamera());
			if (target) {
				easeCameraTo(target);
				return target;
			}
		}
		if (picks.length >= 2) {
			const target = fitCameraToPicks(rect, currentCamera());
			if (target) {
				easeCameraTo(target);
				return target;
			}
		}
		return null;
	}
	/**
	 * Narrow phone detail opens at half height, so frame the selected pin in the visible world
	 * band above the half sheet. The pin itself stays the runtime's per-frame GPS anchor; this
	 * only chooses the camera pose before the sheet covers the lower half.
	 */
	function openingRunning(): boolean {
		if (root.classList.contains("is-opening")) return true;
		try {
			const op = world?.getOpening?.() as { active?: boolean } | null | undefined;
			return !!op?.active;
		} catch {
			return false;
		}
	}
	function focusPhoneSelection(slug: string, options: { animate?: boolean } = {}): boolean {
		if (!world || !root.classList.contains("is-world-live") || !isNarrowPhone()) return false;
		// While the opening is still flying, a selection is a destination change: let the
		// runtime's focusNativeSelection redirect the continuous shot. Restoring a fitted
		// camera pose here would interrupt the opening instead of redirecting it.
		if (openingRunning()) return false;
		const home = payload.homes[slug] ?? null;
		const wp = home && !home.outsideWorld ? worldPointFor(home) : null;
		const selection = selectionFor(slug);
		if (!wp) {
			try { world.update?.({ selection, view: "listing", frameSelection: false }); } catch { /* world owns selection */ }
			return false;
		}
		const stage = stageBox();
		const prev = currentCamera();
		const fitted = fitCameraForSinglePoint(
			wp,
			stage.width,
			stage.height,
			phoneDetailBandRect(),
			prev ? { ...prev, restView: "listing", activeView: "listing", free: false } : null,
			// Steeper, lower framing keeps the camera over the town so the terrain around the
			// selected pin renders; the generic 900 m / -34 strip fit sits 2 km south of it.
			420,
			-58,
		);
		if (!fitted) {
			syncWorldSelection(slug, { frame: true });
			return false;
		}
		const next: WorldCamera = { pose: fitted.pose, restView: "listing", activeView: "listing", free: false };
		cancelCameraAnim();
		try {
			if (prev) {
				// Put the selection/view in place first without asking the runtime to frame it
				// to the full-stage centre (which the half sheet covers).
				const start: WorldCamera = { ...cloneCamera(prev), restView: "listing", activeView: "listing", free: false };
				world.update?.({ selection, view: "listing", camera: start, frameSelection: false });
				if (options.animate !== false && !isReduced()) easeCameraTo(next, 360);
				else applyCameraNow(next);
			} else {
				applyCameraNow(next);
				world.update?.({ selection, view: "listing", frameSelection: false });
			}
		} catch {
			syncWorldSelection(slug, { frame: true });
			return false;
		}
		scheduleLeader();
		return true;
	}
	function fitNarrowSelectedInHalf() {
		if (!isNarrowPhone() || !currentSlug || compareViewActive()) return;
		if (root.dataset.sheet === "closed" || root.dataset.snap === "full") return;
		if (phoneTab !== "detail" || !world || !root.classList.contains("is-world-live")) return;
		if (!preDetailCamera) preDetailCamera = currentCamera();
		focusPhoneSelection(currentSlug, { animate: !isReduced() });
	}
	function easeBrowsePicks() {
		if (!world || !root.classList.contains("is-world-live")) return;
		if (compareViewActive()) return;
		if (isPhone()) {
			fitPhoneBrowseCamera();
			updateCompareOverlay();
			return;
		}
		if (picks.length >= 2) {
			if (!pickEaseBaseCamera) pickEaseBaseCamera = currentCamera();
			const target = fitCameraToPicks(browseBandRect(), currentCamera());
			if (target) easeCameraTo(target);
		} else if (pickEaseBaseCamera) {
			const base = pickEaseBaseCamera;
			pickEaseBaseCamera = null;
			easeCameraTo(base);
		} else {
			updateCompareOverlay();
		}
	}
	function slotPicked() {
		for (const el of qa("[data-rail-row]")) {
			const slug = el.dataset.slug ?? "";
			const order = pickOrder(slug);
			el.classList.toggle("is-picked", order !== null);
			const chk = el.querySelector<HTMLElement>("[data-compare-toggle]");
			if (chk) {
				chk.classList.toggle("on", order !== null);
				chk.setAttribute("aria-pressed", order !== null ? "true" : "false");
				const title = payload.homes[slug]?.title ?? slug;
				chk.setAttribute("title", order !== null ? `${es ? "En comparación" : "In compare"} ${order}` : `${es ? "Comparar" : "Compare"} ${title}`);
				chk.setAttribute("aria-label", order !== null ? `${es ? "En comparación" : "In compare"} ${order}` : `${es ? "Comparar" : "Compare"} ${title}`);
				const b = chk.querySelector("b");
				if (b) b.textContent = order !== null ? "✓" : "";
			}
		}
	}
	function slotTray() {
		const tray = q("[data-compare-tray]");
		const railEl = q(".rail");
		if (!tray) return;
		const n = picks.length;
		if (railEl) railEl.classList.toggle("rail--tray", n > 0);
		tray.hidden = n === 0;
		const chips = tray.querySelector<HTMLElement>("[data-compare-chips]");
		if (chips) {
			chips.innerHTML = picks
				.map((slug, i) => {
					const title = payload.compareHomes[slug]?.title ?? slug;
					return `<span class="chip" title="${esc(title)} — pick ${i + 1}" data-chip="${esc(slug)}"><b>${i + 1}</b><u role="button" tabindex="0" data-compare-chip-remove="${esc(slug)}" aria-label="${esc(compareLabels.removeChip(title))}">×</u></span>`;
				})
				.join("");
		}
		const hint = tray.querySelector<HTMLElement>("[data-compare-hint]");
		if (hint) hint.textContent = n < 2 ? compareLabels.pickHint : "";
		const go = tray.querySelector<HTMLButtonElement>("[data-compare-open]");
		if (go) {
			go.disabled = n < 2;
			go.innerHTML = `${esc(compareLabels.compare)} <span>(${n})</span>`;
		}
	}
	function slotAddControls() {
		for (const button of qa("[data-compare-add]")) {
			const slug = button.dataset.compareAdd ?? null;
			const order = pickOrder(slug);
			const on = order !== null;
			button.classList.toggle("on", on);
			button.setAttribute("aria-pressed", on ? "true" : "false");
			const b = button.querySelector("b");
			if (b) b.textContent = on ? "✓" : "";
			const label = button.querySelector<HTMLElement>("[data-compare-add-label]");
			if (label) label.textContent = on ? `${payload.detailStrings.compareIn} ✓ ${order}` : payload.detailStrings.compareAdd;
			const pick = button.querySelector<HTMLElement>("[data-compare-pick]");
			if (pick) pick.textContent = on ? `${es ? "Elegido" : "Pick"} ${order}` : "";
		}
	}
	function slotPhoneTabs() {
		const tab = q("[data-phone-compare-tab]");
		if (tab) {
			tab.innerHTML = esc(compareLabels.compareN(picks.length)).replace(/\((\d+)\)/, (_, n) => `(<b>${n}</b>)`);
			tab.classList.toggle("is-off", picks.length < 2);
			(tab as unknown as HTMLButtonElement).disabled = picks.length < 2;
			tab.setAttribute("title", picks.length < 2 ? compareLabels.pickHint : "");
		}
		for (const btn of qa("[data-phone-tab]")) {
			const name = btn.dataset.phoneTab;
			btn.classList.toggle("on", name === phoneTab);
			btn.setAttribute("aria-selected", name === phoneTab ? "true" : "false");
		}
		const comparePanel = q("[data-phone-panel='compare']");
		if (comparePanel) comparePanel.hidden = !(isPhone() && phoneTab === "compare");
		const form = q<HTMLFormElement>("[data-explore-filters]");
		if (form) {
			let input = form.querySelector<HTMLInputElement>('input[name="compare"]');
			if (picks.length && !input) {
				input = document.createElement("input");
				input.type = "hidden";
				input.name = "compare";
				form.appendChild(input);
			}
			if (input) {
				if (picks.length) input.value = picks.join(",");
				else input.remove();
			}
		}
	}
	function compareMarksNow(): CompareMarks {
		return computeCompareMarks({
			picks,
			homes: payload.compareHomes,
			strings: compareLabels,
			fxSubtitle: payload.compareMarks.fxSubtitle,
			snapshotTotal: payload.compareSnapshotTotal,
		});
	}
	function applyCompareDiff() {
		const sheet = q("[data-compare-sheet]");
		if (!sheet) return;
		sheet.classList.toggle("is-diff", compareDiff);
		const diff = sheet.querySelector<HTMLElement>("[data-compare-diff]");
		if (diff) diff.setAttribute("aria-pressed", compareDiff ? "true" : "false");
		for (const label of [...sheet.querySelectorAll<HTMLElement>("[data-compare-label]")]) {
			const key = label.dataset.compareLabel;
			const same = compareDiff && label.dataset.same === "1";
			label.hidden = same;
			for (const cell of [...sheet.querySelectorAll<HTMLElement>(`[data-compare-cell="${CSS.escape(key ?? "")}"]`)]) cell.hidden = same;
		}
	}
	function renderCompareSheet() {
		const sheet = q("[data-compare-sheet]");
		if (!sheet) return;
		const marks = compareMarksNow();
		sheet.innerHTML = renderCompareSheetBody({
			picks,
			homes: payload.compareHomes,
			strings: compareLabels,
			marks,
			fxSubtitle: marks.fxSubtitle,
			snapshotTotal: payload.compareSnapshotTotal,
		});
		applyCompareDiff();
		const enq = q("[data-compare-enq]");
		if (enq && !enq.hidden) sheet.classList.add("is-sent");
		const toast = sheet.querySelector<HTMLElement>("[data-compare-toast]");
		if (toast && enq && !enq.hidden) toast.textContent = compareLabels.toast(picks.length);
	}
	function renderPhoneCompare() {
		const host = q("[data-phone-compare-body]");
		if (!host) return;
		const marks = compareMarksNow();
		host.innerHTML = renderComparePhoneBody({
			picks,
			homes: payload.compareHomes,
			strings: compareLabels,
			marks,
			fxSubtitle: marks.fxSubtitle,
			snapshotTotal: payload.compareSnapshotTotal,
			pairIndex: phonePairIndex,
		});
		const panel = q("[data-phone-panel='compare']");
		const enq = q("[data-compare-enq]");
		if (panel && enq && !enq.hidden) {
			panel.classList.add("is-sent");
			const toast = panel.querySelector<HTMLElement>("[data-phone-toast]");
			if (toast) toast.textContent = compareLabels.toast(picks.length);
		}
	}
	function fit2d(points: { x: number; y: number }[], rect: { x0: number; y0: number; x1: number; y1: number }) {
		if (!points.length) return points;
		const minX = Math.min(...points.map((p) => p.x)), maxX = Math.max(...points.map((p) => p.x));
		const minY = Math.min(...points.map((p) => p.y)), maxY = Math.max(...points.map((p) => p.y));
		const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
		const rw = Math.max(40, rect.x1 - rect.x0), rh = Math.max(40, rect.y1 - rect.y0);
		const pad = 26;
		const scale = Math.min((rw - pad * 2) / bw, (rh - pad * 2) / bh);
		const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
		const tx = (rect.x0 + rect.x1) / 2, ty = (rect.y0 + rect.y1) / 2;
		return points.map((p) => ({ x: tx + (p.x - cx) * scale, y: ty + (p.y - cy) * scale }));
	}
	function compareWorldEntries() {
		return picks
			.map((slug, index) => ({ slug, order: index + 1, home: payload.compareHomes[slug] }))
			.filter((entry): entry is { slug: string; order: number; home: CompareHome } => Boolean(entry.home && !entry.home.outsideWorld));
	}
	function liveComparePoints(entries: { slug: string; order: number; home: CompareHome }[]) {
		const points: { slug: string; order: number; home: CompareHome; x: number; y: number }[] = [];
		if (!world) return points;
		for (const entry of entries) {
			const wp = worldPointFor(entry.home);
			if (!wp) continue;
			let pt: { x: number; y: number; behind?: boolean; onScreen?: boolean } | null = null;
			if (world.pinScreen) {
				try { pt = world.pinScreen(entry.slug); } catch { pt = null; }
			} else if (world.projectGround) {
				// Older handle: compare picks are scene pins at the runtime's 0.2 m anchor height.
				try { pt = world.projectGround(wp.x, wp.z, 0.2); } catch { pt = null; }
			}
			if (!pt || pt.behind || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) || pt.onScreen === false) continue;
			points.push({ ...entry, x: pt.x, y: pt.y });
		}
		return points;
	}
	function hideCompareLits(sheet: HTMLElement | null) {
		if (!sheet) return;
		for (const lit of [...sheet.querySelectorAll<HTMLElement>("[data-compare-lit]")]) lit.style.display = "none";
	}
	function paintCompareBus(busEl: SVGSVGElement, sheet: HTMLElement | null, stage: ReturnType<typeof stageBox>, points: { slug: string; order: number; x: number; y: number }[]) {
		if (!compareOpen || isPhone() || !sheet) {
			if (busEl.childElementCount) busEl.innerHTML = "";
			hideCompareLits(q("[data-compare-sheet]"));
			return;
		}
		const sheetRect = sheet.getBoundingClientRect();
		const stripH = Math.max(120, sheetRect.top - stage.top);
		const cols = new Map<string, number>();
		for (const head of [...sheet.querySelectorAll<HTMLElement>(".cmp-head[data-compare-col]")]) {
			const slug = head.dataset.compareCol ?? "";
			const r = head.getBoundingClientRect();
			cols.set(slug, r.left + r.width / 2 - stage.left);
		}
		const bounded = points.filter((p) => cols.has(p.slug));
		const sorted = [...bounded].sort((a, b) => a.y - b.y || a.order - b.order);
		let prevLane = 0;
		const lanes = new Map<string, number>();
		for (const p of sorted) {
			const wanted = Math.max(prevLane + 8, Math.round(p.y + 5));
			const lane = Math.min(Math.max(8, stripH - 4), wanted);
			lanes.set(p.slug, lane);
			prevLane = lane;
		}
		busEl.setAttribute("viewBox", `0 0 ${stage.width.toFixed(1)} ${stripH.toFixed(1)}`);
		busEl.style.width = `${stage.width}px`;
		busEl.style.height = `${stripH}px`;
		const ns = "http://www.w3.org/2000/svg";
		const existing = new Map<string, SVGPolylineElement>();
		for (const line of [...busEl.querySelectorAll<SVGPolylineElement>("polyline[data-compare-bus-line]")]) existing.set(line.dataset.compareBusLine ?? "", line);
		const keep = new Set<string>();
		for (const p of bounded) {
			const colX = cols.get(p.slug)!;
			const lane = lanes.get(p.slug) ?? Math.min(stripH - 4, p.y + 6);
			const pts = `${p.x.toFixed(1)},${p.y.toFixed(1)} ${p.x.toFixed(1)},${lane.toFixed(1)} ${colX.toFixed(1)},${lane.toFixed(1)} ${colX.toFixed(1)},${stripH.toFixed(1)}`;
			let line = existing.get(p.slug) ?? null;
			if (!line) {
				line = document.createElementNS(ns, "polyline") as SVGPolylineElement;
				line.setAttribute("data-compare-bus-line", p.slug);
				busEl.appendChild(line);
			}
			line.setAttribute("points", pts);
			keep.add(p.slug);
		}
		for (const [slug, line] of existing) if (!keep.has(slug)) line.remove();
		const lits = [...sheet.querySelectorAll<HTMLElement>("[data-compare-lit]")];
		const visible = new Set(bounded.map((p) => p.slug));
		lits.forEach((lit, i) => {
			const slug = picks[i];
			const x = slug ? cols.get(slug) : undefined;
			if (!slug || x === undefined || !visible.has(slug)) { lit.style.display = "none"; return; }
			lit.style.display = "block";
			lit.style.left = `${x - stage.left - 14}px`;
		});
	}
	function updateCompareOverlay() {
		const pinsEl = q("[data-compare-pins]");
		const busEl = root.querySelector<SVGSVGElement>("[data-compare-bus]");
		if (!pinsEl) return;
		if (compareOpen) hideLeader("off");
		const stage = stageBox();
		const live = root.classList.contains("is-world-live") && Boolean(world?.projectGround || world?.pinScreen);
		const entries = compareWorldEntries();
		if (!entries.length) {
			if (pinsEl.childElementCount) pinsEl.innerHTML = "";
			pinsEl.hidden = true;
			if (busEl && busEl.childElementCount) busEl.innerHTML = "";
			hideCompareLits(q("[data-compare-sheet]"));
			return;
		}
		if (live) {
			// One pin system over the live world: the runtime's own scene pins carry the pick
			// numbers/highlights, so the page never draws a second set of pins or a plate fallback.
			if (pinsEl.childElementCount) pinsEl.innerHTML = "";
			pinsEl.hidden = true;
			const sheet = q("[data-compare-sheet]");
			const busSheet = compareOpen && !isPhone() ? sheet : null;
			if (busEl) {
				if (!busSheet) {
					if (busEl.childElementCount) busEl.innerHTML = "";
					hideCompareLits(sheet);
				} else {
					paintCompareBus(busEl, busSheet, stage, liveComparePoints(entries));
				}
			}
			return;
		}
		// Catalogue-only / pre-world plate overlay (never used while a world is live).
		const raw = entries
			.map((entry) => {
				const mp = payload.markerPoints[entry.slug];
				return mp ? { ...entry, x: (mp.x / 100) * stage.width, y: (mp.y / 100) * stage.height } : null;
			})
			.filter((entry): entry is { slug: string; order: number; home: CompareHome; x: number; y: number } => Boolean(entry));
		const rect = compareOpen || (isPhone() && picks.length >= 2) ? compareStripRect() : null;
		let fitted = raw;
		if (rect && raw.length > 1) {
			const fp = fit2d(raw.map((p) => ({ x: p.x, y: p.y })), rect);
			fitted = raw.map((p, i) => ({ ...p, x: fp[i]!.x, y: fp[i]!.y }));
		}
		if (!fitted.length) {
			if (pinsEl.childElementCount) pinsEl.innerHTML = "";
			pinsEl.hidden = true;
			if (busEl && busEl.childElementCount) busEl.innerHTML = "";
			return;
		}
		pinsEl.hidden = false;
		pinsEl.innerHTML = fitted
			.map((p) => `<button class="pin" type="button" data-compare-pin="${esc(p.slug)}" data-slug="${esc(p.slug)}" data-pick="${p.order}" style="left:${p.x.toFixed(1)}px;top:${p.y.toFixed(1)}px" title="${esc(p.home.title)} — ${p.order}">${p.order}</button>`)
			.join("");
		if (busEl) {
			const sheet = q("[data-compare-sheet]");
			paintCompareBus(busEl, compareOpen && !isPhone() ? sheet : null, stage, fitted);
		}
	}
	let overlayFrame = 0;
	function scheduleCompareOverlay() {
		if (overlayFrame) return;
		overlayFrame = window.requestAnimationFrame(() => {
			overlayFrame = 0;
			updateCompareOverlay();
		});
	}
	function syncPickedSelected() {
		root.dataset.pickedSelected = currentSlug && pickOrder(currentSlug) !== null ? "true" : "false";
	}
	function syncWorldPickedPins() {
		if (!world?.setPickedPins) return;
		try {
			world.setPickedPins(
				picks
					.map((slug, index) => ({ slug, order: index + 1 }))
					.filter((entry) => {
						const home = payload.compareHomes[entry.slug];
						return Boolean(home && !home.outsideWorld);
					}),
			);
		} catch {
			// runtime owns the pin layer
		}
	}
	function syncCompareUI() {
		root.dataset.compareCount = String(picks.length);
		syncPickedSelected();
		slotPicked();
		slotTray();
		slotAddControls();
		slotPhoneTabs();
		renderCompareSheet();
		renderPhoneCompare();
		syncWorldPickedPins();
		scheduleCompareOverlay();
	}
	function compareUrlPatch(): string {
		return makeHref({ compare: picks.length ? picks.join(",") : null });
	}
	function pushHistoryWithCompare(push: boolean) {
		const desired = compareUrlPatch();
		const current = `${location.pathname}${location.search}`.replace(/%2C/gi, ",");
		if (desired !== current) {
			savePose();
			if (push) history.pushState({ atlasExplore: { slug: currentSlug, pose, picks: [...picks], compareOpen, key: desired } }, "", desired);
			else history.replaceState({ ...(history.state ?? {}), atlasExplore: { slug: currentSlug, pose, picks: [...picks], compareOpen, key: desired } }, "", desired);
		} else {
			pushHistoryState(currentSlug);
		}
	}
	function applyPicks(next: string[], opts: { push?: boolean; fromPop?: boolean; keepCamera?: boolean } = {}) {
		const clean: string[] = [];
		for (const slug of next) {
			if (!payload.compareHomes[slug]) continue;
			if (!clean.includes(slug) && clean.length < 4) clean.push(slug);
		}
		const changed = clean.join(",") !== picks.join(",");
		picks = clean;
		phonePairIndex = Math.max(0, Math.min(phonePairIndex, Math.max(0, Math.ceil(picks.length / 2) - 1)));
		if (picks.length < 2) {
			if (compareOpen) setCompareOpen(false, { restoreFocus: false });
			if (isPhone() && phoneTab === "compare") setPhoneTab(currentSlug ? "detail" : "browse", { restoreCamera: false, skipCameraEnter: true });
		}
		syncCompareUI();
		if (!opts.fromPop) pushHistoryWithCompare(opts.push !== false);
		if (changed && !opts.fromPop && !opts.keepCamera) {
			if (compareViewActive()) enterCompareCamera();
			else easeBrowsePicks();
		}
	}
	function togglePick(slug: string) {
		if (!payload.compareHomes[slug]) return;
		if (picks.includes(slug)) applyPicks(picks.filter((entry) => entry !== slug), { push: true });
		else if (picks.length >= 4) announce(es ? "Máximo 4 para comparar" : "Up to 4 to compare");
		else applyPicks([...picks, slug], { push: true });
	}
	function setPhoneTab(tab: "browse" | "detail" | "compare", opts: { restoreCamera?: boolean; skipCameraEnter?: boolean } = {}) {
		if (tab === "compare" && picks.length < 2) return;
		if (isPhone() && tab !== "detail") abortGalleryFetch();
		const wasCompare = phoneTab === "compare";
		const wasActive = compareViewActive();
		const restoredFromCompare = wasCompare && opts.restoreCamera !== false;
		phoneTab = tab;
		root.dataset.phoneTab = tab;
		if (isNarrowPhone() && (tab === "compare" || (tab === "detail" && sheetSnap === "full"))) applySheetSnap("half");
		syncPhoneChrome();
		if (isPhone()) pushHistoryState(currentSlug);
		slotPhoneTabs();
		renderPhoneCompare();
		if (tab === "compare") {
			phonePairIndex = Math.max(0, Math.min(phonePairIndex, Math.max(0, Math.ceil(picks.length / 2) - 1)));
			if (!wasActive && !opts.skipCameraEnter) enterCompareCamera();
		} else if (restoredFromCompare) {
			leaveCompareCamera();
		}
		// Leaving compare restores the pre-compare pose; refitting to the browse framing here
		// would overwrite that restored pose.
		if (tab === "browse" && isPhone() && !opts.skipCameraEnter && !compareViewActive() && !restoredFromCompare) fitPhoneBrowseCamera();
		if (isPhone() && tab === "detail" && currentSlug) ensureGalleryFetch(currentSlug);
		scheduleCompareOverlay();
		scheduleLeader();
	}
	function setCompareOpen(open: boolean, opts: { opener?: HTMLElement | null; restoreFocus?: boolean } = {}) {
		if (open) {
			if (picks.length < 2) return;
			if (isPhone()) {
				setPhoneTab("compare");
				return;
			}
			if (compareOpen) return;
			compareOpener = opts.opener ?? (document.activeElement as HTMLElement | null);
			compareOpen = true;
			abortGalleryFetch();
			root.dataset.compare = "open";
			pushHistoryState(currentSlug);
			renderCompareSheet();
			enterCompareCamera();
			scheduleCompareOverlay();
			const closeBtn = q<HTMLElement>("[data-compare-close]");
			closeBtn?.focus({ preventScroll: true });
			updateCompareOverlay();
			return;
		}
		if (!compareOpen) {
			if (isPhone() && phoneTab === "compare") setPhoneTab(currentSlug ? "detail" : "browse");
			return;
		}
		compareOpen = false;
		if (currentSlug) ensureGalleryFetch(currentSlug);
		root.dataset.compare = "closed";
		pushHistoryState(currentSlug);
		leaveCompareCamera();
		scheduleCompareOverlay();
		if (opts.restoreFocus !== false) {
			const target = compareOpener && document.contains(compareOpener) ? compareOpener : q<HTMLElement>("[data-compare-open]");
			// The rail/panel visibility is restored by the data-compare switch above; flush style
			// before focusing so the opener is focusable in the same task.
			root.getBoundingClientRect();
			target?.focus?.({ preventScroll: true });
		}
		compareOpener = null;
		scheduleLeader();
	}
	function openCompareEnquiry() {
		const enq = q("[data-compare-enq]");
		if (!enq) return;
		enq.hidden = false;
		root.classList.add("is-enq-open");
		const title = enq.querySelector<HTMLElement>("[data-compare-enq-title]");
		if (title) title.textContent = compareLabels.askTitle(picks.length);
		const list = enq.querySelector<HTMLElement>("[data-compare-enq-picks]");
		if (list) {
			list.innerHTML = picks.map((slug, i) => `<li data-enq-pick="${esc(slug)}">${i + 1} ${esc(payload.compareHomes[slug]?.title ?? slug)}</li>`).join("");
		}
		const message = compareLabels.toast(picks.length);
		const sheet = q("[data-compare-sheet]");
		if (sheet) {
			sheet.classList.add("is-sent");
			const toast = sheet.querySelector<HTMLElement>("[data-compare-toast]");
			if (toast) toast.textContent = message;
		}
		const panel = q("[data-phone-panel='compare']");
		if (panel) {
			panel.classList.add("is-sent");
			const toast = panel.querySelector<HTMLElement>("[data-phone-toast]");
			if (toast) toast.textContent = message;
		}
		const form = enq.querySelector<HTMLFormElement>("[data-enquiry-form]");
		if (form) {
			let pickInput = form.querySelector<HTMLInputElement>('input[name="picks"]');
			if (!pickInput) {
				pickInput = document.createElement("input");
				pickInput.type = "hidden";
				pickInput.name = "picks";
				form.appendChild(pickInput);
			}
			pickInput.value = picks.join(",");
		}
		const input = enq.querySelector<HTMLInputElement>('input[name="email"]');
		input?.focus({ preventScroll: true });
	}
	function closeCompareEnquiry() {
		const enq = q("[data-compare-enq]");
		if (!enq) return;
		enq.hidden = true;
		root.classList.remove("is-enq-open");
		q("[data-compare-sheet]")?.classList.remove("is-sent");
		q("[data-phone-panel='compare']")?.classList.remove("is-sent");
		if (compareOpen) q<HTMLElement>("[data-compare-ask]")?.focus?.({ preventScroll: true });
		else if (isPhone() && phoneTab === "compare") q<HTMLElement>("[data-phone-ask]")?.focus?.({ preventScroll: true });
	}
	function sortRail(sort: string) {
		if (!payload.rail) return;
		const rail = payload.rail;
		const ranked = [...rail.ranked];
		const num = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY);
		if (sort === "area") ranked.sort((a, b) => num(payload.compareHomes[a.slug]?.perAreaNumber) - num(payload.compareHomes[b.slug]?.perAreaNumber));
		else if (sort === "price") ranked.sort((a, b) => num(payload.homes[a.slug]?.askUsd) - num(payload.homes[b.slug]?.askUsd));
		else if (sort === "delivery") {
			ranked.sort((a, b) => {
				const da = payload.compareHomes[a.slug], db = payload.compareHomes[b.slug];
				const daDel = da?.delivered ? 0 : 1, dbDel = db?.delivered ? 0 : 1;
				if (daDel !== dbDel) return daDel - dbDel;
				const ta = da?.deliveryDate ? Date.parse(da.deliveryDate) : NaN;
				const tb = db?.deliveryDate ? Date.parse(db.deliveryDate) : NaN;
				return (Number.isFinite(ta) ? ta : Number.POSITIVE_INFINITY) - (Number.isFinite(tb) ? tb : Number.POSITIVE_INFINITY);
			});
		} else if (sort === "beds") {
			const minBeds = (slug: string) => {
				const label = payload.compareHomes[slug]?.bedsLabel ?? "";
				const m = /(\d+)/.exec(label);
				return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
			};
			ranked.sort((a, b) => minBeds(a.slug) - minBeds(b.slug));
		}
		const rowsEl = q("[data-rail-rows]");
		if (rowsEl) rowsEl.innerHTML = railRowsHtml({ ...rail, ranked }, payload.locale, currentSlug);
		slotPicked();
		const sortLabel = q("[data-rail-sort-label]");
		if (sortLabel) {
			const arrows: Record<string, [string, string]> = {
				price: ["Price ↑", "Precio ↑"],
				area: ["Price / m² ↑", "Precio / m² ↑"],
				delivery: ["Delivery ↑", "Entrega ↑"],
				beds: ["Bedrooms ↑", "Recámaras ↑"],
			};
			sortLabel.textContent = arrows[sort]?.[es ? 1 : 0] ?? arrows.price[es ? 1 : 0]!;
		}
	}

	/* ---------- responsive phone sheet (progressive disclosure) ---------- */
	let sheetCollapsed = false;
	let sheetSnap: SheetSnap = (() => {
		const value = root.dataset.snap;
		return value === "peek" || value === "full" ? value : "half";
	})();
	let dragSuppressClick = false;
	let dragResetTimer = 0;
	let sheetDrag: { pointerId: number; startY: number; startTop: number; moved: boolean; startSnap: SheetSnap } | null = null;
	const phoneHead = q("[data-phone-head]");
	function peekTopPx(): number {
		const stageH = root.clientHeight;
		const css = getComputedStyle(root);
		const base = parseFloat(css.getPropertyValue("--phone-head-h"));
		const safe = parseFloat(css.getPropertyValue("--peek-safe"));
		return Math.max(0, stageH - (Number.isFinite(base) ? base : 86) - (Number.isFinite(safe) ? safe : 0));
	}
	function snapForTop(top: number): SheetSnap {
		const stageH = root.clientHeight;
		const candidates: [SheetSnap, number][] = [["full", 0], ["half", stageH * 0.5], ["peek", peekTopPx()]];
		return candidates.reduce((best, entry) => (Math.abs(entry[1] - top) < Math.abs(best[1] - top) ? entry : best), candidates[0]!)[0];
	}
	function applySheetSnap(snap: SheetSnap, options: { announce?: boolean; persist?: boolean } = {}) {
		if (!sheetToggle || !sheetBody) return;
		sheetSnap = snap;
		const collapsed = snap === "peek";
		sheetCollapsed = collapsed;
		if (collapsed) abortGalleryFetch();
		else if (currentSlug) ensureGalleryFetch(currentSlug);
		sheetBody.hidden = collapsed;
		sheetToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
		root.dataset.snap = snap;
		root.dataset.sheet = collapsed ? "closed" : "open";
		root.style.removeProperty("--p-top");
		delete root.dataset.sheetDragging;
		syncPhoneChrome();
		if (sheetLabel) sheetLabel.textContent = collapsed ? sheetText.show : sheetText.hide;
		if (options.persist !== false) writeStorage(SHEET_KEY, collapsed);
		if (options.announce) {
			const messages: Record<SheetSnap, string> = {
				peek: es ? "Panel oculto" : "Panel hidden",
				half: es ? "Panel a media altura" : "Panel at half height",
				full: es ? "Panel completo" : "Panel full height",
			};
			announce(messages[snap]);
		}
		scheduleLeader();
		scheduleCompareOverlay();
	}
	function nextSheetSnap(): SheetSnap {
		const order: SheetSnap[] = ["peek", "half", "full"];
		return order[(order.indexOf(sheetSnap) + 1) % order.length]!;
	}
	function setSheetCollapsed(collapsed: boolean, options: { announce?: boolean } = {}) {
		if (!sheetToggle || !sheetBody) return;
		if (isNarrowPhone()) {
			applySheetSnap(collapsed ? "peek" : "half", options);
			return;
		}
		sheetCollapsed = collapsed;
		if (collapsed) abortGalleryFetch();
		else if (currentSlug) ensureGalleryFetch(currentSlug);
		sheetBody.hidden = collapsed;
		sheetToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
		root.dataset.sheet = collapsed ? "closed" : "open";
		syncPhoneChrome();
		if (sheetLabel) sheetLabel.textContent = collapsed ? sheetText.show : sheetText.hide;
		writeStorage(SHEET_KEY, collapsed);
		if (options.announce) announce(collapsed ? (es ? "Panel oculto" : "Panel hidden") : (es ? "Panel mostrado" : "Panel shown"));
	}
	function initSheet() {
		if (!sheetToggle || !sheetBody) return;
		sheetToggle.hidden = false;
		root.classList.add("is-sheet-ready");
		sheetToggle.addEventListener("click", () => {
			if (isNarrowPhone()) {
				if (dragSuppressClick) {
					dragSuppressClick = false;
					window.clearTimeout(dragResetTimer);
					return;
				}
				applySheetSnap(nextSheetSnap(), { announce: true });
				return;
			}
			setSheetCollapsed(!sheetCollapsed, { announce: true });
		});
		phoneHead?.addEventListener("keydown", (event) => {
			if (!isNarrowPhone()) return;
			const target = event.target as HTMLElement | null;
			if (!target?.closest("[data-explore-sheet-toggle]")) return;
			const order: SheetSnap[] = ["peek", "half", "full"];
			const index = order.indexOf(sheetSnap);
			let next: SheetSnap | null = null;
			if (event.key === "ArrowUp" || event.key === "ArrowRight") next = order[Math.min(order.length - 1, index + 1)] ?? null;
			else if (event.key === "ArrowDown" || event.key === "ArrowLeft") next = order[Math.max(0, index - 1)] ?? null;
			else if (event.key === "Home") next = "peek";
			else if (event.key === "End") next = "full";
			if (!next) return;
			event.preventDefault();
			applySheetSnap(next, { announce: true });
		});
		phoneHead?.addEventListener("pointerdown", (event) => {
			if (!isNarrowPhone()) return;
			if ((event.pointerType === "mouse" && event.button !== 0) || sheetDrag) return;
			const target = event.target as HTMLElement | null;
			if (!target) return;
			if (target.closest("[data-explore-phone-close], button[data-phone-tab], a, select, input")) return;
			if (!target.closest("[data-explore-sheet-toggle], .p-grip")) return;
			const headRect = phoneHead!.getBoundingClientRect();
			const rootRect = root.getBoundingClientRect();
			sheetDrag = {
				pointerId: event.pointerId,
				startY: event.clientY,
				startTop: headRect.top - rootRect.top,
				moved: false,
				startSnap: sheetSnap,
			};
		});
		window.addEventListener("pointermove", (event) => {
			if (!sheetDrag || event.pointerId !== sheetDrag.pointerId) return;
			const dy = event.clientY - sheetDrag.startY;
			if (!sheetDrag.moved && Math.abs(dy) < 6) return;
			if (!sheetDrag.moved) {
				sheetDrag.moved = true;
				root.dataset.sheetDragging = "true";
				try { phoneHead?.setPointerCapture(event.pointerId); } catch { /* pointer capture optional */ }
			}
			const top = Math.max(0, Math.min(peekTopPx(), sheetDrag.startTop + dy));
			root.style.setProperty("--p-top", `${top.toFixed(1)}px`);
			event.preventDefault();
		});
		const endDrag = (event?: PointerEvent) => {
			if (!sheetDrag || (event && event.pointerId !== sheetDrag.pointerId)) return;
			const drag = sheetDrag;
			sheetDrag = null;
			try { phoneHead?.releasePointerCapture(drag.pointerId); } catch { /* pointer capture optional */ }
			if (!drag.moved) {
				root.style.removeProperty("--p-top");
				return;
			}
			const top = parseFloat(root.style.getPropertyValue("--p-top"));
			delete root.dataset.sheetDragging;
			root.style.removeProperty("--p-top");
			applySheetSnap(Number.isFinite(top) ? snapForTop(top) : drag.startSnap, { announce: true });
			dragSuppressClick = true;
			window.clearTimeout(dragResetTimer);
			dragResetTimer = window.setTimeout(() => { dragSuppressClick = false; }, 350);
		};
		window.addEventListener("pointerup", endDrag);
		window.addEventListener("pointercancel", endDrag);
		const storedCollapsed = readStorage<boolean>(SHEET_KEY, false) === true;
		if (isNarrowPhone()) {
			const attr = root.dataset.snap;
			const initial: SheetSnap = storedCollapsed
				? "peek"
				: isHomeSurface()
					? narrowHomeInitialSnap()
					: attr === "peek" || attr === "full" || attr === "half"
						? attr
						: "half";
			applySheetSnap(initial, { persist: false });
		} else {
			setSheetCollapsed(storedCollapsed);
		}
	}
	/* ---------- desktop side panel: collapse so the world can take the whole width ---------- */
	const sideToggle = q<HTMLButtonElement>("[data-explore-side-toggle]");
	const sideLabel = q("[data-side-toggle-label]");
	function setSideCollapsed(collapsed: boolean, options: { announce?: boolean } = {}) {
		if (!sideToggle) return;
		scheduleLeader();
		if (collapsed) abortGalleryFetch();
		else if (currentSlug) ensureGalleryFetch(currentSlug);
		root.dataset.side = collapsed ? "closed" : "open";
		sideToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
		if (sideLabel) sideLabel.textContent = collapsed ? sheetText.show : sheetText.hide;
		writeStorage(SIDE_KEY, collapsed);
		if (options.announce) announce(collapsed ? (es ? "Panel oculto" : "Panel hidden") : (es ? "Panel mostrado" : "Panel shown"));
		// The world canvas follows its stage, which does not change size; nudge any layout listener.
		window.dispatchEvent(new Event("resize"));
	}
	function initSide() {
		if (!sideToggle) return;
		sideToggle.hidden = false;
		sideToggle.addEventListener("click", () => setSideCollapsed(root.dataset.side !== "closed", { announce: true }));
		setSideCollapsed(readStorage<boolean>(SIDE_KEY, false) === true);
	}
	function updateSheetSummary(slug: string | null) {
		if (!sheetSummary) return;
		// The live-data header owns the sheet summary (temperature, waves, Av. Tulum traffic).
		if (sheetSummary.hasAttribute("data-live-phone-summary")) return;
		const home = slug ? payload.homes[slug] : null;
		if (home) {
			sheetSummary.textContent = `${home.title} · ${home.priceDisplay}`;
			return;
		}
		const total = viewTotal();
		const count = new Intl.NumberFormat(es ? "es-MX" : "en-US").format(total);
		sheetSummary.textContent = `${count} ${es ? "casas" : "homes"} · ${payload.cityName}`;
	}
	function rowsCount(): number {
		return qa("[data-explore-row]").length;
	}
	function viewTotal(): number {
		const total = Number(q("[data-explore-total]")?.dataset.exploreTotal ?? "");
		return Number.isFinite(total) && total > 0 ? total : rowsCount();
	}

	function formatUsd(usd: number | null): string {
		if (usd === null || !Number.isFinite(usd)) return strings.unavailable ?? "Unavailable";
		const target = payload.units === "mxn" && payload.fxFresh && payload.fxRate ? "MXN" : "USD";
		const amount = target === "MXN" && payload.fxRate ? usd * payload.fxRate : usd;
		try {
			return `${target} ${new Intl.NumberFormat(es ? "es-MX" : "en-US", { maximumFractionDigits: 0 }).format(amount)}`;
		} catch {
			return `${target} ${Math.round(amount).toLocaleString()}`;
		}
	}

	function domainUsd(values: (number | null | undefined)[]): number | null {
		const clean = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
		if (!clean.length) return null;
		const max = Math.max(...clean);
		const exponent = Math.floor(Math.log10(max));
		for (let e = exponent - 1; e <= exponent + 2; e += 1) {
			for (const multiplier of [1, 2, 5]) {
				const tick = multiplier * 10 ** e;
				if (tick > max) return tick;
			}
		}
		return max;
	}

	function activeContext(slug: string | null) {
		const home = slug ? payload.homes[slug] ?? null : null;
		const hoodKey = home?.hoodKey ?? payload.filters.hood ?? null;
		const hood = hoodKey ? payload.hoods[hoodKey] ?? null : null;
		const activeBenchmark = home ? hood ?? payload.city : hood ?? payload.city;
		const depth = home ? "home" : hood ? "neighbourhood" : "city";
		const title = home ? home.title : hood?.label ?? payload.cityName;
		const kicker = home ? (es ? "Listado" : "Home") : hood ? (es ? "Colonia" : "Neighbourhood") : (es ? "Destino" : "City");
		return { home, hoodKey, hood, activeBenchmark, depth, title, kicker };
	}

	function makeHref(patch: Record<string, string | null>): string {
		const url = new URL(location.href);
		for (const [key, value] of Object.entries(patch)) {
			if (value === null) url.searchParams.delete(key);
			else url.searchParams.set(key, value);
		}
		return `${url.pathname}${url.search}`.replace(/%2C/gi, ",");
	}

	function subjectHtml(ctx: ReturnType<typeof activeContext>): string {
		const { home, activeBenchmark, title, kicker } = ctx;
		if (!home) {
			const filterNote = payload.filters.hood && ctx.hood ? `<p class="ce__subject-note ca-mono">${es ? "Filtro de colonia exacto:" : "Exact neighbourhood filter:"} ${esc(ctx.hood.label)}</p>` : "";
			const selectedLink = payload.filters.hood ? "" : "";
			void selectedLink;
			return `
			<header class="ce__subject-head">
				<p class="ce__kicker ca-mono">${esc(kicker)}</p>
				<h1 class="ce__title" id="explore-title" data-explore-title>${esc(title)}</h1>
				<p class="ce__prompt" data-subject-prompt>${es ? "Elige un listado en el panel o en el mundo para ver su ficha y compararlo con su colonia." : "Choose a listing in the panel or in the world to see its detail and compare it with its neighbourhood."}</p>
				<p class="ce__subject-meta ca-mono" data-subject-meta><span>${esc(activeBenchmark?.sample ?? "")}</span></p>
			</header>
			<details class="ce__subject-empty" data-subject-empty>
				<summary class="ca-mono">${es ? "Qué muestran estos precios" : "What these prices show"}</summary>
				<p class="ce__subject-note ca-mono">${esc(strings.statements ?? "")}</p>
				<p class="ce__subject-note ce__warn ca-mono" data-location-precision="unknown">${esc(strings.precisionNote ?? "")}</p>
				${filterNote}
			</details>`;
		}
		const priceNote = `${home.priceSheetDateDisplay ? `${strings.priceListDate ?? ""} ${esc(home.priceSheetDateDisplay)}` : ""}${home.sourceAskDisplay ? `${home.priceSheetDateDisplay ? " · " : ""}${esc(home.sourceAskDisplay)}` : ""}`;
		const delta = home.deltaText
			? `<div class="ce__delta" data-subject-delta>
				<strong class="ce__delta-num ca-num">${esc(home.deltaFormatted ?? "")}</strong>
				<span class="ce__delta-caption ca-mono">${esc(home.deltaCaption ?? "")}</span>
				<p class="ce__delta-note ca-mono">${esc(home.hoodLabel ?? strings.neighbourhood ?? "")} · ${esc(strings.notMarketIndex ?? "")}</p>
			</div>`
			: `<div class="ce__delta" data-subject-delta><p class="ce__subject-note ce__warn ca-mono">${esc(strings.deltaUnavailable ?? (es ? "Sin comparación disponible" : "No comparison available"))}</p></div>`;
		return `
		<header class="ce__subject-head">
			<p class="ce__kicker ca-mono">${esc(kicker)}</p>
			<h1 class="ce__title" id="explore-title" data-explore-title>${esc(home.title)}</h1>
			<div class="ce__price-line">
				<strong class="ce__price ca-num" data-subject-price>${esc(home.priceDisplay)}</strong>
				<span class="ce__state ca-mono" data-subject-state>${esc(home.priceStateLabel)}</span>
			</div>
			<p class="ce__subject-meta ca-mono" data-subject-meta>
				<span>${esc(activeBenchmark?.sample ?? "")}</span>
				${home.hoodLabel ? `<span>${esc(home.hoodLabel)}</span>` : ""}
			</p>
		</header>
		<div class="ce__subject-notes">
			<p class="ce__subject-note ca-mono" data-subject-price-note>${priceNote}</p>
			${home.priceSecondary ? `<p class="ce__subject-note ca-mono" data-subject-price-secondary>${esc(home.priceSecondary)}</p>` : ""}
			${home.unavailableReason ? `<p class="ce__subject-note ce__warn ca-mono" data-subject-unavailable>${esc(home.unavailableReason)}</p>` : ""}
			${home.outsideWorld ? `<p class="ce__subject-note ce__warn ca-mono" data-subject-outside>${esc(compareLabels.outside)}</p>` : ""}
			${home.noCoords ? `<p class="ce__subject-note ce__warn ca-mono" data-subject-nocoords>${esc(home.noCoordsLabel)}</p>` : ""}
			${home.confidence ? `<p class="ce__subject-note ca-mono" data-subject-confidence><span class="ce__confidence-badge" data-confidence-badge data-confidence-level="${esc(home.confidence.level)}">${esc(home.confidence.label)}</span></p>` : ""}
			<p class="ce__subject-note ca-mono" data-location-precision="unknown" data-subject-precision>${esc(strings.precisionNote ?? "")}</p>
		</div>
		${delta}`;
	}

	function compareRowsHtml(ctx: ReturnType<typeof activeContext>): { rows: string; notes: string[] } {
		const { home, hood, activeBenchmark, depth } = ctx;
		const benchmarks: { key: string; label: string; sample: string; medianUsd: number | null; medianDisplay: string | null; scope: string }[] = [
			{ key: payload.region.key, label: payload.region.label, sample: payload.region.sample, medianUsd: payload.region.medianUsd, medianDisplay: payload.region.medianDisplay, scope: "region" },
			{ key: payload.city.key, label: payload.city.label, sample: payload.city.sample, medianUsd: payload.city.medianUsd, medianDisplay: payload.city.medianDisplay, scope: "city" },
		];
		if (hood) benchmarks.push({ key: hood.key, label: hood.label, sample: hood.sample, medianUsd: hood.medianUsd, medianDisplay: hood.medianDisplay, scope: "neighbourhood" });
		const domain = domainUsd([...benchmarks.map((row) => row.medianUsd), home?.askUsd ?? null]);
		const xOf = (value: number | null) => value !== null && domain && domain > 0 ? Math.max(0, Math.min(100, (value / domain) * 100)) : null;
		const activeKey = home ? `home:${home.slug}` : hood ? hood.key : payload.city.key;
		const rows: string[] = benchmarks.map((row) => {
			const x = xOf(row.medianUsd);
			const selected = row.key === activeKey && !home ? true : false;
			const available = row.medianDisplay !== null;
			const display = row.medianDisplay ?? strings.unavailable ?? "Unavailable";
			return `<li class="ce__row${selected ? " is-selected" : ""}${available ? "" : " is-unavailable"}" data-compare-row data-key="${esc(row.key)}" data-kind="benchmark">
				<div class="ce__row-label"><span class="ce__row-name">${esc(row.label)}</span><span class="ce__row-sub ca-mono">${esc(row.sample)}</span></div>
				<div class="ce__row-track">${available && x !== null
					? `<span class="ce__row-rule" style="--ce-x:${x.toFixed(2)}%" aria-hidden="true"></span><span class="ce__row-dot" style="--ce-x:${x.toFixed(2)}%" aria-hidden="true"></span><span class="ce__row-value ca-mono${x > 64 ? " is-left" : ""}" style="--ce-x:${x.toFixed(2)}%">${esc(display)}</span>`
					: `<span class="ce__row-value ce__row-value--unavailable ca-mono">${esc(display)}</span>`}</div>
			</li>`;
		});
		if (home) {
			const x = xOf(home.askUsd);
			const sublabel = `1 ${strings.listing ?? "listing"} · ${home.available ? (home.isFrom ? strings.from ?? "From" : strings.startingAsk ?? "starting ask") : home.unavailableReason ?? strings.unavailable ?? ""}`;
			const display = home.available ? `${home.isFrom ? `${strings.from ?? "From"} ` : ""}${home.askDisplay}` : home.askDisplay;
			rows.push(`<li class="ce__row is-selected${home.available ? "" : " is-unavailable"}" data-compare-row data-key="home:${esc(home.slug)}" data-kind="home">
				<div class="ce__row-label"><span class="ce__row-name">${esc(home.title)}</span><span class="ce__row-sub ca-mono">${esc(sublabel)}</span></div>
				<div class="ce__row-track">${home.available && x !== null
					? `<span class="ce__row-rule" style="--ce-x:${x.toFixed(2)}%" aria-hidden="true"></span><span class="ce__row-dot" style="--ce-x:${x.toFixed(2)}%" aria-hidden="true"></span><span class="ce__row-value ca-mono${x > 64 ? " is-left" : ""}" style="--ce-x:${x.toFixed(2)}%">${esc(display)}</span>`
					: `<span class="ce__row-value ce__row-value--unavailable ca-mono">${esc(display)}</span>`}</div>
			</li>`);
		}
		const scopeBenchmark = home ? hood ?? payload.city : hood ?? payload.city;
		const notes = [
			`${scopeBenchmark.sample} · ${scopeBenchmark.exclusionText} · ${strings.notMarketIndex ?? ""}`,
			`${payload.fxLine} · ${scopeBenchmark.asOfDisplay ? `${strings.priceListsThrough ?? ""} ${scopeBenchmark.asOfDisplay}` : `${strings.priceListsThrough ?? ""} ${strings.unavailable ?? ""}`}`,
		];
		void depth;
		return { rows: rows.join(""), notes };
	}

	function geoActiveHtml(ctx: ReturnType<typeof activeContext>): string {
		const { home, hood } = ctx;
		const coverage = strings.coverage ?? "Price coverage";
		const kind = home ? strings.listing ?? "listing" : hood ? strings.neighbourhood ?? "Neighbourhood" : strings.cityLabel ?? "City";
		if (home) {
			const meta1 = `${home.available ? `${strings.listing ?? "listing"} · ${home.isFrom ? strings.from ?? "From" : strings.startingAsk ?? "starting ask"}` : home.unavailableReason ?? strings.unavailable ?? ""}${home.priceStateLabel ? ` · ${home.priceStateLabel}` : ""}`;
			const meta2 = `${home.priceSheetDateDisplay ? `${strings.priceListDate ?? ""} ${home.priceSheetDateDisplay}` : strings.unavailable ?? ""}${home.sourceAskDisplay ? ` · ${home.sourceAskDisplay}` : ""}`;
			return `<p class="ce__geo-kicker ca-mono">${esc(coverage)} · ${esc(kind)}</p>
				<p class="ce__geo-title">${esc(home.title)}</p>
				<p class="ce__geo-value ca-num">${esc(home.priceDisplay)}</p>
				<p class="ce__geo-meta ca-mono">${esc(meta1)}</p>
				<p class="ce__geo-meta ca-mono">${esc(meta2)}</p>
				<p class="ce__geo-meta ca-mono" data-geo-fx>${esc(payload.fxLine)}</p>`;
		}
		const benchmark = hood ?? payload.city;
		const kindLabel = hood ? hood.label : payload.city.label;
		const meta2 = `${benchmark.asOfDisplay ? `${strings.priceListsThrough ?? ""} ${benchmark.asOfDisplay}` : strings.unavailable ?? ""} · ${strings.notMarketIndex ?? ""}`;
		return `<p class="ce__geo-kicker ca-mono">${esc(coverage)} · ${esc(kind)}</p>
			<p class="ce__geo-title">${esc(kindLabel)}</p>
			<p class="ce__geo-value ca-num">${esc(benchmark.medianDisplay ?? strings.unavailable ?? "")}</p>
			<p class="ce__geo-meta ca-mono">${esc(`${benchmark.sample} · ${benchmark.exclusionText}`)}</p>
			<p class="ce__geo-meta ca-mono">${esc(meta2)}</p>
			<p class="ce__geo-meta ca-mono" data-geo-fx>${esc(payload.fxLine)}</p>`;
	}

	function crumbsHtml(ctx: ReturnType<typeof activeContext>): string {
		const { home, hood } = ctx;
		const cityHref = makeHref({ city: payload.citySlug, town: payload.citySlug, hood: null, neighbourhood: null, dev: null, property: null, page: null });
		const hoodHref = payload.filters.hood
			? makeHref({ hood: payload.filters.hood, neighbourhood: payload.filters.hood, dev: null, property: null, page: null })
			: null;
		const parts = [
			`<li><a href="${esc(payload.explorePath)}">${esc(strings.regionLabel ?? "The coast")}</a></li>`,
			`<li aria-hidden="true">/</li>`,
			`<li><a href="${esc(cityHref)}"${!payload.filters.hood && !home ? ' aria-current="location"' : ""}>${esc(payload.cityName)}</a></li>`,
		];
		if (payload.filters.hood && hood) {
			parts.push(`<li aria-hidden="true">/</li>`, `<li><a href="${esc(hoodHref ?? "#")}"${!home ? ' aria-current="location"' : ""} data-crumb-hood>${esc(hood.label)}</a></li>`);
		}
		if (home) {
			parts.push(`<li aria-hidden="true">/</li>`, `<li><span aria-current="location" data-crumb-home>${esc(home.title)}</span></li>`);
		}
		return parts.join("");
	}

	function updateMarker(slug: string | null) {
		const marker = q("[data-still-marker]");
		const home = slug ? payload.homes[slug] : null;
		if (!marker) return;
		const point = slug ? payload.markerPoints[slug] : null;
		if (!home || !point) {
			marker.setAttribute("hidden", "");
			return;
		}
		marker.removeAttribute("hidden");
		marker.style.left = `${point.x}%`;
		marker.style.top = `${point.y}%`;
		const label = marker.querySelector<HTMLElement>(".ce__still-marker-label");
		if (label) label.textContent = home.title;
	}

	/* ---------- leader line and edge indicator for the selected listing's anchored pin ---------- */
	type PinScreen = { visible: boolean; x: number | null; y: number | null; w: number | null; h: number | null; behind: boolean; inside: boolean };
	let lastPin: PinScreen | null = null;
	let leader: { svg: SVGSVGElement; edge: HTMLButtonElement; edgeArrow: HTMLElement; edgeLabel: HTMLElement } | null = null;
	let leaderFrame = 0;
	function ensureLeader() {
		if (leader) return leader;
		const ns = "http://www.w3.org/2000/svg";
		const svg = document.createElementNS(ns, "svg");
		svg.setAttribute("class", "ce__leader");
		svg.setAttribute("aria-hidden", "true");
		svg.setAttribute("data-leader", "off");
		root.appendChild(svg);
		const edge = document.createElement("button");
		edge.type = "button";
		edge.className = "ce__edge";
		edge.hidden = true;
		edge.setAttribute("data-pin-edge", "");
		edge.innerHTML = `<span class="ce__edge-arrow" aria-hidden="true">➤</span><span class="ce__edge-label ca-mono"></span>`;
		edge.addEventListener("click", () => {
			if (!currentSlug) return;
			try { world?.update?.({ selection: selectionFor(currentSlug), view: "listing", frameSelection: true }); } catch { /* world owns framing */ }
		});
		root.appendChild(edge);
		leader = { svg, edge, edgeArrow: edge.querySelector<HTMLElement>(".ce__edge-arrow")!, edgeLabel: edge.querySelector<HTMLElement>(".ce__edge-label")! };
		return leader;
	}
	/** The part of the world no panel covers, in viewport coordinates. */
	function openBand() {
		const stage = (worldMount ?? root).getBoundingClientRect();
		let left = stage.left;
		let right = stage.right;
		if (window.matchMedia("(min-width: 1024px)").matches) {
			const rail = q(".ce__subject")?.getBoundingClientRect();
			if (rail && rail.width) left = Math.max(left, rail.right);
			if (root.dataset.side !== "closed" && sideEl) {
				const panel = sideEl.getBoundingClientRect();
				if (panel.width) right = Math.min(right, panel.left);
			}
		}
		return { left, right, top: stage.top, bottom: stage.bottom, stage };
	}
	function hideLeader(state: "off" | "edge" = "off") {
		if (!leader) return;
		leader.svg.setAttribute("data-leader", state);
		root.dataset.leader = state;
		if (state === "off") leader.edge.hidden = true;
	}
	function updateLeader() {
		if (compareViewActive()) { hideLeader("off"); return; }
		if (isNarrowPhone() && (sheetSnap === "peek" || sheetSnap === "full")) { hideLeader("off"); return; }
		const info = lastPin;
		if (!currentSlug || !info || !info.visible || info.x === null || info.y === null) {
			hideLeader("off");
			return;
		}
		const ui = ensureLeader();
		const band = openBand();
		const rootRect = root.getBoundingClientRect();
		const px = band.stage.left + info.x;
		const py = band.stage.top + info.y;
		const pad = 10;
		const inBand = !info.behind && px >= band.left + pad && px <= band.right - pad && py >= band.top + pad && py <= band.bottom - pad;
		if (!inBand) {
			// The ground point is off-screen (or under a panel): an indicator at the edge of the open
			// world points to it, and the leader line steps aside.
			const isWide = window.matchMedia("(min-width: 1024px)").matches;
			const phoneHead = !isWide ? q(".ce__phone-head")?.getBoundingClientRect() ?? null : null;
			const edgeTop = band.top;
			const edgeBottom = phoneHead && phoneHead.top > band.top + 40 ? phoneHead.top : band.bottom;
			const cx = (band.left + band.right) / 2;
			const cy = (edgeTop + edgeBottom) / 2;
			let dx = px - cx;
			let dy = py - cy;
			if (info.behind) {
				dx = -dx;
				dy = -dy;
			}
			if (Math.abs(dx) < 1 && Math.abs(dy) < 1) dy = 1;
			const halfW = (band.right - band.left) / 2 - 34;
			const halfH = (edgeBottom - edgeTop) / 2 - 18;
			const k = Math.min(halfW / Math.max(Math.abs(dx), 0.001), Math.max(4, halfH) / Math.max(Math.abs(dy), 0.001));
			const ex = cx + dx * k;
			const ey = cy + dy * k;
			const home = payload.homes[currentSlug];
			ui.edgeLabel.textContent = `${home?.title ?? ""} · ${es ? "ver en el mapa" : "show on map"}`;
			ui.edgeArrow.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
			ui.edge.style.left = `${ex - rootRect.left}px`;
			ui.edge.style.top = `${ey - rootRect.top}px`;
			ui.edge.hidden = false;
			ui.edge.setAttribute("data-edge-x", ex.toFixed(1));
			ui.edge.setAttribute("data-edge-y", ey.toFixed(1));
			hideLeader("edge");
			ui.svg.setAttribute("data-leader", "edge");
			root.dataset.leader = "edge";
			return;
		}
		ui.edge.hidden = true;
		// The line is the panel's border extended: horizontal and vertical segments, the hairline width
		// and selected-state colour of the UI, ending on the card's outer edge where that edge lights up.
		// Every coordinate is snapped to a half pixel so the 1px stroke joins the CSS border exactly.
		const desktop = window.matchMedia("(min-width: 1024px)").matches;
		const cs = getComputedStyle(root);
		const px1 = (name: string, fallback: number) => {
			const v = parseFloat(cs.getPropertyValue(name));
			return Number.isFinite(v) ? v : fallback;
		};
		const unit = px1("--ce-unit", 8);
		const bus = px1("--ce-bus", 14);
		const ringEl = root.querySelector<HTMLElement>("#areaPin .ring");
		const ring = Math.round((ringEl?.getBoundingClientRect().width ?? 28) / 2);
		const half = (n: number) => Math.round(n - 0.5) + 0.5;
		let ax = 0;
		let ay = 0;
		let span: [number, number] | undefined;
		if (desktop) {
			const head = detailEl && !detailEl.hidden && root.dataset.side !== "closed" ? detailEl.querySelector<HTMLElement>(".ld__head") : null;
			const title = head?.querySelector<HTMLElement>(".ld__title") ?? null;
			if (!head || !title || !sideEl) {
				hideLeader("off");
				return;
			}
			const panel = sideEl.getBoundingClientRect();
			const hr = head.getBoundingClientRect();
			const tr = title.getBoundingClientRect();
			// The header must be on screen inside the panel, or there is no card edge to join.
			if (hr.bottom < panel.top + 2 || hr.top > panel.bottom - 2) {
				hideLeader("off");
				return;
			}
			sideEl.style.setProperty("--ld-lit-top", `${Math.max(0, Math.round(hr.top - panel.top))}px`);
			sideEl.style.setProperty("--ld-lit-bottom", `${Math.max(0, Math.round(hr.bottom - panel.top))}px`);
			ax = Math.round(panel.left) + 0.5 - rootRect.left;
			ay = half(Math.max(hr.top + 1, Math.min(hr.bottom - 1, tr.top + tr.height / 2))) - rootRect.top;
			span = [hr.top + 2 - rootRect.top, hr.bottom - 2 - rootRect.top];
		} else {
			const subject = q(".ce__ui");
			const header = sheetToggle && !sheetToggle.hidden ? sheetToggle.getBoundingClientRect() : null;
			const phoneHead = q(".ce__phone-head")?.getBoundingClientRect() ?? null;
			if (sheetCollapsed || !subject || !header || !header.width) {
				hideLeader("off");
				return;
			}
			const sr = subject.getBoundingClientRect();
			const sheetTop = phoneHead && phoneHead.height ? phoneHead.top : sr.top;
			// Land a little towards the middle of the sheet so the trace always has a rise and a drop.
			const mid = (sr.left + sr.right) / 2;
			const lit = unit * 2;
			const tx = Math.max(sr.left + lit + unit, Math.min(sr.right - lit - unit, px + (px < mid ? 8 : -8) * unit));
			ax = half(tx) - rootRect.left;
			ay = Math.round(sheetTop) + 0.5 - rootRect.top;
			span = [ax - lit, ax + lit];
			root.style.setProperty("--leader-y", `${Math.round(sheetTop - rootRect.top)}px`);
		}
		const x1 = px - rootRect.left;
		const y1 = py - rootRect.top;
		const routes = routeLeaders([{ id: currentSlug, x: x1, y: y1 }], [{ id: currentSlug, x: ax, y: ay, span }], { axis: desktop ? "x" : "y", assign: "auto", unit, bus, startOffset: ring, snap: 0.5 });
		drawLeaders(ui.svg, routes);
		// Phone: the sheet's top border lights up where the line lands.
		const end = routes[0]?.points[routes[0].points.length - 1];
		if (!desktop && end) root.style.setProperty("--leader-x", `${Math.round(end.x + rootRect.left - (q(".ce__ui")?.getBoundingClientRect().left ?? 0))}px`);
		ui.svg.setAttribute("data-leader", "on");
		root.dataset.leader = "on";
	}
	/** Draw N routes: one hairline polyline each. No glow, joints or terminal: corners are just the turn. */
	function drawLeaders(svg: SVGSVGElement, routes: LeaderRoute[]) {
		const ns = "http://www.w3.org/2000/svg";
		const seen = new Set<string>();
		for (const route of routes) {
			seen.add(route.id);
			let g = svg.querySelector<SVGGElement>(`g[data-leader-id="${CSS.escape(route.id)}"]`);
			if (!g) {
				g = document.createElementNS(ns, "g");
				g.setAttribute("data-leader-id", route.id);
				g.innerHTML = `<polyline data-leader-line fill="none"></polyline>`;
				svg.appendChild(g);
			}
			if (route.accent) {
				g.style.setProperty("--leader-accent", route.accent);
				root.style.setProperty("--leader-accent", route.accent);
			} else {
				g.style.removeProperty("--leader-accent");
				root.style.removeProperty("--leader-accent");
			}
			const pts = route.points.map((pt) => `${pt.x},${pt.y}`).join(" ");
			g.querySelector("[data-leader-line]")!.setAttribute("points", pts);
			g.setAttribute("data-leader-points", pts);
			g.setAttribute("data-leader-shape", route.shape);
		}
		for (const g of [...svg.querySelectorAll("g[data-leader-id]")]) if (!seen.has(g.getAttribute("data-leader-id") ?? "")) g.remove();
	}
	function scheduleLeader() {
		if (leaderFrame) return;
		leaderFrame = window.requestAnimationFrame(() => {
			leaderFrame = 0;
			updateLeader();
		});
	}

	/** Open whichever panel holds the detail (desktop side panel or phone sheet) and show its top. */
	function revealDetail(options: { focus?: boolean } = {}) {
		if (root.dataset.side === "closed") setSideCollapsed(false);
		if (sheetCollapsed) setSheetCollapsed(false);
		if (sideEl) sideEl.scrollTop = 0;
		if (!detailEl || detailEl.hidden) return;
		if (options.focus !== false) detailEl.querySelector<HTMLElement>(".ld__title")?.focus({ preventScroll: true });
	}

	/** A photo whose size the engine did not hydrate is measured when it loads, so its box takes its real ratio. */
	function fitPhotoRatios() {
		if (!detailEl) return;
		for (const img of detailEl.querySelectorAll<HTMLImageElement>("[data-detail-gallery] img")) {
			const box = img.closest<HTMLElement>(".ld__thumb, .ld__hero");
			if (!box || box.style.getPropertyValue("--ld-ratio")) continue;
			const apply = () => {
				if (img.naturalWidth > 0 && img.naturalHeight > 0) box.style.setProperty("--ld-ratio", (img.naturalWidth / img.naturalHeight).toFixed(4));
			};
			if (img.complete) apply();
			else img.addEventListener("load", apply, { once: true });
		}
	}

	/* ---------- gallery lightbox: arrows, keys and swipe over the listing's real photos ---------- */
	let lightbox: HTMLElement | null = null;
	let lightboxIndex = 0;
	let lightboxOpener: HTMLElement | null = null;
	function lightboxPhotos() {
		const detail = currentSlug ? payload.details[currentSlug] : null;
		return detail?.photos ?? [];
	}
	function paintLightbox() {
		if (!lightbox) return;
		const photos = lightboxPhotos();
		const photo = photos[lightboxIndex];
		if (!photo) return;
		const img = lightbox.querySelector<HTMLImageElement>(".ld-lb__img");
		if (img) {
			img.src = photo.full || photo.src;
			img.alt = photo.alt;
		}
		const caption = lightbox.querySelector<HTMLElement>(".ld-lb__caption");
		if (caption) caption.textContent = photo.caption ?? "";
		const count = lightbox.querySelector<HTMLElement>(".ld-lb__count");
		if (count) count.textContent = `${lightboxIndex + 1} / ${photos.length}`;
		for (const button of lightbox.querySelectorAll<HTMLButtonElement>("[data-lb-step]")) button.hidden = photos.length < 2;
	}
	function stepLightbox(delta: number) {
		const photos = lightboxPhotos();
		if (photos.length < 2) return;
		lightboxIndex = (lightboxIndex + delta + photos.length) % photos.length;
		paintLightbox();
	}
	function closeLightbox() {
		if (!lightbox) return;
		lightbox.remove();
		lightbox = null;
		document.removeEventListener("keydown", onLightboxKey, true);
		(lightboxOpener ?? null)?.focus?.({ preventScroll: true });
		lightboxOpener = null;
	}
	function onLightboxKey(event: KeyboardEvent) {
		if (!lightbox) return;
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closeLightbox();
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			stepLightbox(1);
		} else if (event.key === "ArrowLeft") {
			event.preventDefault();
			stepLightbox(-1);
		} else if (event.key === "Tab") {
			// Keep focus inside the dialog.
			const focusable = [...lightbox.querySelectorAll<HTMLElement>("button:not([hidden])")];
			if (!focusable.length) return;
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		}
	}
	function openLightbox(index: number, opener: HTMLElement | null) {
		const photos = lightboxPhotos();
		if (!photos.length) return;
		closeLightbox();
		lightboxIndex = Math.max(0, Math.min(photos.length - 1, index));
		lightboxOpener = opener;
		const box = document.createElement("div");
		box.className = "ld-lb";
		box.setAttribute("role", "dialog");
		box.setAttribute("aria-modal", "true");
		box.setAttribute("aria-label", payload.detailStrings.gallery);
		box.innerHTML = `<div class="ld-lb__stage" data-lb-stage>
			<img class="ld-lb__img" alt="" decoding="async" draggable="false" />
		</div>
		<p class="ld-lb__caption ca-mono"></p>
		<p class="ld-lb__count ca-mono" aria-live="polite"></p>
		<button class="ld-lb__btn ld-lb__close" type="button" data-lb-close aria-label="${es ? "Cerrar" : "Close"}">×</button>
		<button class="ld-lb__btn ld-lb__prev" type="button" data-lb-step="-1" aria-label="${es ? "Foto anterior" : "Previous photo"}">‹</button>
		<button class="ld-lb__btn ld-lb__next" type="button" data-lb-step="1" aria-label="${es ? "Foto siguiente" : "Next photo"}">›</button>`;
		let swiped = false;
		box.addEventListener("click", (event) => {
			// A drag that ended as a swipe also fires a click on the stage; it must not close the box.
			if (swiped) { swiped = false; return; }
			const target = event.target as HTMLElement;
			if (target.closest("[data-lb-close]") || target === box || target.hasAttribute("data-lb-stage")) closeLightbox();
			else {
				const step = target.closest<HTMLElement>("[data-lb-step]");
				if (step) stepLightbox(Number(step.dataset.lbStep));
			}
		});
		// Swipe: a horizontal drag of 48px or more steps one photo.
		let startX = 0;
		let startY = 0;
		let tracking = false;
		box.addEventListener("pointerdown", (event) => {
			if ((event.target as HTMLElement).closest("button")) return;
			tracking = true;
			startX = event.clientX;
			startY = event.clientY;
		});
		box.addEventListener("pointerup", (event) => {
			if (!tracking) return;
			tracking = false;
			const dx = event.clientX - startX;
			const dy = event.clientY - startY;
			if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) { swiped = true; stepLightbox(dx < 0 ? 1 : -1); setTimeout(() => { swiped = false; }, 0); }
		});
		box.addEventListener("pointercancel", () => { tracking = false; });
		document.body.appendChild(box);
		lightbox = box;
		document.addEventListener("keydown", onLightboxKey, true);
		paintLightbox();
		box.querySelector<HTMLElement>("[data-lb-close]")?.focus({ preventScroll: true });
	}

	/* ---------- on-demand detail gallery: cover first, rest fetched once per open slug ---------- */
	function abortGalleryFetch() {
		if (!galleryRequest) return;
		const request = galleryRequest;
		galleryRequest = null;
		request.controller.abort();
	}
	function renderDetailNow(slug: string, options: { photosPending?: boolean; photosArrived?: boolean } = {}) {
		const detail = payload.details[slug];
		if (!detail || !detailEl || detailEl.hidden || currentSlug !== slug) return;
		detailEl.innerHTML = renderListingDetail(detail, payload.detailStrings, pickOrder(slug), options);
		fitPhotoRatios();
		slotAddControls();
		if (lightbox) paintLightbox();
	}
	function ensureGalleryFetch(slug: string | null) {
		const detail = slug ? payload.details[slug] : null;
		if (!slug || !detail) {
			abortGalleryFetch();
			return;
		}
		// The list projection carries the cover only (gallery is detail-only), so any selected
		// listing with a cover may have more photos to fetch. A coverless detail is already honest.
		if (detail.photos.length === 0 && detail.photoCount === 0) {
			abortGalleryFetch();
			return;
		}
		const cached = galleryCache.get(slug);
		if (cached) {
			if (detail.photos !== cached) detail.photos = cached;
			return;
		}
		if (galleryRequest?.slug === slug) return;
		abortGalleryFetch();
		const controller = new AbortController();
		galleryRequest = { slug, controller };
		const url = `/api/atlas/photos/${encodeURIComponent(slug)}.json?locale=${encodeURIComponent(payload.locale)}`;
		fetch(url, { signal: controller.signal, headers: { accept: "application/json" }, credentials: "same-origin" })
			.then(async (response) => {
				if (!response.ok) throw new Error("gallery unavailable");
				const body = await response.json();
				const photos = body && Array.isArray(body.photos) ? (body.photos as ListingDetail["photos"]) : null;
				if (!photos) throw new Error("invalid gallery response");
				if (controller.signal.aborted || galleryRequest?.slug !== slug) return;
				galleryRequest = null;
				galleryCache.set(slug, photos);
				if (payload.details[slug]) {
					payload.details[slug].photos = photos;
					payload.details[slug].photoCount = photos.length;
					renderDetailNow(slug, { photosArrived: true });
				}
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted || galleryRequest?.slug !== slug) return;
				if ((error as { name?: string } | null)?.name === "AbortError") {
					galleryRequest = null;
					return;
				}
				galleryRequest = null;
				// Degrade to the cover alone, with no error UI and no console noise.
				renderDetailNow(slug);
			});
	}

	function applySelection(slug: string | null, options: { push?: boolean; fromPop?: boolean; restore?: Pose | null; revealRow?: boolean; revealDetail?: boolean; keepCamera?: boolean } = {}) {
		const valid = slug && payload.homes[slug] ? slug : null;
		const previousSlug = currentSlug;
		const changed = valid !== currentSlug;
		if (changed && !options.fromPop && !options.push) {
			// no-op
		}
		if (changed) abortGalleryFetch();
		currentSlug = valid;
		const ctx = activeContext(valid);
		root.dataset.selected = valid ?? "";
		root.dataset.depth = ctx.depth;
		syncPickedSelected();
		if (subjectBodyEl) subjectBodyEl.innerHTML = subjectHtml(ctx);
		const compare = compareRowsHtml(ctx);
		if (compareRowsEl) compareRowsEl.innerHTML = compare.rows;
		if (notesEl) notesEl.innerHTML = compare.notes.map((note) => `<p>${esc(note)}</p>`).join("");
		if (geoActiveEl) geoActiveEl.innerHTML = geoActiveHtml(ctx);
		if (crumbsEl) crumbsEl.innerHTML = crumbsHtml(ctx);
		updateMarker(valid);
		// Level 3: the listing's full detail replaces the listings list in the side panel.
		const detail = valid ? payload.details[valid] ?? null : null;
		const cachedPhotos = valid ? galleryCache.get(valid) : undefined;
		if (detail && cachedPhotos) {
			detail.photos = cachedPhotos;
			detail.photoCount = cachedPhotos.length;
		}
		if (detailEl) {
			const pending = Boolean(detail && valid && !cachedPhotos && detail.photos.length === 1);
			detailEl.innerHTML = detail ? renderListingDetail(detail, payload.detailStrings, pickOrder(valid), { photosPending: pending }) : "";
			fitPhotoRatios();
			detailEl.hidden = !detail;
		}
		if (valid && detail) ensureGalleryFetch(valid);
		else abortGalleryFetch();
		slotAddControls();
		if (browserEl) browserEl.hidden = Boolean(detail);
		if (!detail) hideLeader("off");
		scheduleLeader();
		for (const card of qa("[data-explore-row]")) {
			const selected = card.dataset.slug === valid;
			card.classList.toggle("is-selected", selected);
			if (selected) card.setAttribute("aria-current", "true");
			else card.removeAttribute("aria-current");
		}
		for (const railRow of qa("[data-rail-row]")) {
			const selected = railRow.dataset.slug === valid;
			railRow.classList.toggle("is-sel", selected);
			if (selected && options.revealRow) {
				const scroller = q("[data-rail-rows]");
				if (scroller) {
					const top = railRow.offsetTop;
					const bottom = top + railRow.offsetHeight;
					if (top < scroller.scrollTop + 4) scroller.scrollTop = Math.max(0, top - 4);
					else if (bottom > scroller.scrollTop + scroller.clientHeight - 4) scroller.scrollTop = bottom - scroller.clientHeight + 4;
				}
			}
		}
		const geo = q("[data-explore-geo]");
		if (geo) {
			geo.querySelectorAll<HTMLElement>(".ce__geo-col").forEach((column, index) => {
				const active = valid ? false : payload.filters.hood ? index === 1 : index === 0;
				column.classList.toggle("is-active", active);
			});
		}
		// Update URL + history without reloading; filters stay untouched.
		const desired = makeHref({ dev: valid, property: null, selected: null });
		if (options.push && `${location.pathname}${location.search}` !== desired) {
			savePose();
			history.pushState({ atlasExplore: { slug: valid, pose, picks: [...picks], compareOpen, key: desired } }, "", desired);
		} else if (!options.fromPop) {
			pushHistoryState(valid);
		}
		let restorePreDetail: WorldCamera | null = null;
		const narrowPhone = isNarrowPhone();
		if (world && (changed || options.restore)) {
			const home = valid ? payload.homes[valid] ?? null : null;
			if (home?.outsideWorld) {
				// Outside the packaged region: no pin and no camera move (never clamp to a corner).
				try { world.update?.({ selection: null }); } catch { /* world owns selection */ }
			} else if (options.keepCamera) {
				// A card tapped during the opening keeps the camera where the user stopped it.
				try { world.update?.({ selection: selectionFor(valid), frameSelection: false }); } catch { /* world owns selection */ }
			} else if (narrowPhone && valid && !options.restore && changed && !options.fromPop) {
				// Opening a home from the phone world/sheet: remember the peek pose so closing
				// the detail returns to it, then frame the pin in the visible half above the sheet.
				if (!previousSlug && !preDetailCamera) preDetailCamera = currentCamera();
				if (!focusPhoneSelection(valid, { animate: !isReduced() })) syncWorldSelection(valid, { frame: true });
			} else {
				syncWorldSelection(valid, { frame: changed && !options.fromPop, restore: options.restore ?? null });
				if (narrowPhone && !valid && !options.restore && changed && preDetailCamera) {
					restorePreDetail = preDetailCamera;
					preDetailCamera = null;
				}
			}
		}
		if (restorePreDetail && world) applyCameraNow(restorePreDetail);
		if (options.restore) {
			pose = options.restore;
			liveRestore = options.restore;
			savePose();
			pushHistoryState(valid);
		}
		updateSheetSummary(valid);
		if (valid) updateMarker(valid);
		scheduleCompareOverlay();
		if (changed && !options.fromPop) {
			// Reveal the selected subject's detail instead of leaving it behind a collapsed panel.
			if (valid) revealDetail({ focus: false });
			if (isPhone() && valid) setPhoneTab("detail", { skipCameraEnter: true });
			else if (isPhone() && !valid && phoneTab === "detail") setPhoneTab("browse", { restoreCamera: false, skipCameraEnter: true });
			if (isNarrowPhone()) {
				applySheetSnap("half");
			} else {
				if (sheetCollapsed) setSheetCollapsed(false);
				// Keep the selected subject visible on small screens without jumping the whole page.
				if (window.matchMedia("(max-width: 1023px)").matches && subjectEl) subjectEl.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
			}
		}
		return changed;
	}

	/* ---------- world progressive enhancement ---------- */
	const loaders = import.meta.glob("../client/world-v4/index.ts");
	const eventLog: { type: string; at: number; [key: string]: unknown }[] = [];
	function logEvent(type: string, detail: Record<string, unknown> = {}) {
		eventLog.push({ type, at: Math.round(performance.now()), ...detail });
		if (eventLog.length > 300) eventLog.shift();
		(root as unknown as { __atlasExploreLog?: unknown }).__atlasExploreLog = eventLog;
	}
	// World canvas gestures interrupt the opening inside the renderer; page selections
	// redirect it through update({ selection, view, frameSelection: true }). We do not
	// intercept row/detail/filter clicks here, so early/late destination changes stay
	// single redirects instead of being settled early.
	function setFallbackHidden(live: boolean) {
		if (!fallbackEl) return;
		fallbackEl.setAttribute("aria-hidden", live ? "true" : "false");
		if (live) fallbackEl.setAttribute("inert", "");
		else fallbackEl.removeAttribute("inert");
	}

	function showWorldError(message: string) {
		if (!worldError || !worldErrorText) return;
		worldError.hidden = false;
		worldErrorText.textContent = message;
	}
	function hideWorldError() {
		if (worldError) worldError.hidden = true;
	}
	function setWorldNote(text: string) {
		const note = q("[data-world-note]");
		if (note) note.textContent = text;
	}
	function setWorldButton(disabled: boolean, label?: string) {
		if (!worldButton) return;
		worldButton.disabled = disabled;
		const labelEl = worldButton.querySelector<HTMLElement>("[data-world-activate-label]");
		if (labelEl && label) labelEl.textContent = label;
	}
	const worldFailedText = () => strings.worldFailed ?? (es ? "El mundo 3D no pudo cargarse." : "The 3D world could not load.");
	const openWorldText = () => strings.openWorld ?? (es ? "Cargar mundo 3D" : "Load 3D world");
	const worldLoadingText = () => strings.worldLoading ?? (es ? "Cargando el mundo…" : "Loading the world…");

	function captureCamera() {
		if (!world?.getCamera) return;
		try {
			const camera = world.getCamera();
			if (isCamera(camera)) {
				pose = camera;
				savePose();
			}
		} catch {
			// camera read failure is non-fatal
		}
	}

	function handleWorldEvent(event: WorldEvent) {
		if (!event || typeof event !== "object") return;
		if (event.type !== "camera" && event.type !== "progress") {
			const detail: Record<string, unknown> = {};
			for (const key of ["source", "reason", "message", "phase", "kind"] as const) {
				if (typeof event[key] === "string") detail[key] = event[key];
			}
			logEvent(event.type, detail);
		}
		if (event.type === "first-paint" || event.type === "ready") {
			root.classList.add("is-world-live");
			syncWorldActionLabels();
			root.dataset.worldDegraded = event.type === "ready" && event.degraded ? "true" : root.dataset.worldDegraded || "false";
			hideWorldError();
			setWorldButton(true, openWorldText());
			setFallbackHidden(true);
			// The first usable frame is enough to frame the compare strip. Do not wait for all
			// scenery sectors to finish; the opening redirects into the strip now.
			if (compareViewActive()) enterCompareCamera();
			else if (picks.length >= 2 && !isPhone()) easeBrowsePicks();
			if (isNarrowPhone() && currentSlug && phoneTab === "detail" && !compareViewActive()) {
				window.setTimeout(() => { if (!root.classList.contains("is-opening")) fitNarrowSelectedInHalf(); }, 0);
			}
			scheduleCompareOverlay();
		} else if (event.type === "opening-start") {
			root.dataset.opening = "running";
			root.classList.add("is-opening");
			// The opening is the stage: on a narrow phone the sheet rests at peek until the
			// flight lands on the city view (it stays at peek after the opening ends too).
			if (isNarrowPhone() && !currentSlug && !compareViewActive()) applySheetSnap("peek", { persist: false });
		} else if (event.type === "opening-end") {
			root.dataset.opening = "done";
			root.classList.remove("is-opening");
			// Finish the city view with the narrow-phone sheet at peek.
			if (isNarrowPhone() && !currentSlug && !compareViewActive()) applySheetSnap("peek", { persist: false });
			fitNarrowSelectedInHalf();
		} else if (event.type === "opening-card-open") {
			// Tapping a floating latest-home card stops the opening (runtime already interrupted)
			// and opens that listing's detail without moving the camera from the current pose.
			const slug = typeof event.slug === "string" ? event.slug : null;
			if (slug && payload.homes[slug]) {
				if (slug !== currentSlug) applySelection(slug, { push: true, revealRow: true, keepCamera: true });
				revealDetail({ focus: true });
			}
		} else if (event.type === "opening-stop") {
			if (typeof event.slug === "string") root.dataset.openingStop = event.slug;
		} else if (event.type === "opening-phase") {
			if (typeof event.phase === "string") root.dataset.openingPhase = event.phase;
		} else if (event.type === "opening-redirect") {
			root.dataset.openingRedirect = "true";
		} else if (event.type === "opening-held") {
			root.dataset.opening = "held";
			root.classList.remove("is-opening");
		} else if (event.type === "opening-interrupted" || event.type === "flight-interrupted" || event.type === "transition-interrupted") {
			root.dataset.opening = "interrupted";
			root.classList.remove("is-opening");
		} else if (event.type === "assembly-suppressed") {
			root.dataset.assembly = "suppressed";
		} else if (event.type === "ready-degraded") {
			root.dataset.worldDegraded = "true";
		} else if (event.type === "visibility") {
			root.dataset.tabHidden = event.hidden ? "true" : "false";
		} else if (event.type === "error") {
			const message = typeof event.message === "string" ? event.message : "";
			showWorldError(`${worldFailedText()}${message ? ` · ${message}` : ""}`);
			root.classList.remove("is-world-live");
			root.dataset.opening = "failed";
			setFallbackHidden(false);
		} else if (event.type === "fallback") {
			const reason = typeof event.reason === "string" ? event.reason : "";
			const message = typeof event.message === "string" ? event.message : "";
			showWorldError(`${worldFailedText()}${message || reason ? ` · ${message || reason}` : ""}`);
			root.classList.remove("is-world-live");
			root.dataset.opening = "fallback";
			setFallbackHidden(false);
		} else if (event.type === "contextlost") {
			showWorldError(es ? "Se perdió el contexto WebGL. El catálogo sigue disponible." : "The WebGL context was lost. The catalogue stays available.");
		} else if (event.type === "contextrestored") {
			if (event.phase === "restored") {
				root.classList.add("is-world-live");
				root.dataset.opening = "done";
				hideWorldError();
				setFallbackHidden(true);
			}
		} else if (event.type === "camera") {
			if (isCamera(event.camera)) {
				pose = event.camera;
				savePose();
				pushHistoryState(currentSlug);
				if (compareViewActive() || picks.length >= 2) scheduleCompareOverlay();
			}
		} else if (event.type === "pinscreen") {
			lastPin = {
				visible: Boolean(event.visible),
				x: typeof event.x === "number" ? event.x : null,
				y: typeof event.y === "number" ? event.y : null,
				w: typeof event.w === "number" ? event.w : null,
				h: typeof event.h === "number" ? event.h : null,
				behind: Boolean(event.behind),
				inside: Boolean(event.inside),
			};
			updateLeader();
		} else if (event.type === "pinselect") {
			// A pin in the world was clicked: select the same listing in the panel.
			const slug = typeof event.slug === "string" ? event.slug : null;
			if (slug && payload.homes[slug]) {
				if (slug !== currentSlug) applySelection(slug, { push: true, revealRow: true });
				else { for (const railRow of qa("[data-rail-row]")) { const sel = railRow.dataset.slug === slug; railRow.classList.toggle("is-sel", sel); } }
				revealDetail({ focus: false });
				announce(`${payload.homes[slug].title} · ${strings.selectedWord ?? (es ? "Seleccionado" : "Selected")}`);
			}
		} else if (event.type === "pinopen") {
			// The popup's "View data" link: open that listing's data in the panel (no page jump).
			const slug = typeof event.slug === "string" ? event.slug : currentSlug;
			if (slug && payload.homes[slug]) {
				if (slug !== currentSlug) applySelection(slug, { push: true, revealRow: true });
				revealDetail({ focus: true });
			}
		} else if (event.type === "selectionchange" && event.source !== "api") {
			const next = (event.selection as WorldSelection | null)?.slug ?? (event.selection as WorldSelection | null)?.id ?? null;
			if (next && payload.homes[next] && next !== currentSlug) applySelection(next, { push: true, revealRow: true });
		}
	}

	async function mountWorld() {
		if (worldBusy) return;
		worldBusy = true;
		framedDuringMount = null;
		hideWorldError();
		if (world?.destroy) {
			try { world.destroy(); } catch { /* ignore stale teardown */ }
			world = null;
			root.classList.remove("is-world-live");
		}
		setFallbackHidden(false);
		root.dataset.opening = "starting";
		root.dataset.assembly = "";
		root.dataset.worldDegraded = "";
		setWorldButton(true, worldLoadingText());
		setWorldNote(worldLoadingText());
		try {
			if (!hasWebGL()) {
				showWorldError(strings.worldWebgl ?? (es ? "Este navegador no tiene WebGL activo." : "This browser has no active WebGL."));
				setWorldButton(false, openWorldText());
				setWorldNote(strings.worldUnavailable ?? "");
				worldBusy = false;
				return;
			}
			const key = Object.keys(loaders).find((entry) => entry.endsWith("/world-v4/index.ts"));
			const loader = key ? loaders[key] : null;
			if (!loader) {
				showWorldError(strings.worldUnavailable ?? (es ? "El mundo 3D no está disponible en este navegador." : "The 3D world is not available in this browser."));
				setWorldButton(false, openWorldText());
				worldBusy = false;
				return;
			}
			if (!worldModule) worldModule = (await loader()) as Record<string, unknown>;
			const mountFn = (worldModule.mountWorldV4 ?? worldModule.default) as
				| ((container: HTMLElement, options: Record<string, unknown>) => WorldHandle)
				| undefined;
			if (typeof mountFn !== "function") {
				showWorldError(strings.worldUnavailable ?? "");
				setWorldButton(false, openWorldText());
				worldBusy = false;
				return;
			}
			const manifest = worldModule.WORLD_V4_MANIFEST as { base?: string } | undefined;
			const assetBase =
				(typeof worldModule.WORLD_V4_ASSET_BASE === "string" && worldModule.WORLD_V4_ASSET_BASE) ||
				(typeof manifest?.base === "string" && manifest.base) ||
				root.dataset.worldBase ||
				"/_front/atlas-world-v4/";
			const container = worldMount ?? root;
			const restoreForMount = liveRestore;
			const mountSlug = currentSlug;
			const realPins: WorldPin[] = payload.worldListings
				.filter((listing) => !listing.outsideWorld)
				.filter((listing): listing is typeof listing & { lat: number; lng: number } => typeof listing.lat === "number" && Number.isFinite(listing.lat) && typeof listing.lng === "number" && Number.isFinite(listing.lng))
				.map((listing) => ({
					id: listing.slug,
					slug: listing.slug,
					name: listing.title,
					lng: listing.lng,
					lat: listing.lat,
					priceLabel: listing.priceLabel,
					priceOnRequest: listing.priceOnRequest,
					updatedAt: listing.updatedAt,
				}));
			const openingHomes: OpeningHome[] = (payload.latestHomes ?? []).slice(0, 3).map((home) => ({
				slug: home.slug,
				title: home.title,
				photo: home.photo,
				photoAlt: home.photoAlt,
				photoPosition: home.photoPosition ?? null,
				priceLabel: home.priceLabel,
				updatedLabel: home.updatedLabel,
				lng: home.lng,
				lat: home.lat,
			}));
			const mountOptions: Record<string, unknown> = {
				assetBase,
				locale: payload.locale,
				units: payload.units,
				view: worldViewFor(mountSlug),
				selection: selectionFor(mountSlug),
				opening: "auto",
				pins: realPins,
				openingHomes,
				traffic: currentWorldTraffic(),
				reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
				autoStart: true,
				onEvent: handleWorldEvent,
			};
			if (restoreForMount) mountOptions.restore = restoreForMount;
			const handle = mountFn(container, mountOptions);
			world = handle;
			watchWorldActionLabels();
			// Test/proof helpers and reduced-motion paths can call skipOpening, which snaps the
			// runtime to its own rest pose after the narrow-phone detail framing was applied.
			// Re-frame the selected listing above the half sheet right after that snap.
			if (typeof handle.skipOpening === "function") {
				const rawSkipOpening = handle.skipOpening.bind(handle);
				handle.skipOpening = () => {
					const result = rawSkipOpening();
					if (isNarrowPhone() && currentSlug && phoneTab === "detail" && !compareViewActive()) {
						window.setTimeout(() => {
							if (currentSlug && phoneTab === "detail" && !compareViewActive()) fitNarrowSelectedInHalf();
						}, 0);
					}
					return result;
				};
			}
			(root as unknown as { __atlasWorld?: WorldHandle }).__atlasWorld = handle;
			// ever the same frame as the runtime pins; the page only keeps the compare bus in step.
			try { handle.setFrameHook?.(() => { if (compareOpen && picks.length > 0) updateCompareOverlay(); }); } catch { /* hook optional */ }
			syncWorldPickedPins();
			// `ready` settles on first usable frame or fallback; a rejected runtime-module load
			// rejects `start()` instead, so race both to keep failure/retry reachable.
			const outcome = await Promise.race([
				Promise.resolve(handle.ready).then((state) => ({ state, error: null as unknown })),
				handle.start
					? handle.start().then((state) => ({ state, error: null as unknown })).catch((error: unknown) => ({ state: undefined, error }))
					: Promise.resolve({ state: undefined, error: null as unknown }),
			]);
			if (outcome.error) throw outcome.error;
			const state = outcome.state as WorldState | undefined;
			if (state?.status === "fallback" || state?.status === "contextlost") {
				const reason = state.fallbackReason ?? state.status;
				showWorldError(`${worldFailedText()} · ${reason}`);
				root.classList.remove("is-world-live");
				root.dataset.opening = "fallback";
				setWorldButton(false, openWorldText());
				setFallbackHidden(false);
				worldBusy = false;
				return;
			}
			root.classList.add("is-world-live");
			root.dataset.opening = root.dataset.opening === "starting" ? "started" : root.dataset.opening || "started";
			setWorldButton(true, openWorldText());
			setWorldNote("");
			setFallbackHidden(true);
			// Restore an explicit return/Back camera, or redirect to a selection made while
			// the world was still assembling. A normal opening keeps its own shot untouched.
			if (restoreForMount) syncWorldSelection(currentSlug, { frame: false, restore: restoreForMount });
			else if (currentSlug && framedDuringMount !== currentSlug) {
				// A selection made while assembling is framed once. A selection present at mount is framed
				// by the opening shot; with no shot (reduced motion) the immediate rest pose predates the
				// coordinate frame, so frame it here instead of leaving the default listing pose.
				const opening = world.getOpening?.() as { active?: boolean } | null | undefined;
				if (currentSlug !== mountSlug || !opening?.active) syncWorldSelection(currentSlug, { frame: true });
			}
			liveRestore = null;
			worldBusy = false;
			if (compareViewActive()) enterCompareCamera();
			else if (picks.length >= 2) easeBrowsePicks();
			scheduleCompareOverlay();
			scheduleLeader();
		} catch (error) {
			worldBusy = false;
			root.classList.remove("is-world-live");
			root.dataset.opening = "failed";
			const message = error && typeof error === "object" && "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
			showWorldError(`${worldFailedText()}${message ? ` · ${message}` : ""}`);
			setWorldButton(false, openWorldText());
			setFallbackHidden(false);
			setWorldNote(strings.worldUnavailable ?? "");
		}
	}

	worldButton?.addEventListener("click", () => {
		if (root.classList.contains("is-world-live")) return;
		void mountWorld();
	});
	worldRetry?.addEventListener("click", () => {
		hideWorldError();
		if (world?.retry) {
			worldBusy = true;
			setWorldButton(true, worldLoadingText());
			void world
				.retry()
				.then((state) => {
					worldBusy = false;
					const next = state as WorldState | undefined;
					if (next && (next.status === "fallback" || next.status === "contextlost")) {
						showWorldError(`${worldFailedText()} · ${next.fallbackReason ?? next.status}`);
						root.classList.remove("is-world-live");
						root.dataset.opening = "fallback";
						setWorldButton(false, openWorldText());
						setFallbackHidden(false);
						return;
					}
					root.classList.add("is-world-live");
					root.dataset.opening = "done";
					hideWorldError();
					setFallbackHidden(true);
					setWorldButton(true, openWorldText());
					setWorldNote("");
					if (liveRestore) syncWorldSelection(currentSlug, { frame: false, restore: liveRestore });
					liveRestore = null;
				})
				.catch((error: { message?: string }) => {
					worldBusy = false;
					root.dataset.opening = "failed";
					const message = String(error?.message ?? "");
					showWorldError(`${worldFailedText()}${message ? ` · ${message}` : ""}`);
					setWorldButton(false, openWorldText());
					setFallbackHidden(false);
					setWorldNote(strings.worldUnavailable ?? "");
				});
			return;
		}
		if (world?.destroy) {
			try {
				world.destroy();
			} catch {
				// ignore teardown failure before re-mount
			}
			world = null;
		}
		void mountWorld();
	});

	/* ---------- selection, detail return, history ---------- */
	root.addEventListener("click", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target) return;
		const phoneClose = target.closest<HTMLElement>("[data-explore-phone-close]");
		if (phoneClose) {
			event.preventDefault();
			closeTopSurface();
			return;
		}
		const phoneTabBtn = target.closest<HTMLElement>("button[data-phone-tab]");
		if (phoneTabBtn) {
			event.preventDefault();
			const name = phoneTabBtn.dataset.phoneTab as "browse" | "detail" | "compare" | undefined;
			if (name) {
				if (isNarrowPhone() && sheetSnap === "peek") applySheetSnap("half");
				setPhoneTab(name);
			}
			return;
		}
		const compareAdd = target.closest<HTMLElement>("[data-compare-add]");
		if (compareAdd) {
			event.preventDefault();
			event.stopPropagation();
			const slug = compareAdd.dataset.compareAdd;
			if (slug) togglePick(slug);
			return;
		}
		const compareToggle = target.closest<HTMLElement>("[data-compare-toggle]");
		if (compareToggle) {
			event.preventDefault();
			event.stopPropagation();
			const slug = compareToggle.dataset.compareToggle;
			if (slug) togglePick(slug);
			return;
		}
		const chipRemove = target.closest<HTMLElement>("[data-compare-chip-remove]");
		if (chipRemove) {
			event.preventDefault();
			event.stopPropagation();
			const slug = chipRemove.dataset.compareChipRemove;
			if (slug) applyPicks(picks.filter((entry) => entry !== slug), { push: true });
			return;
		}
		const compareOpenBtn = target.closest<HTMLElement>("[data-compare-open]");
		if (compareOpenBtn) {
			event.preventDefault();
			if (picks.length >= 2) setCompareOpen(true, { opener: compareOpenBtn });
			return;
		}
		const compareCloseBtn = target.closest<HTMLElement>("[data-compare-close]");
		if (compareCloseBtn) {
			event.preventDefault();
			setCompareOpen(false);
			return;
		}
		const compareDiffBtn = target.closest<HTMLElement>("[data-compare-diff]");
		if (compareDiffBtn) {
			event.preventDefault();
			compareDiff = !compareDiff;
			applyCompareDiff();
			return;
		}
		const compareRemoveBtn = target.closest<HTMLElement>("[data-compare-remove]");
		if (compareRemoveBtn) {
			event.preventDefault();
			const slug = compareRemoveBtn.dataset.compareRemove;
			if (slug) applyPicks(picks.filter((entry) => entry !== slug), { push: true });
			return;
		}
		const compareListing = target.closest<HTMLAnchorElement>("[data-compare-open-listing]");
		if (compareListing) {
			event.preventDefault();
			const col = compareListing.closest<HTMLElement>("[data-compare-col]");
			const slug = col?.dataset.compareCol ?? null;
			if (compareOpen) setCompareOpen(false, { restoreFocus: false });
			else if (isPhone() && phoneTab === "compare") setPhoneTab("browse", { restoreCamera: false, skipCameraEnter: true });
			if (slug && payload.homes[slug]) {
				applySelection(slug, { push: true, revealRow: true });
				revealDetail({ focus: false });
			}
			return;
		}
		const comparePin = target.closest<HTMLElement>("[data-compare-pin]");
		if (comparePin) {
			event.preventDefault();
			const slug = comparePin.dataset.comparePin;
			if (compareOpen) setCompareOpen(false, { restoreFocus: false });
			else if (isPhone() && phoneTab === "compare") setPhoneTab("browse", { restoreCamera: false, skipCameraEnter: true });
			if (slug && payload.homes[slug]) {
				applySelection(slug, { push: true, revealRow: true });
				revealDetail({ focus: false });
			}
			return;
		}
		const askBtn = target.closest<HTMLElement>("[data-compare-ask], [data-phone-ask]");
		if (askBtn) {
			event.preventDefault();
			openCompareEnquiry();
			return;
		}
		const enqClose = target.closest<HTMLElement>("[data-compare-enq-close]");
		if (enqClose) {
			event.preventDefault();
			closeCompareEnquiry();
			return;
		}
		if (target.closest("[data-compare-enq]") && target.classList.contains("ce__enq")) {
			closeCompareEnquiry();
			return;
		}
		const phonePrev = target.closest<HTMLElement>("[data-phone-prev]");
		if (phonePrev) {
			event.preventDefault();
			phonePairIndex = Math.max(0, phonePairIndex - 1);
			renderPhoneCompare();
			return;
		}
		const phoneNext = target.closest<HTMLElement>("[data-phone-next]");
		if (phoneNext) {
			event.preventDefault();
			const pages = Math.max(1, Math.ceil(picks.length / 2));
			phonePairIndex = Math.min(pages - 1, phonePairIndex + 1);
			renderPhoneCompare();
			return;
		}
		const railSelect = target.closest<HTMLAnchorElement>("[data-rail-select]");
		if (railSelect) {
			if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			const slug = railSelect.dataset.railSelect;
			if (!slug || !payload.homes[slug]) return;
			event.preventDefault();
			applySelection(slug, { push: true });
			if (isPhone()) setPhoneTab("detail", { skipCameraEnter: true });
			announce(`${payload.homes[slug].title} · ${strings.selectedWord ?? (es ? "Seleccionado" : "Selected")}`);
			return;
		}
		const lightboxOpen = target.closest<HTMLElement>("[data-lightbox-open]");
		if (lightboxOpen) {
			event.preventDefault();
			openLightbox(Number(lightboxOpen.dataset.lightboxOpen), lightboxOpen);
			return;
		}
		const back = target.closest<HTMLAnchorElement>("[data-detail-back]");
		if (back) {
			if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			const previous = currentSlug;
			applySelection(null, { push: true });
			announce(es ? "Listados" : "Listings");
			// Put the visitor back on the row they came from.
			const row = previous ? qa("[data-explore-row]").find((card) => card.dataset.slug === previous) : null;
			row?.scrollIntoView({ block: "nearest" });
			return;
		}
		const detail = target.closest<HTMLAnchorElement>("[data-detail-link]");
		if (detail) {
			captureCamera();
			savePose();
			const returnHref = `${location.pathname}${location.search}`;
			writeStorage(RETURN_KEY, {
				href: returnHref,
				pose,
				slug: currentSlug,
				savedAt: Date.now(),
			});
			pushHistoryState(currentSlug);
			return;
		}
		const pick = target.closest<HTMLElement>("[data-home-town-pick]");
		if (pick) {
			if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			// A modelled town is picked in place: the miniature keeps its camera and the
			// panel returns to the town. Towns without shipped geometry stay ordinary links.
			if (world) {
				if (currentSlug) applySelection(null, { push: true });
				else world.setView?.("city", { frameSelection: false });
			} else if (!worldBusy) {
				void mountWorld();
			}
			const name = pick.querySelector(".ca-townpick__name")?.textContent?.trim();
			if (name) announce(`${name} · ${es ? "miniatura" : "miniature"}`);
			return;
		}
		const select = target.closest<HTMLAnchorElement>("[data-select-slug]");
		if (!select) return;
		if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		const slug = select.dataset.selectSlug;
		if (!slug || !payload.homes[slug]) return;
		event.preventDefault();
		applySelection(slug, { push: true });
		announce(`${payload.homes[slug].title} · ${strings.selectedWord ?? (es ? "Seleccionado" : "Selected")}`);
	});

	function historyFiltersMatch(url: URL): boolean {
		const current = new URL(location.href);
		const keys = ["town", "city", "neighbourhood", "hood", "type", "state", "beds", "sort", "page", "units", "locale"];
		const canonical = new URLSearchParams();
		for (const key of keys) {
			const value = url.searchParams.get(key);
			if (value !== null && value !== "") canonical.append(key, value);
		}
		const compare = new URLSearchParams();
		for (const key of keys) {
			const value = current.searchParams.get(key);
			if (value !== null && value !== "") compare.append(key, value);
		}
		return canonical.toString() === compare.toString() && url.pathname === current.pathname;
	}
	window.addEventListener("popstate", () => {
		const url = new URL(location.href);
		const popPath = url.pathname.replace(/\/+$/, "") || "/";
		if (!/^\/(es\/)?explore$/.test(popPath) && popPath !== "/" && popPath !== "/es") return;
		if (!historyFiltersMatch(url)) {
			// A history entry with different filters needs its own SSR view; re-render honestly.
			location.reload();
			return;
		}
		const params = url.searchParams;
		const slug = params.get("dev") ?? params.get("property");
		const valid = slug && payload.homes[slug] ? slug : null;
		const state = history.state as { atlasExplore?: { pose?: unknown; key?: string; picks?: string[]; compareOpen?: boolean } } | null;
		const stored = readStorage<Record<string, Pose>>(POSE_KEY, {})[urlKey()] ?? null;
		const restored = isCamera(state?.atlasExplore?.pose) && state?.atlasExplore?.key === urlKey()
			? state.atlasExplore.pose
			: isCamera(stored)
				? stored
				: null;
		liveRestore = restored;
		applySelection(valid, { fromPop: true, restore: restored });
		const requested = (params.get("compare") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
		const nextPicks: string[] = [];
		for (const entry of requested) if (payload.compareHomes[entry] && !nextPicks.includes(entry) && nextPicks.length < 4) nextPicks.push(entry);
		const openState = typeof state?.atlasExplore?.compareOpen === "boolean" ? state.atlasExplore.compareOpen : compareOpen;
		applyPicks(nextPicks, { fromPop: true, keepCamera: true });
		if (isPhone()) {
			if (openState && nextPicks.length >= 2) setPhoneTab("compare");
			else if (phoneTab === "compare") setPhoneTab(valid ? "detail" : "browse", { restoreCamera: false, skipCameraEnter: true });
		} else if (openState && nextPicks.length >= 2 && !compareOpen) setCompareOpen(true, { restoreFocus: false });
		else if (!openState && compareOpen) setCompareOpen(false, { restoreFocus: false });
	});

	// Keep the canvas-sized view in step with rotation/resize without replaying the opening.
	let resizeFrame = 0;
	window.addEventListener("resize", () => {
		scheduleLeader();
		if (resizeFrame) return;
		resizeFrame = window.requestAnimationFrame(() => {
			resizeFrame = 0;
			syncPhoneChrome();
			try { world?.resize?.(); } catch { /* renderer owns resize */ }
			scheduleCompareOverlay();
		});
	});
	window.addEventListener("orientationchange", () => {
		try { world?.resize?.(); } catch { /* renderer owns resize */ }
	});
	document.addEventListener("visibilitychange", () => {
		root.dataset.tabHidden = document.hidden ? "true" : "false";
		logEvent("page-visibility", { hidden: document.hidden });
	});

	// Rail controls, hover highlight, phone swipe, keyboard and Escape.
	root.addEventListener("change", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target) return;
		if (target.matches("[data-rail-sort]")) {
			sortRail((target as HTMLSelectElement).value);
			return;
		}
		if (target.matches("[data-rail-town]")) {
			const citySlug = (target as HTMLSelectElement).value;
			const url = new URL(location.href);
			url.searchParams.delete("town");
			url.searchParams.delete("neighbourhood");
			url.searchParams.delete("hood");
			url.searchParams.delete("dev");
			url.searchParams.delete("property");
			url.searchParams.delete("selected");
			url.searchParams.delete("page");
			url.searchParams.set("city", citySlug);
			if (picks.length) url.searchParams.set("compare", picks.join(","));
			else url.searchParams.delete("compare");
			let path = url.pathname.replace(/\/+$/, "");
			if (!/\/explore$/.test(path)) path = `${path === "/es" ? "/es" : ""}/explore`;
			location.href = `${path}?${url.searchParams.toString()}`;
		}
	});
	root.addEventListener("click", (event) => {
		const target = event.target as HTMLElement | null;
		const inview = target?.closest<HTMLElement>("[data-rail-inview]");
		if (!inview) return;
		event.preventDefault();
		const next = inview.getAttribute("aria-pressed") !== "true";
		inview.setAttribute("aria-pressed", next ? "true" : "false");
		inview.classList.toggle("is-off", !next);
	});
	root.addEventListener("pointerover", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target) return;
		const row = target.closest<HTMLElement>("[data-rail-row]");
		const slug = row?.dataset.slug ?? target.closest<HTMLElement>("[data-compare-pin], .aw4-pin[data-slug]")?.dataset.slug ?? null;
		if (!slug) return;
		for (const pin of [...qa("[data-compare-pins] .pin"), ...root.querySelectorAll<HTMLElement>(".aw4-pin[data-slug]")]) {
			if (pin.dataset.slug !== slug) continue;
			const native = pin.classList.contains("aw4-pin");
			if (native && (pin.style.visibility === "hidden" || Number(pin.style.opacity || "1") <= 0.01)) continue;
			pin.classList.add("is-hot");
		}
		const railRow = q(`[data-rail-row][data-slug="${CSS.escape(slug)}"]`);
		if (railRow) railRow.classList.add("is-hover-pin");
	});
	root.addEventListener("pointerout", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target) return;
		const related = (event as PointerEvent).relatedTarget as HTMLElement | null;
		if (related && target.closest?.("[data-rail-row], [data-compare-pin], .aw4-pin[data-slug]")?.contains(related)) return;
		for (const pin of [...qa("[data-compare-pins] .pin"), ...root.querySelectorAll<HTMLElement>(".aw4-pin[data-slug]")]) pin.classList.remove("is-hot");
		for (const row of qa("[data-rail-row].is-hover-pin")) row.classList.remove("is-hover-pin");
	});
	// Phone pair pager swipe.
	let swipeStart: { x: number; y: number } | null = null;
	root.addEventListener("pointerdown", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target || target.closest("button")) return;
		if (!target.closest("[data-phone-cmp]")) return;
		swipeStart = { x: event.clientX, y: event.clientY };
	});
	root.addEventListener("pointerup", (event) => {
		if (!swipeStart) return;
		const dx = event.clientX - swipeStart.x;
		const dy = event.clientY - swipeStart.y;
		swipeStart = null;
		if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
		const pages = Math.max(1, Math.ceil(picks.length / 2));
		phonePairIndex = Math.max(0, Math.min(pages - 1, phonePairIndex + (dx < 0 ? 1 : -1)));
		renderPhoneCompare();
	});
	root.addEventListener("pointercancel", () => { swipeStart = null; });
	root.addEventListener("keydown", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target) return;
		if ((event.key === "Enter" || event.key === " ") && target.matches("[data-compare-chip-remove]")) {
			event.preventDefault();
			const slug = target.dataset.compareChipRemove;
			if (slug) applyPicks(picks.filter((entry) => entry !== slug), { push: true });
		}
	});
	/** Close the topmost phone/desktop surface. Esc and the visible phone close button share
	 *  this one path: enquiry composer first, then compare, then selection, then the phone sheet. */
	function closeTopSurface(): boolean {
		const enq = q("[data-compare-enq]");
		if (enq && !enq.hidden) {
			closeCompareEnquiry();
			return true;
		}
		if (compareOpen || (isPhone() && phoneTab === "compare")) {
			if (compareOpen) setCompareOpen(false);
			else setPhoneTab(currentSlug ? "detail" : "browse");
			return true;
		}
		if (currentSlug) {
			applySelection(null, { push: true });
			if (isNarrowPhone()) applySheetSnap("peek", { announce: true });
			return true;
		}
		if (isPhone() && !sheetCollapsed) {
			if (isNarrowPhone()) applySheetSnap("peek", { announce: true });
			else setSheetCollapsed(true, { announce: true });
			return true;
		}
		return false;
	}
	document.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		if (closeTopSurface()) event.preventDefault();
	});

	fitPhotoRatios();
	sideEl?.addEventListener("scroll", scheduleLeader, { passive: true });
	window.addEventListener("scroll", scheduleLeader, { passive: true });
	// Initial history state + marker/payload consistency.
	liveRestore = explicitReturnPose();
	pose = liveRestore;
	initSheet();
	initSide();
	syncPhoneChrome();
	syncCompareUI();
	applySelection(currentSlug, { fromPop: true });
	syncCompareUI();
	pushHistoryState(currentSlug);
	root.dataset.tabHidden = document.hidden ? "true" : "false";
	// Reduced-motion preference can change while the page is open: settle any running shot.
	window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", (event) => {
		if (event.matches && world) {
			try { world.skipOpening?.(); } catch { /* renderer owns opening */ }
		}
	});
	// If the browser restored a bfcache document after returning from a detail page, keep the
	// live pose and selection state intact.
	window.addEventListener("pageshow", (event) => {
		if (event.persisted) {
			const state = history.state as { atlasExplore?: { pose?: unknown; slug?: string | null } } | null;
			captureCamera();
			if (isCamera(state?.atlasExplore?.pose)) {
				pose = state.atlasExplore.pose;
				savePose();
				syncWorldSelection(currentSlug, { frame: false, restore: pose });
			}
		}
	});

	// World-first: a modelled town opens on the miniature without a press. The still plate
	// stays the LCP because the module import waits for idle; reduced motion still mounts and
	// the renderer drops the opening. Save-data and towns without shipped geometry keep the
	// still and the explicit control.
	function scheduleWorldAutoMount() {
		if (!worldMount || !payload.worldModelled) return;
		if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
		if (!hasWebGL()) {
			// The still plate promised an automatic open; this browser cannot do it, so say so
			// at first paint instead of leaving the promise standing. The control stays usable:
			// pressing it shows the same explanation in the stage error line.
			root.dataset.autoWorld = "unavailable";
			setWorldNote(strings.worldUnavailable ?? "");
			setWorldButton(false, strings.worldWebgl ?? (es ? "Este navegador no tiene WebGL activo." : "This browser has no active WebGL."));
			return;
		}
		root.dataset.autoWorld = "pending";
		const start = () => {
			if (world || worldBusy || root.dataset.autoWorld === "started") return;
			root.dataset.autoWorld = "started";
			void mountWorld();
		};
		const idle = (window as Window & { requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number }).requestIdleCallback;
		if (typeof idle === "function") idle(start, { timeout: 1600 });
		else window.setTimeout(start, 900);
	}
	scheduleWorldAutoMount();
}
