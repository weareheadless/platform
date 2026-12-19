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
	noCoords: boolean;
	noCoordsLabel: string;
	precisionLabel: string;
	noVerifiedRooftop: boolean;
	areaLabel: string;
	coordinates: string | null;
	lat: number | null;
	lng: number | null;
	neighbourhood: string | null;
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
	worldListings: { slug: string; title: string; lat: number | null; lng: number | null; neighbourhood: string | null; hoodKey: string | null; state: string; priceLabel: string }[];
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
};
type WorldState = { status?: string; fallbackReason?: string | null; opening?: unknown };
type WorldEvent = { type: string; [key: string]: unknown };
type WorldPin = { id: string; slug: string; name: string; lng: number; lat: number };
type WorldHandle = {
	ready?: Promise<WorldState | unknown>;
	start?: () => Promise<unknown>;
	update?: (patch: Record<string, unknown>) => unknown;
	select?: (selection: WorldSelection | null, opts?: { frame?: boolean; immediate?: boolean }) => unknown;
	setView?: (view: string, opts?: { frameSelection?: boolean; immediate?: boolean }) => unknown;
	getCamera?: () => WorldCamera | null;
	projectGround?: (x: number, z: number, y?: number) => { x: number; y: number; behind: boolean } | null;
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
	let world: WorldHandle | null = null;
	let worldModule: Record<string, unknown> | null = null;
	let worldBusy = false;
	// Slug whose listing frame was already requested while the world was still assembling.
	// One selection must produce one opening redirect, so mountWorld must not re-frame it.
	let framedDuringMount: string | null = null;
	let pose: Pose | null = null;
	let liveRestore: Pose | null = null;
	let liveStatusTimer = 0;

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
			history.replaceState({ ...(history.state ?? {}), atlasExplore: { slug, pose, key: urlKey() } }, "", location.href);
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

	/* ---------- responsive phone sheet (progressive disclosure) ---------- */
	let sheetCollapsed = false;
	function setSheetCollapsed(collapsed: boolean, options: { announce?: boolean } = {}) {
		if (!sheetToggle || !sheetBody) return;
		sheetCollapsed = collapsed;
		sheetBody.hidden = collapsed;
		sheetToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
		root.dataset.sheet = collapsed ? "closed" : "open";
		if (sheetLabel) sheetLabel.textContent = collapsed ? sheetText.show : sheetText.hide;
		writeStorage(SHEET_KEY, collapsed);
		if (options.announce) announce(collapsed ? (es ? "Panel oculto" : "Panel hidden") : (es ? "Panel mostrado" : "Panel shown"));
	}
	function initSheet() {
		if (!sheetToggle || !sheetBody) return;
		sheetToggle.hidden = false;
		root.classList.add("is-sheet-ready");
		sheetToggle.addEventListener("click", () => setSheetCollapsed(!sheetCollapsed, { announce: true }));
		setSheetCollapsed(readStorage<boolean>(SHEET_KEY, false) === true);
	}
	/* ---------- desktop side panel: collapse so the world can take the whole width ---------- */
	const sideToggle = q<HTMLButtonElement>("[data-explore-side-toggle]");
	const sideLabel = q("[data-side-toggle-label]");
	function setSideCollapsed(collapsed: boolean, options: { announce?: boolean } = {}) {
		if (!sideToggle) return;
		scheduleLeader();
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
		const home = slug ? payload.homes[slug] : null;
		sheetSummary.textContent = home
			? `${home.title} · ${home.priceDisplay}`
			: es ? `${rowsCount()} de ${viewTotal()} listados` : `${rowsCount()} of ${viewTotal()} listings`;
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
			return new Intl.NumberFormat(es ? "es-MX" : "en-US", { style: "currency", currency: target, currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }).format(amount);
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
		return `${url.pathname}${url.search}`;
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
			${home.noCoords ? `<p class="ce__subject-note ce__warn ca-mono" data-subject-nocoords>${esc(home.noCoordsLabel)}</p>` : ""}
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
			const cx = (band.left + band.right) / 2;
			const cy = (band.top + band.bottom) / 2;
			let dx = px - cx;
			let dy = py - cy;
			if (info.behind) {
				dx = -dx;
				dy = -dy;
			}
			if (Math.abs(dx) < 1 && Math.abs(dy) < 1) dy = 1;
			const halfW = (band.right - band.left) / 2 - 34;
			const halfH = (band.bottom - band.top) / 2 - 30;
			const k = Math.min(halfW / Math.max(Math.abs(dx), 0.001), halfH / Math.max(Math.abs(dy), 0.001));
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
			if (sheetCollapsed || !subject || !header || !header.width) {
				hideLeader("off");
				return;
			}
			const sr = subject.getBoundingClientRect();
			// Land a little towards the middle of the sheet so the trace always has a rise and a drop.
			const mid = (sr.left + sr.right) / 2;
			const lit = unit * 2;
			const tx = Math.max(sr.left + lit + unit, Math.min(sr.right - lit - unit, px + (px < mid ? 8 : -8) * unit));
			ax = half(tx) - rootRect.left;
			ay = Math.round(sr.top) + 0.5 - rootRect.top;
			span = [ax - lit, ax + lit];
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

	function applySelection(slug: string | null, options: { push?: boolean; fromPop?: boolean; restore?: Pose | null } = {}) {
		const valid = slug && payload.homes[slug] ? slug : null;
		const changed = valid !== currentSlug;
		if (changed && !options.fromPop && !options.push) {
			// no-op
		}
		currentSlug = valid;
		const ctx = activeContext(valid);
		root.dataset.selected = valid ?? "";
		root.dataset.depth = ctx.depth;
		if (subjectBodyEl) subjectBodyEl.innerHTML = subjectHtml(ctx);
		const compare = compareRowsHtml(ctx);
		if (compareRowsEl) compareRowsEl.innerHTML = compare.rows;
		if (notesEl) notesEl.innerHTML = compare.notes.map((note) => `<p>${esc(note)}</p>`).join("");
		if (geoActiveEl) geoActiveEl.innerHTML = geoActiveHtml(ctx);
		if (crumbsEl) crumbsEl.innerHTML = crumbsHtml(ctx);
		updateMarker(valid);
		// Level 3: the listing's full detail replaces the listings list in the side panel.
		const detail = valid ? payload.details[valid] ?? null : null;
		if (detailEl) {
			detailEl.innerHTML = detail ? renderListingDetail(detail, payload.detailStrings) : "";
			fitPhotoRatios();
			detailEl.hidden = !detail;
		}
		if (browserEl) browserEl.hidden = Boolean(detail);
		if (!detail) hideLeader("off");
		scheduleLeader();
		for (const card of qa("[data-explore-row]")) {
			const selected = card.dataset.slug === valid;
			card.classList.toggle("is-selected", selected);
			if (selected) card.setAttribute("aria-current", "true");
			else card.removeAttribute("aria-current");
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
			history.pushState({ atlasExplore: { slug: valid, pose, key: desired } }, "", desired);
		} else if (!options.fromPop) {
			pushHistoryState(valid);
		}
		if (world && (changed || options.restore)) {
			syncWorldSelection(valid, { frame: changed && !options.fromPop, restore: options.restore ?? null });
		}
		if (options.restore) {
			pose = options.restore;
			liveRestore = options.restore;
			savePose();
			pushHistoryState(valid);
		}
		updateSheetSummary(valid);
		if (changed && !options.fromPop) {
			// Reveal the selected subject's detail instead of leaving it behind a collapsed panel.
			if (valid) revealDetail({ focus: false });
			if (sheetCollapsed) setSheetCollapsed(false);
			// Keep the selected subject visible on small screens without jumping the whole page.
			if (window.matchMedia("(max-width: 1023px)").matches && subjectEl) subjectEl.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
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
			root.dataset.worldDegraded = event.type === "ready" && event.degraded ? "true" : root.dataset.worldDegraded || "false";
			hideWorldError();
			setWorldButton(true, openWorldText());
			setFallbackHidden(true);
		} else if (event.type === "opening-start") {
			root.dataset.opening = "running";
			root.classList.add("is-opening");
		} else if (event.type === "opening-end") {
			root.dataset.opening = "done";
			root.classList.remove("is-opening");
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
				if (slug !== currentSlug) applySelection(slug, { push: true });
				revealDetail({ focus: false });
				announce(`${payload.homes[slug].title} · ${strings.selectedWord ?? (es ? "Seleccionado" : "Selected")}`);
			}
		} else if (event.type === "pinopen") {
			// The popup's "View data" link: open that listing's data in the panel (no page jump).
			const slug = typeof event.slug === "string" ? event.slug : currentSlug;
			if (slug && payload.homes[slug]) {
				if (slug !== currentSlug) applySelection(slug, { push: true });
				revealDetail({ focus: true });
			}
		} else if (event.type === "selectionchange" && event.source !== "api") {
			const next = (event.selection as WorldSelection | null)?.slug ?? (event.selection as WorldSelection | null)?.id ?? null;
			if (next && payload.homes[next] && next !== currentSlug) applySelection(next, { push: true });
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
				.filter((listing): listing is typeof listing & { lat: number; lng: number } => typeof listing.lat === "number" && Number.isFinite(listing.lat) && typeof listing.lng === "number" && Number.isFinite(listing.lng))
				.map((listing) => ({ id: listing.slug, slug: listing.slug, name: listing.title, lng: listing.lng, lat: listing.lat }));
			const mountOptions: Record<string, unknown> = {
				assetBase,
				locale: payload.locale,
				units: payload.units,
				view: worldViewFor(mountSlug),
				selection: selectionFor(mountSlug),
				opening: "auto",
				pins: realPins,
				reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
				autoStart: true,
				onEvent: handleWorldEvent,
			};
			if (restoreForMount) mountOptions.restore = restoreForMount;
			const handle = mountFn(container, mountOptions);
			world = handle;
			(root as unknown as { __atlasWorld?: WorldHandle }).__atlasWorld = handle;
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
		if (!url.pathname.replace(/\/+$/, "").match(/\/explore$/)) return;
		if (!historyFiltersMatch(url)) {
			// A history entry with different filters needs its own SSR view; re-render honestly.
			location.reload();
			return;
		}
		const params = url.searchParams;
		const slug = params.get("dev") ?? params.get("property");
		const valid = slug && payload.homes[slug] ? slug : null;
		const state = history.state as { atlasExplore?: { pose?: unknown; key?: string } } | null;
		const stored = readStorage<Record<string, Pose>>(POSE_KEY, {})[urlKey()] ?? null;
		const restored = isCamera(state?.atlasExplore?.pose) && state?.atlasExplore?.key === urlKey()
			? state.atlasExplore.pose
			: isCamera(stored)
				? stored
				: null;
		liveRestore = restored;
		applySelection(valid, { fromPop: true, restore: restored });
	});

	// Keep the canvas-sized view in step with rotation/resize without replaying the opening.
	let resizeFrame = 0;
	window.addEventListener("resize", () => {
		scheduleLeader();
		if (resizeFrame) return;
		resizeFrame = window.requestAnimationFrame(() => {
			resizeFrame = 0;
			try { world?.resize?.(); } catch { /* renderer owns resize */ }
		});
	});
	window.addEventListener("orientationchange", () => {
		try { world?.resize?.(); } catch { /* renderer owns resize */ }
	});
	document.addEventListener("visibilitychange", () => {
		root.dataset.tabHidden = document.hidden ? "true" : "false";
		logEvent("page-visibility", { hidden: document.hidden });
	});

	fitPhotoRatios();
	sideEl?.addEventListener("scroll", scheduleLeader, { passive: true });
	window.addEventListener("scroll", scheduleLeader, { passive: true });
	// Initial history state + marker/payload consistency.
	liveRestore = explicitReturnPose();
	pose = liveRestore;
	initSheet();
	initSide();
	applySelection(currentSlug, { fromPop: true });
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
