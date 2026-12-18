/**
 * The city workspace's controller.
 *
 * The page arrives server-rendered and complete: every home, every price, the place and the
 * market. JavaScript does one thing — it lets a reader move the scope, the selection, the
 * record and the camera without a page load. A link still works on its own, so the page is
 * usable without any of this.
 *
 * The camera has one owner: this controller decides when the map moves and the map module
 * performs it. Passive re-renders never move the map. A manual gesture cancels following, and
 * a later passive update cannot pull the reader back.
 */
import {
	bootState,
	categoryCounts,
	closeHome,
	closePoi,
	goCity,
	homeLabels,
	labelPois,
	markManual,
	metresBetween,
	poisInBounds,
	rankPois,
	resumeFollowing,
	scopeOf,
	selectHome,
	selectHood,
	selectPoi,
	setCategories,
	urlFor,
	type PoiPoint,
	type Scope,
	type WorkspaceState,
} from "./workspace-state";
import { formatDistance, formatNumber, poiCategorySingular } from "./model";
import {
	JOURNEY_SETTLE,
	clampProgress,
	flightBow,
	flightPins,
	flightPose,
	groundMetres,
	indexOfSlug,
	journeyBearing,
	journeyIndex,
	journeyPins,
	journeyPose,
	planFlight,
	propagate,
	spatialTour,
	smoothstep,
	wrapDegrees,
	wheelTravel,
	type JourneyFlight,
	type JourneyFraming,
	type JourneyPath,
	type JourneyPose,
} from "./journey";

type NearbyRow = { label: string; name: string | null; category: string; distance: string };
type Card = {
	slug: string;
	name: string;
	hood: string | null;
	hoodKey: string | null;
	town: string;
	price: string;
	priceAmount: number | null;
	priceCurrency: string | null;
	state: string;
	stateNote: string;
	lng: number | null;
	lat: number | null;
	href: string;
	developer: string | null;
	perSqm: string | null;
	secondary: string | null;
	facts: { label: string; value: string }[];
	nearby: NearbyRow[];
	photo: string | null;
};
type HoodPayload = {
	key: string;
	label: string;
	count: number;
	mapped: number;
	priced: number;
	centroid: [number, number] | null;
	bounds: [[number, number], [number, number]] | null;
	range: { min: number; max: number; currency: string; n: number } | null;
	rangeLabel: string | null;
	rangeNote: string | null;
};
type Bootstrap = {
	locale: "en" | "es";
	city: string;
	hood: string | null;
	homeHref: string;
	selected: string | null;
	cards: Card[];
	hoods: HoodPayload[];
	bounds: [[number, number], [number, number]] | null;
	center: [number, number] | null;
	frameNote: string;
	poiUrl: string | null;
	poiAttribution: string | null;
	poiAsOf: string | null;
	cardsScope: "city" | "hood";
	strings: {
		nearby: string;
		noNearby: string;
		nearbyLimit: string;
		straightLine: string;
		statusUnknown: string;
		noHood: string;
		noPin: string;
		locationPrecision: string;
		aroundNote: string;
		openListing: string;
		compare: string;
		compareAdd: string;
		compareRemove: string;
		compareFull: string;
		compareEmpty: string;
		close: string;
		homes: string;
		overview: string;
		recenter: string;
		area: string;
		areaNote: string;
		areaRange: string;
		areaNoRange: string;
		areaMapped: string;
		areaAll: string;
		places: string;
		placesLoading: string;
		placesUnavailable: string;
		placesNone: string;
		placesShown: string;
		placesAll: string;
		placesLabelled: string;
		placesMore: string;
		categoryAll: string;
		clearCategories: string;
		showOnMap: string;
		poiHours: string;
		poiAccess: string;
		poiClose: string;
		backCity: string;
		backArea: string;
		openArea: string;
		mapDelay: string;
		retry: string;
		distanceArea: string;
		distanceHome: string;
		priced: string;
		source: string;
		chooseHood: string;
		openRead: string;
		previewClose: string;
	};
};

const COORDS = (card: Card) =>
	card.lng === null || card.lat === null ? null : `${Math.abs(card.lat).toFixed(3)}°N · ${Math.abs(card.lng).toFixed(3)}°W`;

const MAP_POI_LIMIT = 40;
const LIST_PAGE = 20;
// The plan's starting limits, then the review's: a few facts, not inventory. Five prices and
// five place labels at area scale; six and six around a home.
const LABELS_AREA = 5;
const LABELS_HOME = 6;
const POI_LABELS_AREA = 5;
const POI_LABELS_HOME = 6;

export function initWorkspace() {
	const root = document.querySelector<HTMLElement>("[data-workspace]");
	const raw = document.querySelector("[data-workspace-data]")?.textContent;
	if (!root || !raw) return;
	let data: Bootstrap;
	try {
		data = JSON.parse(raw);
	} catch {
		return;
	}
	const cards = new Map(data.cards.map((card) => [card.slug, card]));
	const cardList = data.cards;
	const hoods = new Map(data.hoods.map((hood) => [hood.key, hood]));
	const map = root.querySelector<HTMLElement>("[data-map]");
	const stage = root.querySelector<HTMLElement>("[data-stage]");
	const rail = root.querySelector<HTMLElement>(".cw__rail");
	const context = root.querySelector<HTMLElement>("[data-context]");
	const rows = [...root.querySelectorAll<HTMLElement>("[data-row]")];
	const live = root.querySelector<HTMLElement>("[data-live]");
	const phone = () => matchMedia("(max-width: 1023px)").matches;
	const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
	const es = data.locale === "es";
	const cityName = root.querySelector<HTMLElement>(".cw__city")?.textContent?.trim() || data.city;

	const index = {
		city: data.city,
		hoods: data.hoods.map((hood) => hood.key),
		homes: data.cards.map((card) => card.slug),
		homeHood: Object.fromEntries(data.cards.map((card) => [card.slug, card.hoodKey])),
	};
	const bootScope = root.dataset.bootScope as Scope | undefined;
	// A city opens on its own overview; only a URL that names a home opens one. The old
	// "opening home" picked a listing for the visitor, which is exactly what the living atlas
	// must not do.
	const bootHome = bootScope === "neighbourhood" ? null : root.dataset.dev || (bootScope === "home" ? data.selected : null) || null;
	const readingPositions = new Map<string, number>();
	let state: WorkspaceState = bootState(
		data.city,
		data.hood && hoods.has(data.hood) ? data.hood : null,
		bootHome,
		bootScope,
	);

	// A city change replaces the rail, the record and the URL, then mounts again. Everything a
	// mount adds outside the DOM it owns must be removed first, or the second city would answer
	// one click twice. The map is the exception: it is the same instance for the whole visit.
	(window as any).__atlasWorkspace?.();
	const cleanups: (() => void)[] = [];
	const on = (target: any, type: string, listener: any, options?: any) => {
		if (!target?.addEventListener) return;
		target.addEventListener(type, listener, options);
		cleanups.push(() => target.removeEventListener(type, listener, options));
	};
	let disposed = false;
	let stageObserver: ResizeObserver | null = null;

	// Optional presentation adapter hooks (the focus experiment registers these on the root).
	// Without hooks every existing default path below is unchanged.
	type ViewHooks = {
		measure?: (context: any) => { padding: { top: number; right: number; bottom: number; left: number }; collapsed?: boolean } | null;
		duration?: (kind: "city" | "hood", base: number) => number;
		flightMs?: (base: number) => number;
		flightRedirect?: boolean;
		paddingApplied?: (info: { moving: boolean; padding: { top: number; right: number; bottom: number; left: number } }) => void;
	};
	const viewHooks = () => (root as any).__atlasViewHooks as ViewHooks | undefined;

	root.classList.add("is-enhanced");

	/* ---------- the map ---------- */

	// Whether the map can be commanded for this mount, not for the element: a city change
	// mounts a new controller on a map that is already running.
	let mapReady = false;
	let safePad = { top: 56, right: 72, bottom: 64, left: 72 };

	/**
	 * The ground the floating surfaces leave free. The map is the page now: the trail is a thin
	 * strip at the top, the scope dock sits over the lower left and the reading surface over the
	 * right only when it is explicitly open. Measured from the live rectangles, never guessed.
	 */
	let lastPad = "";
	const measure = () => {
		if (disposed || !stage) return null;
		const stageRect = stage.getBoundingClientRect();
		// MapLibre's padding is measured against the map canvas, not the stage wrapper (which
		// is taller and starts above it): a stage-based bottom cap left the safe band at the
		// height of the old height reservation.
		const surface = map?.getBoundingClientRect() ?? stageRect;
		const hooks = viewHooks();
		const hooked = hooks?.measure?.({ root, map, stage, phone: phone(), state, card: state.home ? cards.get(state.home) ?? null : null, hood: state.hood ? hoods.get(state.hood) ?? null : null });
		let pad: { top: number; right: number; bottom: number; left: number };
		if (hooked?.padding) {
			pad = {
				top: Math.round(hooked.padding.top),
				right: Math.round(hooked.padding.right),
				bottom: Math.round(hooked.padding.bottom),
				left: Math.round(hooked.padding.left),
			};
		} else if (phone()) {
			// Reserve the sheet by its top edge against the map, not by its height: the sheet
			// extends below the map and grows downward with the record, so a height-based
			// reservation collapsed the free band to a strip at the header and pushed the
			// selected home (and its lantern) against the top edge. The band above the sheet is
			// what the home and the card's anchor need; the card itself docks to the sheet.
			const reading = context?.classList.contains("is-open") ? context.getBoundingClientRect() : null;
			const inset = reading ? Math.max(0, surface.bottom - reading.top) : 0;
			const free = 96;
			pad = {
				top: 62,
				right: 10,
				bottom: Math.min(surface.height - 62 - free, Math.max(20, inset + 10)),
				left: 10,
			};
			root.style.setProperty("--cw-safe-left", "10px");
			root.style.setProperty("--cw-safe-right", "10px");
			root.style.setProperty("--cw-band-lift", "0px");
		} else {
			const open = Boolean(context?.classList.contains("is-open"));
			const right = open && context ? context.offsetWidth + 18 : 18;
			pad = { top: 76, right, bottom: 26, left: 18 };
			root.style.setProperty("--cw-safe-left", "18px");
			root.style.setProperty("--cw-safe-right", `${right}px`);
			root.style.setProperty("--cw-band-lift", "0px");
		}
		pad = {
			top: Math.round(pad.top),
			right: Math.round(pad.right),
			bottom: Math.round(pad.bottom),
			left: Math.round(pad.left),
		};
		safePad = pad;
		// A padding write is a camera jump in MapLibre, and a jump cancels a frame in flight.
		// The surfaces do not move on a city change, so only a real change is sent — and never
		// a value the map already holds.
		const key = `${pad.top}:${pad.right}:${pad.bottom}:${pad.left}`;
		const rawMap = (window as any).__atlasMap?.raw;
		const current = rawMap?.getPadding?.() ?? null;
		const currentKey = current ? `${Math.round(current.top)}:${Math.round(current.right)}:${Math.round(current.bottom)}:${Math.round(current.left)}` : "";
		const moving = Boolean(journeyFrame || flight || map?.classList.contains("is-moving") || rawMap?.isMoving?.());
		if (key !== lastPad) {
			lastPad = key;
			if (key !== currentKey) {
				map?.dispatchEvent(new CustomEvent("atlas:workspace-padding", { detail: { padding: pad } }));
				hooks?.paddingApplied?.({ moving, padding: pad });
			} else {
				hooks?.paddingApplied?.({ moving, padding: pad });
			}
		}
		return pad;
	};
	let measureFrame = 0;
	const scheduleMeasure = () => {
		if (measureFrame) return;
		measureFrame = requestAnimationFrame(() => {
			measureFrame = 0;
			measure();
		});
	};
	on(window, "resize", scheduleMeasure);
	if (typeof ResizeObserver !== "undefined" && stage) {
		stageObserver = new ResizeObserver(scheduleMeasure);
		stageObserver.observe(stage);
		// The reading sheet opens, closes and docks the card after the page's first measure;
		// its top edge is the phone's safe-area boundary, so a change must move the padding.
		if (context) stageObserver.observe(context);
	}

	const cameraHome = (card: Card, duration = 850) => ({
		center: [card.lng, card.lat] as [number, number],
		zoom: phone() ? 15.9 : 16.4,
		pitch: phone() ? 52 : 56,
		bearing: 0,
		duration: reduced() ? 0 : duration,
	});
	const cameraDuration = (ms: number) => (reduced() ? 0 : ms);

	const durationFor = (kind: "city" | "hood", base: number) => cameraDuration(viewHooks()?.duration?.(kind, base) ?? base);
	const frameCity = () => {
		// The city landing is the volumetric overview: the built core fits the frame at the
		// scale where the extruded blocks read, not the flat bounds fit that used to end the
		// descent just below the volumes. It is still a city view: no area or home is chosen.
		if (data.center) {
			map?.dispatchEvent(
				new CustomEvent("atlas:workspace-frame", {
					detail: {
						// Recenter and reduced motion share the shot's close, town-centred finish.
						center: data.center,
						zoom: phone() ? 15.05 : 15.35,
						pitch: phone() ? 52 : 56,
						duration: durationFor("city", 900),
						explicit: true,
						revision: state.revision,
					},
					bubbles: false,
				}),
			);
			return;
		}
		map?.dispatchEvent(
			new CustomEvent("atlas:workspace-frame", {
				detail: data.bounds
					? { bounds: data.bounds, maxZoom: 14.6, pitch: phone() ? 50 : 54, duration: durationFor("city", 900), explicit: true, revision: state.revision }
					: { center: data.center, zoom: 14.6, pitch: phone() ? 50 : 54, duration: durationFor("city", 900), explicit: true, revision: state.revision },
				bubbles: false,
			}),
		);
	};
	const frameHood = () => {
		const hood = state.hood ? hoods.get(state.hood) : null;
		if (!hood) {
			frameCity();
			return;
		}
		// Fitting a 2.8 km area on a phone (or a 1024 window) drops below the scale where the
		// volumes read, and on 1024 it barely moves from the city. Approach the area's centre
		// at the volumetric scale instead; the map pans within the area.
		if (hood.centroid) {
			map?.dispatchEvent(
				new CustomEvent("atlas:workspace-frame", {
					detail: {
						center: hood.centroid,
						zoom: phone() ? 15.5 : 15.8,
						pitch: phone() ? 50 : 54,
						duration: durationFor("hood", 1000),
						explicit: true,
						revision: state.revision,
					},
					bubbles: false,
				}),
			);
			return;
		}
		if (!hood.bounds) {
			frameCity();
			return;
		}
		map?.dispatchEvent(
			new CustomEvent("atlas:workspace-frame", {
				detail: {
					bounds: hood.bounds,
					maxZoom: phone() ? 15.1 : 15.7,
					pitch: phone() ? 48 : 54,
					duration: durationFor("hood", 750),
					explicit: true,
					revision: state.revision,
				},
				bubbles: false,
			}),
		);
	};
	const labelsFor = (): string[] => {
		if (scopeOf(state) === "city") return [];
		if (scopeOf(state) === "home") {
			const card = state.home ? cards.get(state.home) : null;
			if (!card || card.lng === null || card.lat === null) return [];
			return homeLabels(cardList, { lng: card.lng, lat: card.lat }, LABELS_HOME, card.slug);
		}
		const hood = state.hood ? hoods.get(state.hood) : null;
		if (!hood?.centroid) return [];
		return homeLabels(cardList, { lng: hood.centroid[0], lat: hood.centroid[1] }, LABELS_AREA);
	};
	const sendSelection = (options: { camera?: boolean; duration?: number } = {}) => {
		if (disposed) return;
		const detail: any = { selected: state.home, scope: scopeOf(state), labels: labelsFor(), hood: state.hood, revision: state.revision };
		const card = state.home ? cards.get(state.home) : null;
		if (options.camera && card && card.lng !== null && card.lat !== null) detail.camera = cameraHome(card, options.duration);
		map?.dispatchEvent(new CustomEvent("atlas:workspace-select", { detail, bubbles: false }));
	};

	// The camera says where the selection ended up; the button that brings it back appears
	// only when it is genuinely out of the free ground.
	const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");
	on(map, "atlas:workspace-framed", (event: any) => {
		if (!recenter) return;
		const card = state.home ? cards.get(state.home) : null;
		recenter.hidden = !(event.detail && event.detail.inside === false && card && card.lng !== null);
	});
	on(root.querySelector("[data-overview]"), "click", () => {
		if (recenter) recenter.hidden = true;
		// City overview is outward navigation, like the city step in the trail: it clears the
		// area/home detail instead of leaving a preview floating over an unrelated frame.
		if (state.scope === "city") frameCity();
		else commitCity({ history: "push" });
	});
	on(recenter, "click", () => {
		if (!recenter) return;
		recenter.hidden = true;
		// The way back into the journey: one direct flight from wherever the reader dragged the
		// map to the home being read. Recenter is a deliberate choice, so it is one leg.
		if (state.home) {
			state = resumeFollowing(state);
			const index = indexOfHome(state.home);
			if (index >= 0) flyTo(index);
			else sendSelection({ camera: true });
		} else if (state.hood) frameHood();
		else frameCity();
	});
	on(map, "atlas:workspace-manual", () => {
		state = markManual(state);
		if (recenter) recenter.hidden = false;
		// The gesture is the reader's: the journey stops where it is and does not keep walking.
		stopJourney();
	});
	on(map, "atlas:map-degraded", () => {
		const delay = root.querySelector<HTMLElement>("[data-map-delay]");
		if (delay) delay.hidden = false;
	});
	on(map, "atlas:map-live", () => {
		const delay = root.querySelector<HTMLElement>("[data-map-delay]");
		if (delay) delay.hidden = true;
	});
	on(root.querySelector("[data-map-retry]"), "click", () => {
		map?.dispatchEvent(new CustomEvent("atlas:map-retry"));
	});

	/* ---------- places ---------- */

	let poiPoints: PoiPoint[] | null = null;
	// The map's settled view, from the map itself. Loaded data is filtered by this box on a
	// settled pan; a new area or home resets it so the scope, not a stale view, is the frame.
	let viewBounds: [[number, number], [number, number]] | null = null;
	let poiStatus: "idle" | "loading" | "ready" | "unavailable" = "idle";
	let poiPending: Promise<PoiPoint[] | null> | null = null;
	let placeShown = LIST_PAGE;
	const poiCache = new Map<string, PoiPoint[]>();

	const loadPois = (): Promise<PoiPoint[] | null> => {
		if (!data.poiUrl) return Promise.resolve(null);
		const cached = poiCache.get(data.city);
		if (cached) return Promise.resolve(cached);
		if (poiPending) return poiPending;
		poiStatus = "loading";
		poiPending = fetch(data.poiUrl, { headers: { accept: "application/json" }, credentials: "same-origin" })
			.then((response) => (response.ok ? response.json() : null))
			.then((layer: any) => {
				if (!layer?.points?.length || !Array.isArray(layer.categories)) return null;
				const points: PoiPoint[] = layer.points.map((point: [number, number, number, number, string], index: number) => ({
					id: String(index),
					lng: point[0],
					lat: point[1],
					name: point[4] || null,
					category: layer.categories[point[2]] ?? "other",
				}));
				poiCache.set(data.city, points);
				while (poiCache.size > 4) poiCache.delete(poiCache.keys().next().value!);
				return points;
			})
			.catch(() => null)
			.finally(() => {
				poiPending = null;
			});
		return poiPending;
	};

	const ensurePois = () => {
		if (poiStatus === "ready" || poiStatus === "loading") return;
		if (!data.poiUrl) {
			poiStatus = "unavailable";
			renderArea();
			return;
		}
		poiStatus = "loading";
		renderArea();
		void loadPois().then((points) => {
			// A layer belongs to a city, not to one of its areas: an answer that arrives after
			// the reader moved to another area is still this city's data and is applied. An
			// answer from a city the page has left is not.
			if (disposed || data.city !== root.dataset.city) return;
			if (!points) {
				poiStatus = "unavailable";
			} else {
				poiPoints = points;
				poiStatus = "ready";
			}
			renderArea();
			sendPois();
			focusPoiOnMap(state.poi);
			// The stage's "N of M" is only knowable once the layer has arrived.
			syncChrome();
		});
	};

	const originOf = (): { lng: number; lat: number } | null => {
		const card = state.home ? cards.get(state.home) : null;
		if (card && card.lng !== null && card.lat !== null) return { lng: card.lng, lat: card.lat };
		const hood = state.hood ? hoods.get(state.hood) : null;
		if (hood?.centroid) return { lng: hood.centroid[0], lat: hood.centroid[1] };
		if (data.center) return { lng: data.center[0], lat: data.center[1] };
		return null;
	};

	const filteredPois = (all: PoiPoint[]) =>
		state.categories === null ? all : all.filter((point) => state.categories!.includes(point.category));

	const areaModel = (boundsOverride?: [[number, number], [number, number]] | null) => {
		const hood = state.hood ? hoods.get(state.hood) : null;
		const bounds = boundsOverride === undefined ? hood?.bounds ?? null : boundsOverride;
		const all = poiPoints && bounds ? poisInBounds(poiPoints, bounds) : [];
		const filtered = filteredPois(all);
		const origin = originOf();
		const sorted = origin
			? [...filtered].sort(
					(a, b) =>
						metresBetween(origin.lat, origin.lng, a.lat, a.lng) - metresBetween(origin.lat, origin.lng, b.lat, b.lng) ||
						a.id.localeCompare(b.id),
				)
			: filtered;
		const labelLimit = scopeOf(state) === "home" ? POI_LABELS_HOME : POI_LABELS_AREA;
		const labels = origin ? labelPois(filtered, origin, state.categories, labelLimit, state.poi) : [];
		const labelIds = labels.map((point) => point.id);
		const shown = origin ? rankPois(filtered, origin, state.categories, MAP_POI_LIMIT, labelIds) : [];
		// A selected place is always on the map, even when its name was collapsed as a duplicate.
		if (state.poi && !shown.some((point) => point.id === state.poi)) {
			const selected = filtered.find((point) => point.id === state.poi);
			if (selected) shown.unshift(selected);
		}
		return { hood, all, filtered, sorted, shown, labels, labelIds, counts: categoryCounts(all), origin };
	};

	const sendPois = () => {
		if (disposed || !map) return;
		const model = areaModel(viewBounds ?? undefined);
		map.dispatchEvent(
			new CustomEvent("atlas:workspace-pois", {
				detail: {
					points: model.shown.map((point) => ({
						id: Number(point.id),
						lng: point.lng,
						lat: point.lat,
						name: point.name,
						category: point.category,
						label: point.name ?? poiCategorySingular(point.category, data.locale),
						// A few facts, not inventory: 5 in an area, 6 near a home.
						labelled: model.labelIds.includes(point.id) ? 1 : 0,
					})),
					total: model.filtered.length,
					shown: model.shown.length,
					labelled: model.labels.length,
					categories: state.categories,
				},
			}),
		);
	};

	const noteForView = () => {
		if (!stageNote || state.scope !== "neighbourhood") return;
		const visible = areaModel(viewBounds ?? undefined);
		const area = areaModel();
		stageNote.textContent =
			poiStatus === "loading"
				? data.strings.placesLoading
				: poiStatus === "unavailable"
					? data.strings.placesUnavailable
					: `${formatNumber(visible.shown.length, data.locale)} ${data.strings.placesShown} · ${formatNumber(visible.labels.length, data.locale)} ${data.strings.placesLabelled} · ${formatNumber(area.filtered.length, data.locale)} ${data.strings.placesAll}`;
	};

	on(map, "atlas:workspace-view", (event: any) => {
		const bounds = event.detail?.bounds;
		if (!Array.isArray(bounds) || bounds.length !== 2) return;
		viewBounds = bounds as [[number, number], [number, number]];
		if (state.scope === "neighbourhood" || state.scope === "home") {
			sendPois();
			noteForView();
		}
	});

	const focusPoiOnMap = (id: string | null) => {
		if (!map) return;
		const numeric = id === null ? null : Number(id);
		map.dispatchEvent(new CustomEvent("atlas:poi-focus", { detail: { id: Number.isFinite(numeric as number) ? numeric : null } }));
	};

	/* ---------- the journey ---------- */

	/**
	 * Scroll is the camera. Progress along the area's homes is the only thing the wheel, a
	 * finger, a row, Next or a deep link change; the camera is a pure function of it. That is
	 * what removes the step: there is no per-selection transition to interrupt, so nothing can
	 * ease to a stop at a home and start again at the next one.
	 *
	 * Progress runs from -1 (the area frame the neighbourhood was framed with) through 0…n-1
	 * (its homes, in *tour* order — nearest neighbour from the home the reader is at; a home
	 * without a pin has no destination and is not a stop). The list's price/newest order is not
	 * this order: the row that is marked is looked up from the tour, so the two never drift.
	 *
	 * Scrolling follows the tour. A deliberate choice (a row, Next/Previous, a deep link,
	 * recenter) is one direct flight instead: a single curved leg from the camera's current pose
	 * to that home, raising only that home's pin. `hold` means the camera is going to one home;
	 * `follow` means the wheel is walking the tour.
	 */
	type Blend = { dlng: number; dlat: number; dzoom: number; dpitch: number; dbearing: number; start: number; ms: number };
	let path: JourneyPath | null = null;
	let progress = -1;
	let goal = -1;
	/** `follow` walks the tour with the wheel; `hold` is a choice in flight to one home. */
	let mode: "follow" | "hold" = "follow";
	/** The one direct leg a choice flies. At most one: a second choice replaces the first. */
	let flight: JourneyFlight | null = null;
	let journeyFrame = 0;
	let journeyClock = 0;
	let blend: Blend | null = null;
	let lastPass = -2;
	/** Last pose the controller wrote, for a live-velocity redirect at an interruption. */
	let lastWrittenPose: { pose: JourneyPose; at: number } | null = null;
	const liveVelocity = (): JourneyPose => {
		const now = performance.now();
		if (!lastWrittenPose) return { center: [0, 0], zoom: 0, pitch: 0, bearing: 0 };
		const dt = Math.min(0.25, Math.max(0, (now - lastWrittenPose.at) / 1000));
		if (dt < 0.004) return { center: [0, 0], zoom: 0, pitch: 0, bearing: 0 };
		const a = lastWrittenPose.pose;
		const b = cameraPose();
		return {
			center: [(b.center[0] - a.center[0]) / dt, (b.center[1] - a.center[1]) / dt],
			zoom: (b.zoom - a.zoom) / dt,
			pitch: (b.pitch - a.pitch) / dt,
			bearing: wrapDegrees(b.bearing - a.bearing) / dt,
		};
	};

	const framing = (): JourneyFraming =>
		phone()
			? { area: { zoom: 15.5, pitch: 50 }, home: { zoom: 15.9, pitch: 52 } }
			: { area: { zoom: 15.8, pitch: 54 }, home: { zoom: 16.4, pitch: 56 } };

	/**
	 * The path is the spatial tour of the area's mapped homes, entered from the centroid the
	 * area frame used: a nearest-neighbour seed from the selected home (or the first row that
	 * has a pin), refined by 2-opt so no home doubles the walk back. The list keeps its own
	 * order; only the tour decides what the camera passes next.
	 */
	const buildPath = (): JourneyPath | null => {
		if (state.scope === "city" || !state.hood) return null;
		const hood = hoods.get(state.hood);
		if (!hood?.centroid) return null;
		const homes = rows
			.filter((row) => !row.hidden && row.dataset.hood === state.hood)
			.map((row) => {
				const card = row.dataset.slug ? cards.get(row.dataset.slug) : null;
				if (!card || card.lng === null || card.lat === null) return null;
				return { slug: card.slug, lng: card.lng, lat: card.lat };
			})
			.filter((home): home is { slug: string; lng: number; lat: number } => home !== null);
		if (!homes.length) return null;
		const area = { lng: hood.centroid[0], lat: hood.centroid[1] };
		return { area, homes: spatialTour(area, homes, { start: state.home }) };
	};

	const indexOfHome = (slug: string | null) => indexOfSlug(path, slug);

	const pinViews = (at: number) => {
		if (!path) return [];
		// Reduced motion gets the fact, not the rise: the current home's pin, already up, and
		// no neighbours mid-flight.
		const current = journeyIndex(path, at);
		const views = reduced() ? (current < 0 ? [] : [{ index: current, rise: 1, active: true }]) : journeyPins(path, at);
		return views.map((row) => {
			const home = path!.homes[row.index]!;
			const card = cards.get(home.slug!);
			return {
				slug: home.slug!,
				lng: home.lng,
				lat: home.lat,
				rise: row.rise,
				active: row.active,
				name: card?.name ?? "",
				price: card?.price ?? data.strings.statusUnknown,
			};
		});
	};

	/**
	 * A choice's pin: exactly one, the home the leg is landing on. No other home's pin exists
	 * during a flight, so a click can never raise a listing it is only flying past.
	 */
	const flightPinViews = (leg: JourneyFlight, t: number) => {
		return flightPins(leg, t).map((row) => {
			const home = path!.homes[row.index]!;
			const card = cards.get(home.slug!);
			return {
				slug: home.slug!,
				lng: home.lng,
				lat: home.lat,
				rise: row.rise,
				active: row.active,
				name: card?.name ?? "",
				price: card?.price ?? data.strings.statusUnknown,
			};
		});
	};

	/**
	 * The flight's own clock, capped per frame like the walk's: a stalled tab must see the arc,
	 * not teleport across it because one frame took longer than the whole leg.
	 */
	const advanceFlight = (leg: JourneyFlight, now: number) => {
		const dt = Math.min(250, Math.max(0, now - (leg.clock ?? leg.start)));
		leg.elapsed = (leg.elapsed ?? 0) + dt;
		leg.clock = now;
		return leg.ms <= 0 ? 1 : Math.min(1, Math.max(0, leg.elapsed / leg.ms));
	};

	const poseAt = (at: number): JourneyPose => (path ? journeyPose(path, framing(), at) : { center: data.center ?? [0, 0], zoom: 14.6, pitch: 54, bearing: 0 });

	/** The pose the map should have right now, including the tail of a re-anchor after a gesture. */
	const livePose = (now: number): JourneyPose => {
		const pose = poseAt(progress);
		if (!blend) return pose;
		// A handover waiting for the walk to start begins its ease on this frame.
		if (blend.start < 0) blend.start = now;
		const t = blend.ms <= 0 ? 1 : smoothstep((now - blend.start) / blend.ms);
		const k = 1 - t;
		if (k <= 0.001) {
			blend = null;
			return pose;
		}
		return {
			center: [pose.center[0] + blend.dlng * k, pose.center[1] + blend.dlat * k],
			zoom: pose.zoom + blend.dzoom * k,
			pitch: pose.pitch + blend.dpitch * k,
			bearing: pose.bearing + blend.dbearing * k,
		};
	};

	const sendPose = (pose: JourneyPose, options: { travelling: boolean; final?: boolean; camera?: boolean; pins?: ReturnType<typeof pinViews> }) => {
		if (!map) return;
		if (options.camera !== false) lastWrittenPose = { pose, at: performance.now() };
		map.dispatchEvent(
			new CustomEvent("atlas:workspace-pose", {
				detail: {
					...pose,
					progress,
					travelling: options.travelling,
					final: options.final === true,
					camera: options.camera !== false,
					pins: options.pins ?? pinViews(progress),
				},
				bubbles: false,
			}),
		);
	};

	/**
	 * A manual gesture leaves the camera where the reader put it. The next scroll re-anchors in
	 * the same motion instead of cutting: the offset between that camera and the path is
	 * captured once and decays over the first moments of travel.
	 */
	const captureBlend = (now: number) => {
		if (!map || !path) return;
		const detail: any = {};
		map.dispatchEvent(new CustomEvent("atlas:workspace-read-camera", { detail, bubbles: false }));
		const camera = detail.camera;
		if (!camera || !Array.isArray(camera.center)) return;
		const pose = poseAt(progress);
		const next = {
			dlng: pose.center[0] - camera.center[0],
			dlat: pose.center[1] - camera.center[1],
			dzoom: pose.zoom - camera.zoom,
			dpitch: pose.pitch - camera.pitch,
			dbearing: wrapDegrees(pose.bearing - camera.bearing),
		};
		const far = Math.abs(next.dlng) + Math.abs(next.dlat) > 1e-7 || Math.abs(next.dzoom) > 0.01 || Math.abs(next.dpitch) > 0.3 || Math.abs(next.dbearing) > 0.5;
		blend = far ? { ...next, start: now, ms: reduced() ? 0 : 720 } : null;
	};

	/**
	 * The record follows the home the journey is passing: the pin rises, the row marks, the
	 * record names it. A scroll is passive navigation, so the URL is replaced rather than
	 * pushed; a scope change or a click is what a history entry is for.
	 */
	const passTo = (index: number) => {
		if (!path) return;
		if (index < 0) {
			if (!state.home) return;
			if (recordScroll) readingPositions.set(state.home, recordScroll.scrollTop);
			state = closeHome(state);
			hidePreview();
			closeReading();
			syncChrome();
			commitUrl("replace");
			sendSelection();
			sendPois();
			return;
		}
		const home = path.homes[index];
		const card = home?.slug ? cards.get(home.slug) : null;
		if (!card || state.home === card.slug) return;
		if (state.home && recordScroll) readingPositions.set(state.home, recordScroll.scrollTop);
		state = selectHome(state, card.slug, card.hoodKey);
		viewBounds = null;
		root.classList.remove("is-places-open");
		hidePreview();
		placeShown = LIST_PAGE;
		renderRecord(card);
		syncChrome();
		openReading();
		commitUrl("replace");
		sendSelection();
		sendPois();
	};

	/** The record and the list follow the home the journey is passing. */
	const followPass = () => {
		if (!path || mode !== "follow") return;
		const index = journeyIndex(path, progress);
		if (index === lastPass) return;
		lastPass = index;
		passTo(index);
	};

	const rest = () => {
		if (mode === "hold") mode = "follow";
		if (path) lastPass = journeyIndex(path, progress);
		journeyClock = 0;
		lastWrittenPose = null;
		// The pose that says `final` is what tells the map to read its settled view and the frame
		// it leaves free; `moveend` is no use for that here, because the journey's `jumpTo`
		// reports one on every frame it travels.
		root.dataset.journey = path ? "rest" : "";
		root.dispatchEvent(new CustomEvent("atlas:workspace-settled", { detail: { city: state.city, hood: state.hood, home: state.home, scope: state.scope, revision: state.revision }, bubbles: false }));
	};

	const stepJourney = (now: number) => {
		journeyFrame = 0;
		if (disposed || !path) return;
		// The real elapsed time, not a frame assumption: the rate cap is a velocity, so a slow
		// frame is allowed a longer step (up to a quarter second, so a stalled tab does not
		// teleport the camera across the neighbourhood).
		const dt = journeyClock ? Math.min(0.25, Math.max(0, (now - journeyClock) / 1000)) : 1 / 60;
		journeyClock = now;
		if (flight) {
			// A choice is one leg, not a walk: its own clock, its own arc, and one pin.
			const t = advanceFlight(flight, now);
			if (t < 1) {
				root.dataset.journey = "moving";
				sendPose(flightPose(flight, t), { travelling: true, pins: flightPinViews(flight, t) });
				journeyFrame = requestAnimationFrame(stepJourney);
				return;
			}
			// Landed, on the arc's own arrival angle. The walk's framing heading is a small
			// bearing-only re-anchor: it begins on the next frame the reader scrolls, not now,
			// so the home is left framed from the side the camera flew in on.
			const landed = flightPose(flight, 1);
			progress = goal = flight.to.index;
			flight = null;
			lastPass = journeyIndex(path, progress);
			const walk = poseAt(progress);
			const dbearing = wrapDegrees(walk.bearing - landed.bearing);
			// `start: -1` means the ease begins with the next sent frame — the scroll — not the
			// moment of landing.
			blend = Math.abs(dbearing) > 0.5 ? { dlng: 0, dlat: 0, dzoom: 0, dpitch: 0, dbearing, start: -1, ms: 720 } : null;
			sendPose({ center: walk.center, zoom: landed.zoom, pitch: landed.pitch, bearing: landed.bearing }, { travelling: false, final: true, pins: pinViews(progress) });
			rest();
			return;
		}
		progress = reduced() ? goal : propagate(progress, goal, dt);
		if (Math.abs(goal - progress) < JOURNEY_SETTLE) progress = goal;
		followPass();
		const pose = livePose(now);
		// A re-anchor still in flight is movement too, even when progress has arrived.
		if (progress !== goal || blend) {
			root.dataset.journey = "moving";
			sendPose(pose, { travelling: true });
			journeyFrame = requestAnimationFrame(stepJourney);
			return;
		}
		sendPose(pose, { travelling: false, final: true });
		rest();
	};

	const startJourney = () => {
		if (disposed || !path) return;
		if (reduced()) {
			// Reduced motion: the position is the destination, nothing travels and no pin rises.
			progress = goal;
			flight = null;
			blend = null;
			followPass();
			sendPose(poseAt(progress), { travelling: false, final: true });
			rest();
			return;
		}
		if (journeyFrame) return;
		// Only a new loop has no previous frame time. Resetting the clock on every wheel event
		// would make every step a 1/60 s step however slowly the frames actually arrive, and the
		// camera would crawl behind the wheel instead of following it.
		journeyClock = 0;
		root.dataset.journey = "moving";
		journeyFrame = requestAnimationFrame(stepJourney);
	};

	const stopJourney = () => {
		if (journeyFrame) cancelAnimationFrame(journeyFrame);
		journeyFrame = 0;
		journeyClock = 0;
		lastWrittenPose = null;
		// A gesture is the reader's: the leg is abandoned where it is, not completed behind them.
		flight = null;
		goal = progress;
		root.dataset.journey = path ? "rest" : "";
	};

	/** The current camera, as the pose a flight leaves from. */
	const cameraPose = (): JourneyPose => {
		if (!map) return poseAt(progress);
		const detail: any = {};
		map.dispatchEvent(new CustomEvent("atlas:workspace-read-camera", { detail, bubbles: false }));
		const camera = detail.camera;
		if (!camera || !Array.isArray(camera.center)) return poseAt(progress);
		return {
			center: [camera.center[0], camera.center[1]],
			zoom: camera.zoom,
			pitch: camera.pitch,
			bearing: camera.bearing,
		};
	};

	/**
	 * A deliberate choice: one direct flight to the home, on one curved leg, raising only that
	 * home's pin. It never walks the tour through the homes in between — that was the reader's
	 * "jumps to five different listings" — and it holds the record on the chosen home.
	 */
	const flyTo = (index: number) => {
		if (!path) return false;
		const next = clampProgress(path, index);
		if (next < 0) return false;
		const home = path.homes[next]!;
		goal = next;
		mode = "hold";
		if (next === progress && !journeyFrame && !flight && !blend) {
			lastPass = journeyIndex(path, progress);
			sendPose(poseAt(progress), { travelling: false, final: true });
			rest();
			return true;
		}
		if (reduced()) {
			// Reduced motion: the choice is the position, not the flight.
			flight = null;
			progress = next;
			blend = null;
			startJourney();
			return true;
		}
		// The journey's position is the chosen home from the moment the choice is made: the
		// record, the URL and the row are one selection, and only the camera is still on its way.
		progress = next;
		const from = cameraPose();
		const hooks = viewHooks();
		const interrupting = Boolean(flight || journeyFrame);
		const baseMs = Math.min(3400, Math.max(1250, 1100 + (groundMetres({ lng: from.center[0], lat: from.center[1] }, home) / 1000) * 1400));
		const ms = hooks?.flightMs ? hooks.flightMs(baseMs) : baseMs;
		const leg = planFlight(from, { index: next, lng: home.lng, lat: home.lat, bearing: journeyBearing(path, next) }, framing(), {
			start: performance.now(),
			ms,
			// Bow to whichever side lands on a heading further from the one the camera is on, so
			// the choice arrives on a different angle than it leaves on.
			bow: flightBow(from.bearing, { lng: from.center[0], lat: from.center[1] }, home),
		});
		// An interruption keeps the live camera's own velocity at the splice: the redirected
		// curve bends from where the reader was going instead of snapping to a stop and restarting.
		if (interrupting && hooks?.flightRedirect) leg.fromVelocity = liveVelocity();
		flight = leg;
		// A flight is a new leg, not a re-anchor of the walk: the walk's own offset must not be
		// layered over the arc.
		blend = null;
		startJourney();
		return true;
	};

	/** Re-derive the path from the state and the list, without moving the camera. */
	const syncJourney = (options: { at?: "area" | "home" | "keep" } = {}) => {
		if (journeyFrame) cancelAnimationFrame(journeyFrame);
		journeyFrame = 0;
		journeyClock = 0;
		blend = null;
		flight = null;
		const next = buildPath();
		const sameHood = Boolean(
			next &&
				path &&
				next.homes.length === path.homes.length &&
				next.homes.every((home, index) => home.slug === path!.homes[index]?.slug),
		);
		path = next;
		if (!path) {
			progress = -1;
			goal = -1;
			lastPass = -2;
			root.dataset.journey = "";
			return false;
		}
		const at = options.at ?? "keep";
		if (at === "area") progress = goal = -1;
		else if (at === "home") {
			const index = indexOfHome(state.home);
			progress = goal = index >= 0 ? index : -1;
		} else if (!sameHood) {
			progress = goal = indexOfHome(state.home);
		} else {
			progress = clampProgress(path, progress);
			goal = clampProgress(path, goal);
		}
		lastPass = journeyIndex(path, progress);
		root.dataset.journey = "rest";
		return true;
	};

	/** The pins are the only thing that changes while the camera rests at a home. */
	const clearPins = () => {
		map?.dispatchEvent(new CustomEvent("atlas:workspace-pose", { detail: { camera: false, final: true, pins: [], progress }, bubbles: false }));
	};

	/** The home whose ground the camera is standing over: where an interrupted leg hands back to the walk. */
	const nearestHomeIndex = (center: [number, number]) => {
		if (!path) return -1;
		let best = -1;
		let bestDistance = Infinity;
		path.homes.forEach((home, index) => {
			const distance = groundMetres({ lng: center[0], lat: center[1] }, home);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = index;
			}
		});
		return best;
	};

	const scrollBy = (deltaY: number, deltaMode: number) => {
		if (!path) return;
		if (flight && map) {
			// The wheel ends a choice. The camera is somewhere over the arc, so the walk resumes
			// at the home it is nearest, and the offset between the two is blended out rather than
			// snapped — scrolling is still one continuous camera.
			const at = nearestHomeIndex(flightPose(flight, advanceFlight(flight, performance.now())).center);
			flight = null;
			blend = null;
			if (at >= 0) progress = goal = at;
			mode = "follow";
			state = resumeFollowing(state);
			captureBlend(performance.now());
		}
		// Only a camera the reader took by hand is re-anchored. While the journey is following,
		// the follow's own lag is not an offset and must not be corrected per wheel tick: that
		// would be a small wobble on every notch.
		if (state.camera === "manual") {
			state = resumeFollowing(state);
			captureBlend(performance.now());
		}
		goal = clampProgress(path, goal + wheelTravel(deltaY, deltaMode, window.innerHeight));
		mode = "follow";
		startJourney();
	};

	// The journey owns the wheel while it is armed. Capture, because the map's own zoom handler
	// is on the canvas and a bubble-phase listener would be too late to stop it. A panel that
	// scrolls its own text keeps its wheel: reading is not navigation.
	const journeyArmed = () => Boolean(path) && state.scope !== "city";
	const focusArmed = () => root.dataset.focusExperiment === "unfolded";
	// A wheel or finger on the focus sheet/photo/controls belongs to that surface, not the
	// journey. Default routes keep their original exclusion list exactly.
	const surfaceOwnsGesture = (target: HTMLElement | null) => {
		if (target?.closest(".cw__rail, .cw__context, [data-places-card], [data-compare-dialog], .cw__hood-preview")) return true;
		if (!focusArmed()) return false;
		return Boolean(target?.closest(".cf, .cw__stage-tools, .cw__stage .ca-map__hud, .cw__stage .maplibregl-ctrl, .cw__stage-top, .cw__reveal-card"));
	};
	on(
		stage,
		"wheel",
		(event: WheelEvent) => {
			if (!journeyArmed() || event.ctrlKey) return;
			const target = event.target as HTMLElement | null;
			if (surfaceOwnsGesture(target)) return;
			event.preventDefault();
			event.stopPropagation();
			scrollBy(event.deltaY, event.deltaMode);
		},
		{ passive: false, capture: true },
	);

	// A finger drag is the same journey. It is only claimed once it is clearly vertical: a tap
	// still selects a pin and a horizontal drag is still the map's own pan.
	let touchAnchor: { x: number; y: number; id: number } | null = null;
	on(
		stage,
		"touchstart",
		(event: TouchEvent) => {
			const target = event.target as HTMLElement | null;
			touchAnchor = journeyArmed() && !surfaceOwnsGesture(target) && event.touches.length === 1 ? { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY, id: event.touches[0]!.identifier } : null;
		},
		{ passive: true, capture: true },
	);
	on(
		stage,
		"touchmove",
		(event: TouchEvent) => {
			if (!journeyArmed() || !touchAnchor || event.touches.length !== 1) return;
			if (surfaceOwnsGesture(event.target as HTMLElement | null)) return;
			const touch = event.touches[0]!;
			if (touch.identifier !== touchAnchor.id) return;
			const dy = touchAnchor.y - touch.clientY;
			const dx = touchAnchor.x - touch.clientX;
			if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx)) return;
			event.preventDefault();
			event.stopPropagation();
			// A finger covers more ground per pixel than a wheel notch; 2.4 keeps a full-height
			// swipe at roughly one home.
			scrollBy(dy * 2.4, 0);
			touchAnchor = { x: touch.clientX, y: touch.clientY, id: touch.identifier };
		},
		{ passive: false, capture: true },
	);
	on(stage, "touchend", () => {
		touchAnchor = null;
	});

	/* ---------- the record ---------- */

	const aroundList = root.querySelector<HTMLElement>("[data-around]");
	const aroundNote = root.querySelector<HTMLElement>("[data-around-note]");
	const subject = root.querySelector<HTMLElement>("[data-subject]");
	const recordScroll = root.querySelector<HTMLElement>(".cw__context-scroll");
	const areaBody = root.querySelector<HTMLElement>("[data-area]");
	const placesCard = root.querySelector<HTMLElement>("[data-places-card]");
	const recordEmpty = root.querySelector<HTMLElement>("[data-record-empty]");
	const recordBack = root.querySelector<HTMLButtonElement>("[data-record-back]");
	const stageNote = root.querySelector<HTMLElement>("[data-stage-note]");
	const stageScope = root.querySelector<HTMLElement>("[data-stage-scope]");
	const stageBack = root.querySelector<HTMLButtonElement>("[data-stage-back]");
	const hoodPreview = root.querySelector<HTMLElement>("[data-hood-preview]");
	const poiCard = root.querySelector<HTMLElement>("[data-poi-card]");
	const listBlock = root.querySelector<HTMLElement>("[data-list]");
	const railHint = root.querySelector<HTMLElement>("[data-rail-hint]");
	const trailCity = root.querySelector<HTMLButtonElement>("[data-trail-city]");
	const trailHood = root.querySelector<HTMLButtonElement>("[data-trail-hood]");
	const trailSep = root.querySelector<HTMLElement>("[data-trail-sep]");

	const el = (tag: string, className?: string, text?: string) => {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	};

	const renderAround = (card: Card) => {
		if (!aroundList || !aroundNote) return;
		aroundList.replaceChildren();
		if (card.nearby.length === 0) {
			aroundNote.textContent = data.strings.noNearby;
			return;
		}
		for (const poi of card.nearby) {
			const item = el("li");
			item.append(el("span", "cw__around-name", poi.name ?? poi.category));
			item.append(el("span", "cw__around-dist cw__num", poi.distance));
			aroundList.append(item);
		}
		aroundNote.textContent = `${data.strings.nearbyLimit} · ${data.strings.straightLine}`;
	};

	const renderSubject = (card: Card) => {
		if (!subject) return;
		subject.replaceChildren();
		const where = el("p", "cw__subject-where", card.hood ?? data.strings.noHood);
		const name = el("h2", "cw__subject-name", card.name);
		const priceRow = el("div", "cw__subject-price");
		priceRow.append(el("strong", "cw__num", card.price));
		if (card.stateNote) priceRow.append(el("span", "cw__subject-state", card.stateNote));
		subject.append(where, name, priceRow);
		if (card.secondary) subject.append(el("p", "cw__subject-source", card.secondary));
		const actions = el("div", "cw__actions");
		const open = el("a", "cw__action cw__action--solid", es ? "Abrir listado ↗" : "Open listing ↗") as HTMLAnchorElement;
		open.href = card.href;
		const compareButton = el("button", "cw__action", data.strings.compareAdd) as HTMLButtonElement;
		compareButton.type = "button";
		compareButton.dataset.compareAdd = card.slug;
		compareButton.setAttribute("aria-pressed", compare.includes(card.slug) ? "true" : "false");
		actions.append(open, compareButton);
		subject.append(actions);

		const facts = subject.closest(".cw__context-scroll")?.querySelector<HTMLElement>("[data-facts]");
		if (facts) {
			facts.replaceChildren();
			for (const fact of card.facts) {
				const row = el("div");
				row.append(el("dt", undefined, fact.label), el("dd", undefined, fact.value));
				facts.append(row);
			}
			const developer = el("div");
			developer.append(el("dt", undefined, es ? "Desarrollador" : "Developer"), el("dd", undefined, card.developer ?? (es ? "No publicado" : "Not published")));
			facts.append(developer);
			if (card.perSqm) {
				const row = el("div");
				row.append(el("dt", undefined, es ? "Precio por m²" : "Price per m²"), el("dd", "cw__num", card.perSqm));
				facts.append(row);
			}
		}

		// The photograph: the row already carries the image, so the record reuses that element.
		const hero = context?.querySelector<HTMLElement>("[data-hero]");
		const rowImage = root.querySelector<HTMLImageElement>(`[data-row][data-slug="${cssEscape(card.slug)}"] img`);
		if (hero && rowImage) {
			const figure = hero.cloneNode(false) as HTMLElement;
			const image = rowImage.cloneNode(true) as HTMLImageElement;
			image.sizes = "(max-width: 1023px) 100vw, 372px";
			image.removeAttribute("loading");
			figure.append(image);
			const caption = el("figcaption", "cw__hero-cap");
			caption.append(el("span", undefined, card.town));
			caption.append(el("span", "cw__num", COORDS(card) ?? data.strings.noPin));
			caption.append(el("span", "cw__hero-precision", data.strings.locationPrecision));
			figure.append(caption);
			hero.replaceWith(figure);
		}
	};

	const cssEscape = (value: string) => (window.CSS?.escape ? CSS.escape(value) : value.replace(/"/g, '\\"'));

	/* ---------- the area dossier ---------- */

	const renderArea = () => {
		if (disposed || !areaBody || !state.hood) return;
		const model = areaModel();
		const hood = model.hood;
		if (!hood) return;
		const scrollTop = areaBody?.scrollTop ?? 0;
		areaBody.replaceChildren();

		const head = el("header", "cw__area-head");
		head.append(el("p", "cw__kicker", data.strings.area));
		head.append(el("h2", "cw__area-name", hood.label));
		head.append(
			el(
				"p",
				"cw__area-count cw__num",
				`${formatNumber(hood.count, data.locale)} ${data.strings.homes} · ${formatNumber(hood.mapped, data.locale)} ${data.strings.areaMapped}`,
			),
		);
		if (hood.rangeLabel) {
			const range = el("div", "cw__area-range");
			range.append(el("span", "cw__area-range-label", data.strings.areaRange));
			range.append(el("strong", "cw__num", hood.rangeLabel));
			if (hood.rangeNote) range.append(el("span", "cw__area-range-note", hood.rangeNote));
			head.append(range);
		} else {
			head.append(el("p", "cw__note", data.strings.areaNoRange));
		}
		head.append(el("p", "cw__note", data.strings.areaNote));
		areaBody.append(head);

		const places = el("section", "cw__places-block");
		const placesHead = el("div", "cw__places-head");
		placesHead.append(el("h3", "cw__h", data.strings.places));
		const counts = model.filtered.length;
		const status =
			poiStatus === "loading"
				? data.strings.placesLoading
				: poiStatus === "unavailable"
					? data.strings.placesUnavailable
					: `${formatNumber(model.shown.length, data.locale)} ${data.strings.placesShown} · ${formatNumber(model.labels.length, data.locale)} ${data.strings.placesLabelled} · ${formatNumber(counts, data.locale)} ${data.strings.placesAll}`;
		placesHead.append(el("p", "cw__places-count", status));
		places.append(placesHead);

		if (poiStatus === "ready") {
			const chips = el("div", "cw__cats");
			chips.setAttribute("role", "group");
			chips.setAttribute("aria-label", data.strings.places);
			const allOn = state.categories === null;
			const all = el("button", "cw__cat", data.strings.categoryAll) as HTMLButtonElement;
			all.type = "button";
			all.dataset.category = "*";
			all.setAttribute("aria-pressed", String(allOn));
			chips.append(all);
			for (const row of model.counts) {
				const button = el("button", "cw__cat", `${poiCategorySingular(row.category, data.locale)} ${formatNumber(row.count, data.locale)}`) as HTMLButtonElement;
				button.type = "button";
				button.dataset.category = row.category;
				button.setAttribute("aria-pressed", String(allOn || Boolean(state.categories?.includes(row.category))));
				chips.append(button);
			}
			const clear = el("button", "cw__cat cw__cat--clear", data.strings.clearCategories) as HTMLButtonElement;
			clear.type = "button";
			clear.dataset.category = "none";
			clear.setAttribute("aria-pressed", String(state.categories !== null && state.categories.length === 0));
			chips.append(clear);
			places.append(chips);

			if (model.filtered.length === 0) {
				places.append(el("p", "cw__note", data.strings.placesNone));
			} else {
				const list = el("ol", "cw__places");
				list.setAttribute("role", "list");
				for (const point of model.sorted.slice(0, placeShown)) {
					const item = el("li");
					const button = el("button", "cw__place") as HTMLButtonElement;
					button.type = "button";
					button.dataset.place = point.id;
					button.setAttribute("aria-pressed", String(state.poi === point.id));
					const name = el("span", "cw__place-name", point.name ?? poiCategorySingular(point.category, data.locale));
					const meta = el("span", "cw__place-meta cw__num");
					const origin = model.origin;
					const distance = origin ? formatDistance(metresBetween(origin.lat, origin.lng, point.lat, point.lng), data.locale) : "";
					meta.textContent = `${poiCategorySingular(point.category, data.locale)}${distance ? ` · ${distance}` : ""}`;
					button.append(name, meta);
					item.append(button);
					list.append(item);
				}
				places.append(list);
				if (model.filtered.length > placeShown) {
					const more = el("button", "cw__places-more", data.strings.placesMore) as HTMLButtonElement;
					more.type = "button";
					more.dataset.placesMore = "1";
					places.append(more);
				}
			}
			if (data.poiAttribution) {
				const source = el("p", "cw__note cw__source");
				source.textContent = `${data.strings.source} · ${data.poiAttribution}${data.poiAsOf ? ` · ${data.poiAsOf.slice(0, 10)}` : ""}`;
				places.append(source);
			}
		} else if (poiStatus !== "loading") {
			places.append(el("p", "cw__note", data.strings.placesUnavailable));
		}
		areaBody.append(places);

		const back = el("button", "cw__action cw__action--solid cw__area-back", data.strings.backCity) as HTMLButtonElement;
		back.type = "button";
		back.dataset.areaBack = "1";
		areaBody.append(back);
		// A category toggle or a place selection rebuilds the dossier; keep the reader's place
		// in the list rather than throwing them back to its top.
		if (areaBody) areaBody.scrollTop = scrollTop;
	};

	const renderPoiCard = () => {
		if (!poiCard) return;
		if (!state.poi || !poiPoints) {
			poiCard.hidden = true;
			poiCard.replaceChildren();
			return;
		}
		const point = poiPoints.find((entry) => entry.id === state.poi);
		if (!point) {
			poiCard.hidden = true;
			return;
		}
		const origin = originOf();
		const distance = origin ? formatDistance(metresBetween(origin.lat, origin.lng, point.lat, point.lng), data.locale) : "";
		const fromHome = Boolean(state.home && cards.get(state.home));
		poiCard.replaceChildren();
		poiCard.append(el("p", "cw__poi-kicker", poiCategorySingular(point.category, data.locale)));
		poiCard.append(el("p", "cw__poi-name", point.name ?? poiCategorySingular(point.category, data.locale)));
		if (distance) poiCard.append(el("p", "cw__poi-meta cw__num", `${distance} · ${fromHome ? data.strings.distanceHome : data.strings.distanceArea}`));
		poiCard.append(el("p", "cw__poi-unknown", data.strings.poiHours));
		poiCard.append(el("p", "cw__poi-unknown", data.strings.poiAccess));
		const actions = el("div", "cw__poi-actions");
		if (mapReady) {
			const show = el("button", "cw__action cw__action--solid", data.strings.showOnMap) as HTMLButtonElement;
			show.type = "button";
			show.dataset.poiShow = "1";
			actions.append(show);
		}
		const close = el("button", "cw__action", data.strings.close) as HTMLButtonElement;
		close.type = "button";
		close.dataset.poiClose = "1";
		actions.append(close);
		poiCard.append(actions);
		poiCard.hidden = false;
	};

	/* ---------- the hood preview ---------- */

	let previewKey: string | null = null;
	const hidePreview = () => {
		if (hoodPreview) hoodPreview.hidden = true;
		previewKey = null;
	};
	const showPreview = (key: string, point?: { x: number; y: number }) => {
		const hood = hoods.get(key);
		if (!hoodPreview || !hood || !stage) return;
		previewKey = key;
		hoodPreview.replaceChildren();
		hoodPreview.append(el("p", "cw__kicker", data.strings.area));
		hoodPreview.append(el("p", "cw__preview-name", hood.label));
		hoodPreview.append(
			el(
				"p",
				"cw__preview-count cw__num",
				`${formatNumber(hood.count, data.locale)} ${data.strings.homes} · ${formatNumber(hood.mapped, data.locale)} ${data.strings.areaMapped}`,
			),
		);
		if (hood.rangeLabel) {
			hoodPreview.append(el("p", "cw__preview-range cw__num", hood.rangeLabel));
			if (hood.rangeNote) hoodPreview.append(el("p", "cw__preview-note", hood.rangeNote));
		} else {
			hoodPreview.append(el("p", "cw__preview-note", data.strings.areaNoRange));
		}
		const open = el("button", "cw__preview-open", data.strings.openArea) as HTMLButtonElement;
		open.type = "button";
		open.dataset.previewOpen = key;
		hoodPreview.append(open);
		hoodPreview.hidden = false;
		const width = hoodPreview.offsetWidth || 220;
		const height = hoodPreview.offsetHeight || 120;
		const maxX = Math.max(safePad.left + 8, stage!.clientWidth - safePad.right - width - 8);
		const maxY = Math.max(safePad.top + 8, stage!.clientHeight - safePad.bottom - height - 8);
		const x = point ? Math.min(Math.max(point.x + 16, safePad.left + 8), maxX) : safePad.left + 8;
		const y = point ? Math.min(Math.max(point.y - 12, safePad.top + 8), maxY) : safePad.top + 64;
		hoodPreview.style.left = `${Math.round(x)}px`;
		hoodPreview.style.top = `${Math.round(y)}px`;
	};

	/* ---------- selection and scope ---------- */

	const urlNow = () => urlFor(state, new URL(window.location.href));
	const commitUrl = (mode: "push" | "replace") => {
		const url = urlNow();
		if (mode === "push") history.pushState({ city: state.city, hood: state.hood, home: state.home }, "", url);
		else history.replaceState(history.state ?? {}, "", url);
	};

	const renderRecord = (card: Card) => {
		renderSubject(card);
		renderAround(card);
		const railScroll = root.querySelector<HTMLElement>(".cw__rail-scroll");
		const row = root.querySelector<HTMLElement>(`[data-row][data-slug="${cssEscape(card.slug)}"]`);
		if (railScroll && row && !phone()) {
			const railRect = railScroll.getBoundingClientRect();
			const rowRect = row.getBoundingClientRect();
			const top = rowRect.top - railRect.top + railScroll.scrollTop;
			const bottom = top + rowRect.height;
			if (top < railScroll.scrollTop + 40) railScroll.scrollTo({ top: top - 40, behavior: "smooth" });
			else if (bottom > railScroll.scrollTop + railScroll.clientHeight - 8) railScroll.scrollTo({ top: bottom - railScroll.clientHeight + 8, behavior: "smooth" });
		}
		if (live) live.textContent = `${card.name} · ${card.price}`;
	};

	const syncChrome = () => {
		if (disposed) return;
		if (state.home) root.dataset.dev = state.home;
		else delete root.dataset.dev;
		if (state.hood) root.dataset.hood = state.hood;
		else delete root.dataset.hood;
		root.dataset.scope = state.scope;

		// The list is the neighbourhood's information; a city opens with its places, not with
		// its inventory, and a home is read through the preview and the record.
		const showRows = state.scope === "neighbourhood" || state.scope === "home";
		for (const row of rows) {
			const show = showRows && (!state.hood || row.dataset.hood === state.hood);
			row.hidden = !show;
			const isSelected = row.dataset.slug === state.home;
			row.classList.toggle("is-selected", isSelected);
			const link = row.querySelector<HTMLAnchorElement>("[data-row-link]");
			if (link) {
				if (isSelected) link.setAttribute("aria-current", "true");
				else link.removeAttribute("aria-current");
			}
		}
		if (listBlock) listBlock.hidden = !showRows;
		if (railHint) railHint.hidden = state.scope !== "city";
		const stepBar = root.querySelector<HTMLElement>("[data-step]");
		const stepPos = root.querySelector<HTMLElement>("[data-step-position]");
		if (stepBar) stepBar.hidden = !state.home;
		if (stepPos && state.home) {
			const visibleRows = rows.filter((row) => !row.hidden);
			const index = visibleRows.findIndex((row) => row.dataset.slug === state.home);
			if (index >= 0) stepPos.textContent = `${index + 1} / ${visibleRows.length}`;
		}
		const visible = rows.filter((row) => !row.hidden).length;
		const head = root.querySelector<HTMLElement>(".cw__list-head");
		if (head) {
			const label = head.querySelector("span");
			if (label) label.textContent = state.hood ? hoods.get(state.hood)?.label ?? state.hood : es ? "Toda la ciudad" : "The whole city";
			const count = head.querySelector("span.cw__num");
			if (count) count.textContent = formatNumber(visible, data.locale);
		}

		for (const chip of root.querySelectorAll<HTMLAnchorElement>(".cw__hood")) {
			const key = new URL(chip.href, window.location.href).searchParams.get("hood");
			const current = key ? key === state.hood : !state.hood;
			chip.classList.toggle("is-current", current);
			if (current) chip.setAttribute("aria-current", "page");
			else chip.removeAttribute("aria-current");
		}

		const hood = state.hood ? hoods.get(state.hood) : null;
		const card = state.home ? cards.get(state.home) : null;
		if (trailCity) trailCity.textContent = cityName;
		if (trailHood) {
			const showHood = Boolean(hood) && (state.scope === "neighbourhood" || state.scope === "home");
			trailHood.hidden = !showHood;
			if (showHood) trailHood.textContent = hood!.label;
			if (trailSep) trailSep.hidden = !showHood;
		}

		if (recordScroll) recordScroll.hidden = !state.home;
		if (recordEmpty) recordEmpty.hidden = Boolean(state.home) || Boolean(context?.classList.contains("is-open"));
		if (recordBack) {
			const showBack = state.scope === "home" && Boolean(state.home);
			recordBack.hidden = !showBack;
			if (showBack) recordBack.textContent = `← ${hood?.label ?? cityName}`;
		}

		if (stageScope) {
			const homeArea = state.hood ? hood?.label : card?.hood;
			stageScope.textContent =
				state.scope === "home" && card
					? `${homeArea ?? cityName} / ${card.name}`
					: state.scope === "neighbourhood" && hood
						? `${cityName} / ${hood.label}`
						: cityName;
		}
		if (stageBack) {
			const showBack = state.scope !== "city";
			stageBack.hidden = !showBack;
			if (showBack) {
				stageBack.textContent = `← ${state.scope === "home" ? (hood?.label ?? cityName) : cityName}`;
			}
		}
		if (stageNote) {
			if (state.scope === "neighbourhood") {
				const model = areaModel(viewBounds ?? undefined);
				const area = areaModel();
				stageNote.textContent =
					poiStatus === "loading"
						? data.strings.placesLoading
						: poiStatus === "unavailable"
							? data.strings.placesUnavailable
							: `${formatNumber(model.shown.length, data.locale)} ${data.strings.placesShown} · ${formatNumber(model.labels.length, data.locale)} ${data.strings.placesLabelled} · ${formatNumber(area.filtered.length, data.locale)} ${data.strings.placesAll}`;
			} else if (state.scope === "home") {
				stageNote.textContent = `${data.strings.nearbyLimit} · ${data.strings.straightLine}`;
			} else {
				stageNote.textContent = data.frameNote || data.strings.aroundNote;
			}
		}

		const placesOpen = root.classList.contains("is-places-open");
		const showPlaces = state.scope === "neighbourhood" && Boolean(state.hood);
		if (placesCard) {
			const wasHidden = placesCard.hidden;
			placesCard.hidden = !showPlaces || (phone() && !placesOpen);
			// Opening a scrolling paper surface over a WebGL canvas can leave a compositing
			// seam until the next frame; ask for that frame explicitly.
			if (wasHidden && !placesCard.hidden) requestAnimationFrame(() => map?.dispatchEvent(new CustomEvent("atlas:map-retry")));
		}
		const placesButton = root.querySelector<HTMLButtonElement>("[data-places-open]");
		if (placesButton) {
			placesButton.hidden = !(state.scope === "neighbourhood" && Boolean(state.hood));
			placesButton.setAttribute("aria-expanded", String(placesOpen));
		}
		// The dossier is only rebuilt when the surface that holds it is on screen: a journey
		// pass re-renders the record, not a hidden copy of the area's paper.
		if (showRows && !placesCard?.hidden) renderArea();
		renderPoiCard();
		renderTray();
		// A single state/selection notification for presentation adapters. Not per frame: only
		// committed state changes call syncChrome.
		root.dispatchEvent(
			new CustomEvent("atlas:workspace-state", {
				detail: {
					city: state.city,
					cityName,
					hood: state.hood,
					hoodLabel: state.hood ? hoods.get(state.hood)?.label ?? null : null,
					home: state.home,
					scope: state.scope,
					camera: state.camera,
					revision: state.revision,
					poi: state.poi,
				},
				bubbles: false,
			}),
		);
	};

	const commitHome = (slug: string, options: { history?: "push" | null; preservePosition?: boolean } = {}) => {
		const card = cards.get(slug);
		if (!card) return;
		const previous = state.home;
		const wasReading = Boolean(context?.classList.contains("is-open"));
		const keepScroll = options.preservePosition && recordScroll ? recordScroll.scrollTop : null;
		state = selectHome(state, slug, card.hoodKey);
		viewBounds = null;
		root.classList.remove("is-places-open");
		if (options.history === "push") commitUrl("push");
		hidePreview();
		placeShown = LIST_PAGE;
		// One selection is one record. The complete reading surface opens immediately; there
		// is no preview gate between the row and its facts, on desktop or on a phone.
		renderRecord(card);
		syncChrome();
		openReading();
		// A first selection starts at the top (or its remembered position). Stepping while the
		// record is open keeps the reader's place; the list scrolls the new current row instead.
		if (keepScroll !== null && recordScroll) {
			recordScroll.scrollTop = keepScroll;
		} else if (!wasReading && !options.preservePosition && previous !== slug && recordScroll) {
			recordScroll.scrollTop = readingPositions.get(slug) ?? 0;
		}
		// The camera is commanded after the reading surface has measured its ground, so the
		// selected pin is framed against the free map rather than the old full width.
		measure();
		if (!mapReady) {
			sendSelection();
			sendPois();
			return;
		}
		// Inside a neighbourhood a choice is one flight: a click, Next or a deep link points the
		// camera at that home and flies there on one curved leg, raising only that home's pin.
		// It does not walk the tour through the homes in between, so the reader is not taken
		// over five listings they did not choose. The record already names the chosen home; the
		// homes passed on the way do not steal it.
		const index = indexOfHome(slug);
		if (index >= 0) {
			// The map is told what is selected before the camera moves: the focused home, the
			// labels around it and the record are one selection, and a pose that arrives first
			// would have the map still reading the previous one.
			sendSelection();
			flyTo(index);
		} else {
			// A home without a pin, or one from another area, has no place on this tour: the
			// record still opens (the row exists), but there is no leg to fly.
			sendSelection({ camera: true, duration: 850 });
		}
		sendPois();
	};

	const stepHome = (delta: number) => {
		// A home without a pin has no destination to travel to; step over it rather than
		// pretending the camera moved.
		const visible = rows.filter((row) => !row.hidden && row.dataset.slug && cards.get(row.dataset.slug)?.lng !== null);
		if (visible.length < 2) return;
		const at = visible.findIndex((row) => row.dataset.slug === state.home);
		const next = visible[(at + delta + visible.length) % visible.length];
		// Next and Previous are the list's next home, but the camera's way there is a choice:
		// one direct flight, not a walk over everything between them.
		if (next?.dataset.slug) commitHome(next.dataset.slug, { history: "push", preservePosition: true });
	};

	const commitHood = (key: string, options: { history?: "push" | null } = {}) => {
		const hood = hoods.get(key);
		if (!hood) return;
		if (state.home && recordScroll) readingPositions.set(state.home, recordScroll.scrollTop);
		state = selectHood(state, key);
		viewBounds = null;
		if (options.history === "push") commitUrl("push");
		root.classList.remove("is-places-open");
		hidePreview();
		closeReading();
		placeShown = LIST_PAGE;
		measure();
		syncChrome();
		if (areaBody) areaBody.scrollTop = 0;
		ensurePois();
		// The neighbourhood arrives at its own frame, and the journey is armed there: the first
		// scroll is what starts the adventure, so selecting an area never chooses a home.
		syncJourney({ at: "area" });
		clearPins();
		if (mapReady) frameHood();
		sendSelection();
		sendPois();
	};

	const commitCity = (options: { history?: "push" | null } = {}) => {
		if (state.home && recordScroll) readingPositions.set(state.home, recordScroll.scrollTop);
		state = goCity(state);
		viewBounds = null;
		if (options.history === "push") commitUrl("push");
		root.classList.remove("is-places-open");
		hidePreview();
		closeReading();
		measure();
		syncChrome();
		syncJourney({ at: "area" });
		clearPins();
		if (mapReady) frameCity();
		sendSelection();
		sendPois();
	};

	const commitCloseHome = (options: { history?: "push" | null } = {}) => {
		if (!state.home) return;
		const closedSlug = state.home;
		const hadFocus = Boolean(context?.contains(document.activeElement));
		if (recordScroll) readingPositions.set(state.home, recordScroll.scrollTop);
		state = closeHome(state);
		viewBounds = null;
		if (options.history === "push") commitUrl("push");
		hidePreview();
		closeReading();
		measure();
		syncChrome();
		syncJourney({ at: "area" });
		clearPins();
		if (mapReady) {
			if (state.hood) frameHood();
			else frameCity();
		}
		sendSelection();
		sendPois();
		if (hadFocus) {
			requestAnimationFrame(() =>
				root.querySelector<HTMLAnchorElement>(`[data-row][data-slug="${cssEscape(closedSlug)}"] [data-row-link]`)?.focus({ preventScroll: true }),
			);
		}
	};

	const commitPoi = (id: string, options: { focus?: boolean } = {}) => {
		if (!poiPoints?.some((point) => point.id === id)) return;
		state = selectPoi(state, id);
		// The selected place must be in the source even when its name is a duplicate the map
		// subset collapses; sendPois includes it, then focus marks it.
		sendPois();
		syncChrome();
		focusPoiOnMap(id);
		if (options.focus) root.querySelector<HTMLButtonElement>(`[data-place="${cssEscape(id)}"]`)?.focus({ preventScroll: true });
	};

	const commitClosePoi = () => {
		if (!state.poi) return;
		state = closePoi(state);
		syncChrome();
		focusPoiOnMap(null);
		if (mapReady) {
			if (state.home) sendSelection({ camera: true });
			else if (state.hood) frameHood();
			else frameCity();
		}
	};

	/* ---------- the reading surface ---------- */

	// The selection is the reading. Opening it is a layout change, not a navigation: the map
	// is never rebuilt. Closing returns to the area/city list and leaves the record's scroll
	// position intact for the next visit to that home.
	const openReading = () => {
		if (!context || !state.home) return;
		context.classList.add("is-open");
		root.classList.add("is-reading");
		measure();
		map?.dispatchEvent(new CustomEvent("atlas:workspace-nudge"));
	};
	const closeReading = () => {
		if (!context) return;
		const wasOpen = context.classList.contains("is-open");
		context.classList.remove("is-open");
		root.classList.remove("is-reading");
		if (!wasOpen) return;
		measure();
		map?.dispatchEvent(new CustomEvent("atlas:workspace-nudge"));
	};
	// The lantern is a second way into the record it anchors: it brings the reading surface
	// forward and puts focus on its action, so a reader who clicked the light is at the listing.
	on(map, "atlas:reveal-activate", (event: any) => {
		const slug = event.detail?.slug;
		if (!slug || state.home !== slug) return;
		openReading();
		requestAnimationFrame(() => context?.querySelector<HTMLAnchorElement>(".cw__subject .cw__action--solid")?.focus({ preventScroll: true }));
	});
	on(root.querySelector("[data-sheet-close]"), "click", () => {
		if (state.home) commitCloseHome({ history: "push" });
		else closeReading();
	});
	// A presentation adapter (e.g. the focus view) can drive the same controller through one
	// command channel; it never owns a second state store, URL writer or camera.
	on(root, "atlas:workspace-command", (event: any) => {
		const detail = event.detail ?? {};
		const action = detail.action;
		if (action === "city") {
			const slug = detail.townSlug ? String(detail.townSlug) : data.city;
			if (slug === data.city) {
				if (state.hood || state.home) commitCity({ history: "push" });
				else if (mapReady) frameCity();
				return;
			}
			const url = new URL(window.location.href);
			url.searchParams.set("city", slug);
			url.searchParams.delete("hood");
			url.searchParams.delete("dev");
			void switchCity(url, "push", false);
			return;
		}
		if (action === "hood") {
			if (detail.key) commitHood(String(detail.key), { history: "push" });
			else commitCity({ history: "push" });
			return;
		}
		if (action === "home") {
			if (detail.slug) commitHome(String(detail.slug), { history: "push" });
			return;
		}
		if (action === "closeHome") {
			commitCloseHome({ history: "push" });
			return;
		}
		if (action === "overview") {
			if (recenter) recenter.hidden = true;
			if (state.scope === "city") frameCity();
			else commitCity({ history: "push" });
			return;
		}
		if (action === "recenter") {
			if (!recenter) return;
			recenter.hidden = true;
			if (state.home) {
				state = resumeFollowing(state);
				const index = indexOfHome(state.home);
				if (index >= 0) flyTo(index);
				else sendSelection({ camera: true });
			} else if (state.hood) frameHood();
			else frameCity();
			return;
		}
		if (action === "step") {
			stepHome(Number(detail.delta) || 1);
			return;
		}
		if (action === "follow") {
			if (state.home) {
				state = resumeFollowing(state);
				const index = indexOfHome(state.home);
				if (index >= 0) flyTo(index);
				else sendSelection({ camera: true });
			} else if (state.hood) frameHood();
			else frameCity();
		}
		if (action === "reframe") {
			// Replan once from the live pose (resize during travel, padding replan).
			if (state.home) {
				const index = indexOfHome(state.home);
				if (index >= 0) flyTo(index);
				else sendSelection({ camera: true });
			} else if (state.hood) frameHood();
			else frameCity();
		}
	});
	// A presentation adapter that changed the measured occluders asks for one fresh measure.
	on(root, "atlas:workspace-measure", () => {
		if (disposed) return;
		measure();
	});

	on(document, "keydown", (event: KeyboardEvent) => {
		if (event.key !== "Escape") return;
		// The reveal folds first: the card is a layer over the record, so Escape puts the card
		// away and leaves the home being read; a second Escape closes the record.
		if (root.dataset.reveal) {
			event.preventDefault();
			map?.dispatchEvent(new CustomEvent("atlas:reveal-fold"));
			return;
		}
		if (previewKey) {
			hidePreview();
			return;
		}
		if (state.poi) {
			commitClosePoi();
			return;
		}
		if (context?.classList.contains("is-open") || state.home) {
			commitCloseHome({ history: "push" });
			return;
		}
	});

	/* ---------- rows ---------- */

	for (const row of rows) {
		const link = row.querySelector<HTMLAnchorElement>("[data-row-link]");
		on(link, "click", (event: MouseEvent) => {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
			event.preventDefault();
			commitHome(row.dataset.slug!, { history: "push" });
		});
		on(link, "focus", () => {
			// Keyboard focus previews the record without moving the camera.
			if (row.dataset.slug && row.dataset.slug !== state.home) {
				const card = cards.get(row.dataset.slug);
				if (card) renderSubject(card);
			}
		});
	}

	// A hood chip is a real link; with the live map it changes scope in place. Without the
	// map, or on a server-filtered area page, the link loads the area as it always did.
	on(root, "click", (event: MouseEvent) => {
		const target = event.target as HTMLElement | null;
		// A keyboard activation reports detail 0. Rebuilding a control must not lose the
		// reader's place in it.
		const fromKeyboard = event.detail === 0;
		const link = target?.closest<HTMLAnchorElement>(".cw__hood");
		if (link) {
			// Every city card is on the page: the area can change in place even without a live
			// map. The camera is simply not asked to move.
			if (data.cardsScope !== "city") return;
			if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			const key = new URL(link.href, window.location.href).searchParams.get("hood");
			if (key) commitHood(key, { history: "push" });
			else commitCity({ history: "push" });
			return;
		}
		const category = target?.closest<HTMLButtonElement>("[data-category]");
		if (category) {
			const value = category.dataset.category!;
			if (value === "*") state = setCategories(state, null);
			else if (value === "none") state = setCategories(state, []);
			else if (state.categories === null) state = setCategories(state, [...new Set([...areaModel().counts.map((row) => row.category)])].filter((entry) => entry !== value));
			else if (state.categories.includes(value)) state = setCategories(state, state.categories.filter((entry) => entry !== value));
			else state = setCategories(state, [...state.categories, value]);
			placeShown = LIST_PAGE;
			sendPois();
			syncChrome();
			focusPoiOnMap(state.poi);
			if (fromKeyboard) root.querySelector<HTMLButtonElement>(`[data-category="${cssEscape(value)}"]`)?.focus({ preventScroll: true });
			return;
		}
		const place = target?.closest<HTMLButtonElement>("[data-place]");
		if (place) {
			commitPoi(place.dataset.place!, { focus: fromKeyboard });
			return;
		}
		if (target?.closest("[data-places-more]")) {
			placeShown += LIST_PAGE;
			renderArea();
			return;
		}
		if (target?.closest("[data-area-back]")) {
			commitCity({ history: "push" });
			return;
		}
		if (target?.closest("[data-record-back]")) {
			commitCloseHome({ history: "push" });
			if (fromKeyboard) stageBack?.focus({ preventScroll: true });
			return;
		}
		if (target?.closest("[data-stage-back]")) {
			if (state.scope === "home") commitCloseHome({ history: "push" });
			else commitCity({ history: "push" });
			return;
		}
		if (target?.closest("[data-poi-show]")) {
			const point = poiPoints?.find((entry) => entry.id === state.poi);
			if (point && mapReady) {
				map?.dispatchEvent(
					new CustomEvent("atlas:workspace-focus-point", {
						detail: { center: [point.lng, point.lat], zoom: Math.max(16, 15.6), pitch: phone() ? 40 : 50, duration: cameraDuration(650), explicit: true, revision: state.revision },
					}),
				);
			}
			return;
		}
		if (target?.closest("[data-poi-close]")) {
			commitClosePoi();
			return;
		}
		const openPreview = target?.closest<HTMLButtonElement>("[data-preview-open]");
		if (openPreview) {
			commitHood(openPreview.dataset.previewOpen!, { history: "push" });
			return;
		}
		if (target?.closest("[data-step-prev]")) {
			stepHome(-1);
			return;
		}
		if (target?.closest("[data-step-next]")) {
			stepHome(1);
			return;
		}
		if (target?.closest("[data-places-open]")) {
			root.classList.add("is-places-open");
			syncChrome();
			placesCard?.querySelector<HTMLButtonElement>("[data-places-close]")?.focus({ preventScroll: true });
			measure();
			return;
		}
		if (target?.closest("[data-places-close]")) {
			root.classList.remove("is-places-open");
			if (phone()) {
				syncChrome();
				root.querySelector<HTMLButtonElement>("[data-places-open]")?.focus({ preventScroll: true });
			} else commitCity({ history: "push" });
			return;
		}
		if (target?.closest("[data-trail-city]")) {
			if (state.scope === "city") {
				if (mapReady) frameCity();
			} else commitCity({ history: "push" });
			return;
		}
		if (target?.closest("[data-trail-hood]")) {
			if (state.scope === "home") commitCloseHome({ history: "push" });
			else if (mapReady) frameHood();
			return;
		}
	});

	// The map's own hover/focus paths. Both are previews; only a click commits.
	on(map, "atlas:hood-hover", (event: any) => {
		const key = event.detail?.key ?? null;
		if (!key) {
			hidePreview();
			return;
		}
		showPreview(key, event.detail?.point);
	});
	on(map, "atlas:hood-select", (event: any) => {
		if (event.detail?.key) commitHood(String(event.detail.key), { history: "push" });
	});
	on(map, "atlas:poi-select", (event: any) => {
		if (event.detail?.id !== undefined && event.detail?.id !== null) commitPoi(String(event.detail.id));
	});
	on(window, "atlas:select-property", (event: any) => {
		if (event.detail?.slug) commitHome(String(event.detail.slug), { history: "push" });
	});
	// A rail chip's hover or keyboard focus is the same preview as the map's, without a camera.
	for (const chip of root.querySelectorAll<HTMLAnchorElement>(".cw__hood")) {
		const keyOf = () => new URL(chip.href, window.location.href).searchParams.get("hood");
		on(chip, "pointerenter", () => {
			if (phone()) return;
			const key = keyOf();
			if (key) showPreview(key);
		});
		on(chip, "focusin", () => {
			const key = keyOf();
			if (key) showPreview(key);
		});
		on(chip, "pointerleave", hidePreview);
		on(chip, "focusout", (event: FocusEvent) => {
			if (!hoodPreview?.contains(event.relatedTarget as Node)) hidePreview();
		});
	}
	on(hoodPreview, "pointerleave", hidePreview);

	/* ---------- tabs ---------- */

	const tabs = [...root.querySelectorAll<HTMLButtonElement>("[data-tab]")];
	const panes = [...root.querySelectorAll<HTMLElement>("[data-pane]")];
	const activate = (key: string, focus = false) => {
		for (const tab of tabs) {
			const active = tab.dataset.tab === key;
			tab.setAttribute("aria-selected", active ? "true" : "false");
			tab.tabIndex = active ? 0 : -1;
			if (active && focus) tab.focus();
		}
		for (const pane of panes) pane.hidden = pane.dataset.pane !== key;
	};
	for (const tab of tabs) {
		on(tab, "click", () => activate(tab.dataset.tab!));
		on(tab, "keydown", (event: KeyboardEvent) => {
			if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
			const position = tabs.indexOf(tab);
			const next = tabs[(position + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
			activate(next.dataset.tab!, true);
		});
	}
	activate("home");

	/* ---------- comparison ---------- */

	const tray = root.querySelector<HTMLElement>("[data-tray]");
	const trayList = root.querySelector<HTMLElement>("[data-tray-list]");
	const trayCount = root.querySelector<HTMLElement>("[data-tray-count]");
	const dialog = root.querySelector<HTMLDialogElement>("[data-compare-dialog]");
	const compareBody = root.querySelector<HTMLElement>("[data-compare-body]");
	let compare: string[] = [];

	const renderTray = () => {
		if (!tray || !trayList || !trayCount) return;
		tray.hidden = compare.length === 0;
		trayCount.textContent = String(compare.length);
		trayList.replaceChildren();
		for (const slug of compare) {
			const card = cards.get(slug);
			if (!card) continue;
			const chip = el("span", "cw__tray-chip");
			chip.append(el("span", undefined, card.name));
			const remove = el("button", "cw__tray-remove") as HTMLButtonElement;
			remove.type = "button";
			remove.setAttribute("aria-label", `${data.strings.compareRemove} · ${card.name}`);
			remove.textContent = "×";
			remove.addEventListener("click", () => toggleCompare(slug));
			chip.append(remove);
			trayList.append(chip);
		}
		for (const button of root.querySelectorAll<HTMLButtonElement>("[data-compare-add]")) {
			const active = compare.includes(button.dataset.compareAdd!);
			button.setAttribute("aria-pressed", active ? "true" : "false");
			// The row's small button is a symbol; the record's is a named action.
			if (button.classList.contains("cw__row-compare")) button.textContent = active ? "−" : "+";
		}
	};

	const toggleCompare = (slug: string) => {
		const position = compare.indexOf(slug);
		if (position >= 0) compare.splice(position, 1);
		else if (compare.length >= 3) {
			if (live) live.textContent = data.strings.compareFull;
			return;
		} else compare.push(slug);
		renderTray();
	};

	// The buttons live in rows and in the record's header, and the record is re-rendered on
	// every selection: one delegated listener keeps them all working.
	on(root, "click", (event: MouseEvent) => {
		const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-compare-add]");
		if (!button) return;
		event.preventDefault();
		toggleCompare(button.dataset.compareAdd!);
	});

	const renderCompare = () => {
		if (!compareBody) return;
		compareBody.replaceChildren();
		if (compare.length === 0) {
			compareBody.append(el("p", "cw__note", data.strings.compareEmpty));
			return;
		}
		const table = el("table", "cw__compare-table");
		const head = el("thead");
		const headRow = el("tr");
		headRow.append(el("th", undefined, ""));
		for (const slug of compare) headRow.append(el("th", undefined, cards.get(slug)?.name ?? slug));
		head.append(headRow);
		table.append(head);
		const body = el("tbody");
		const rowsFor: [string, (card: Card) => string | null][] = [
			[es ? "Colonia" : "Neighbourhood", (card) => card.hood ?? data.strings.noHood],
			[es ? "Precio" : "Price", (card) => card.price],
			[es ? "Estado" : "Price state", (card) => card.stateNote || (es ? "Vigente" : "Current")],
			[es ? "Superficie" : "Size", (card) => card.facts.find((fact) => fact.label === (es ? "Superficie" : "Size"))?.value ?? null],
			[es ? "Recámaras" : "Bedrooms", (card) => card.facts.find((fact) => fact.label === (es ? "Recámaras" : "Bedrooms"))?.value ?? null],
			[es ? "Entrega" : "Delivery", (card) => card.facts.find((fact) => fact.label === (es ? "Entrega" : "Delivery"))?.value ?? null],
			[es ? "Desarrollador" : "Developer", (card) => card.developer],
			[es ? "Precio por m²" : "Price per m²", (card) => card.perSqm],
		];
		for (const [label, read] of rowsFor) {
			const row = el("tr");
			row.append(el("th", undefined, label));
			for (const slug of compare) {
				const card = cards.get(slug);
				row.append(el("td", "cw__num", (card && read(card)) || "—"));
			}
			body.append(row);
		}
		table.append(body);
		compareBody.append(table);
	};

	on(root.querySelector("[data-tray-open]"), "click", () => {
		renderCompare();
		dialog?.showModal();
	});
	on(root.querySelector("[data-compare-close]"), "click", () => dialog?.close());
	on(dialog, "click", (event: MouseEvent) => {
		if (event.target === dialog) dialog?.close();
	});

	/* ---------- history ---------- */

	on(window, "popstate", () => {
		const params = new URLSearchParams(window.location.search);
		if ((params.get("city") ?? "") !== data.city) return;
		if (data.cardsScope === "hood") return;
		const hoodParam = params.get("hood");
		const devParam = params.get("dev");
		let hood = hoodParam && index.hoods.includes(hoodParam) ? hoodParam : null;
		const home = devParam && index.homes.includes(devParam) ? devParam : null;
		// A pair that disagrees resolves to the home's own area; a URL with no area keeps none.
		if (hood && home) {
			const owner = index.homeHood[home] ?? null;
			if (owner !== hood) hood = owner;
		}
		const parsed = { hood, home };
		state = {
			...state,
			hood: parsed.hood,
			home: parsed.home,
			poi: null,
			scope: parsed.home ? "home" : parsed.hood ? "neighbourhood" : "city",
			camera: "following",
			revision: state.revision + 1,
		};
		viewBounds = null;
		hidePreview();
		closeReading();
		if (parsed.home) {
			const card = cards.get(parsed.home);
			if (card) renderRecord(card);
		}
		syncChrome();
		if (parsed.home) openReading();
		else closeReading();
		if (parsed.hood) ensurePois();
		// A history step is a deliberate choice: the path is rebuilt, and the home is flown to
		// on one leg — unless the step changes the area, which is a new scope and starts at its
		// own frame.
		const walked = parsed.home ? syncJourney() : syncJourney({ at: "area" });
		if (mapReady) {
			if (parsed.home && walked && indexOfHome(parsed.home) >= 0) {
				flyTo(indexOfHome(parsed.home));
			} else if (parsed.home) sendSelection({ camera: true });
			else if (parsed.hood) frameHood();
			else frameCity();
		}
		sendSelection();
	});

	/* ---------- boot ---------- */

	const adopt = () => {
		if (mapReady) return;
		mapReady = true;
		// A measurement taken before the map listened is not a measurement it has: the safe
		// area is sent once more now that there is a map to receive it.
		lastPad = "";
		measure();
		syncChrome();
		if (scopeOf(state) === "neighbourhood") {
			ensurePois();
			syncJourney({ at: "area" });
			frameHood();
			sendSelection();
			return;
		}
		if (scopeOf(state) === "home" && state.home) {
			// A home link opens at its own stop on the path: the journey is armed there, so the
			// first scroll in either direction continues from that home. The selection is told to
			// the map before the pose: the reveal reads the settled pose for the home that is
			// already selected, rather than meeting a pose with no subject (R7).
			if (syncJourney()) {
				sendSelection();
				sendPose(poseAt(progress), { travelling: false, final: true });
				return;
			}
			sendSelection({ camera: true });
			return;
		}
		// The screen opens on the city: the selected home is marked, not framed. Clicking a
		// home is what moves the camera, so the first view stays an overview.
		sendSelection();
		frameCity();
	};

	// A city change keeps the live map and mounts this controller on it. The map is already
	// ready, so the new city can be framed now rather than after the dynamic import's
	// microtask: a slow frame must not leave the previous city's camera on screen.
	if (map?.dataset.atlasReady === "1" || map?.dataset.atlasLive === "1") adopt();

	import("./map-client").then(({ activateMap }) => {
		if (!map) return;
		on(map, "atlas:map-ready", adopt);
		on(map, "atlas:map-live", () => {
			const delay = root.querySelector<HTMLElement>("[data-map-delay]");
			if (delay) delay.hidden = true;
		});
		activateMap(map)
			.then(() => {
				// A city change keeps the live map, so its style event happened before this
				// controller existed; it still has to state what the new city shows.
				if (map.dataset.atlasReady === "1" || map.dataset.atlasLive === "1") adopt();
			})
			.catch((error) => {
				// The still and the record stay; the page is usable without the live map.
				console.warn("[atlas] map activation failed", error);
				map.classList.add("is-still-only");
			});
	});

	if (state.home) {
		const card = cards.get(state.home);
		if (card) renderRecord(card);
	}
	syncChrome();
	if (state.home) openReading();
	if (state.home) history.replaceState(history.state ?? {}, "", urlNow());
	renderTray();

	const snapshot = () => ({
		city: state.city,
		cityName,
		hood: state.hood,
		hoodLabel: state.hood ? hoods.get(state.hood)?.label ?? null : null,
		home: state.home,
		scope: state.scope,
		camera: state.camera,
		revision: state.revision,
		poi: state.poi,
		locale: data.locale,
		cards: cardList.map((card) => ({ slug: card.slug, name: card.name, hoodKey: card.hoodKey, hoodLabel: card.hood, lng: card.lng, lat: card.lat, href: card.href })),
		hoods: data.hoods.map((hood) => ({ key: hood.key, label: hood.label, centroid: hood.centroid })),
		center: data.center,
	});
	(root as any).__atlasWorkspaceApi = {
		state: snapshot,
		command: (detail: any) => root.dispatchEvent(new CustomEvent("atlas:workspace-command", { detail })),
		measure: () => measure(),
	};
	root.dispatchEvent(new CustomEvent("atlas:workspace-mounted", { detail: snapshot(), bubbles: false }));
	(window as any).__atlasWorkspace = () => {
		disposed = true;
		if (journeyFrame) cancelAnimationFrame(journeyFrame);
		journeyFrame = 0;
		for (const cleanup of cleanups.splice(0)) cleanup();
		stageObserver?.disconnect();
		delete (root as any).__atlasWorkspaceApi;
	};
}

/* ---------- changing city ---------- */

/**
 * A city is a view of the same catalogue, not a new document.
 *
 * The previous behaviour was a full navigation: the map was torn down and built again, so a
 * city change downloaded another page, rebuilt the WebGL context and re-read the tiles it had
 * already shown. Here the running map is carried into the new rail and record, so only the
 * city's own drawings change. The page is still server-rendered: the new fragments come from
 * the same HTML the link would have loaded, which keeps one source for what a city is.
 *
 * Without JavaScript, or before the live map exists, the link is an ordinary link.
 */
const cityPages = new Map<string, Promise<string>>();

function cityPage(url: string) {
	const pending = cityPages.get(url);
	if (pending) return pending;
	const request = fetch(url, { headers: { accept: "text/html" }, credentials: "same-origin" }).then((response) => {
		if (!response.ok) throw new Error(`city ${response.status}`);
		return response.text();
	});
	const guarded = request.catch((error) => {
		cityPages.delete(url);
		throw error;
	});
	cityPages.set(url, guarded);
	return guarded;
}

let switchingCity = false;
/** A choice made while another page was still arriving: the last one wins, none is dropped. */
let pendingCity: { url: URL; mode: "push" | "replace" | "none"; keyboard: boolean } | null = null;

async function switchCity(url: URL, mode: "push" | "replace" | "none", keyboard: boolean) {
	const root = document.querySelector<HTMLElement>("[data-workspace]");
	const liveMap = root?.querySelector<HTMLElement>("[data-map]");
	if (!root || !liveMap) return;
	if (switchingCity) {
		pendingCity = { url, mode, keyboard };
		return;
	}
	if (viewKey(url) === currentView()) return;
	switchingCity = true;
	root.setAttribute("aria-busy", "true");
	try {
		const html = await cityPage(url.toString());
		const page = new DOMParser().parseFromString(html, "text/html");
		const next = page.querySelector<HTMLElement>("[data-workspace]");
		const nextMap = next?.querySelector<HTMLElement>("[data-map]");
		const raw = nextMap?.querySelector("[data-map-data]")?.textContent;
		if (!next || !nextMap || !raw || !next.dataset.city) throw new Error("city page is not a workspace");
		// A requested city or area the catalogue does not publish is a server answer, not
		// ours to swap: the URL and the page would disagree.
		if (next.dataset.city !== url.searchParams.get("city")) throw new Error("city page is a different city");
		if ((next.dataset.hood || "") !== (url.searchParams.get("hood") || "")) throw new Error("city page is a different area");
		const payload = JSON.parse(raw);
		// The new page's map figure goes, its inline still-drawing script with it; the live
		// canvas takes its place before the next frame, so the GL context is never rebuilt.
		nextMap.remove();
		const children = [...next.children];
		liveMap.remove();
		root.replaceChildren(...children);
		root.querySelector("[data-stage]")?.prepend(liveMap);
		root.dataset.city = next.dataset.city;
		// The rail's scope is a property of the page that was just adopted, not of the page
		// that was left: a city page holds every card and can change area in place.
		if (next.dataset.cardsScope) root.dataset.cardsScope = next.dataset.cardsScope;
		// The adopted page also owns how deep it opens. Leaving an area page for the city must
		// not carry the area's boot scope onto the city.
		if (next.dataset.bootScope) root.dataset.bootScope = next.dataset.bootScope;
		if (next.dataset.dev) root.dataset.dev = next.dataset.dev;
		else delete root.dataset.dev;
		if (next.dataset.hood) root.dataset.hood = next.dataset.hood;
		else delete root.dataset.hood;
		if (mode === "push") history.pushState({ city: root.dataset.city }, "", url.toString());
		else if (mode === "replace") history.replaceState(history.state ?? {}, "", url.toString());
		liveMap.dispatchEvent(new CustomEvent("atlas:workspace-city", { detail: { payload } }));
		initWorkspace();
		// The new city starts at the top of its list, and the record starts at its photograph.
		root.querySelector<HTMLElement>(".cw__rail-scroll")?.scrollTo({ top: 0 });
		root.querySelector<HTMLElement>(".cw__context-scroll")?.scrollTo({ top: 0 });
		const live = root.querySelector<HTMLElement>("[data-live]");
		const name = root.querySelector<HTMLElement>(".cw__city")?.textContent;
		if (live && name) live.textContent = name;
		// A pointer left the focus on the chip it clicked; a keyboard user needs it moved.
		if (keyboard) root.querySelector<HTMLElement>(".cw__city-chip.is-current")?.focus({ preventScroll: true });
	} catch {
		// Anything unexpected is the old page: let the link do what it always did.
		window.location.href = url.toString();
	} finally {
		switchingCity = false;
		document.querySelector<HTMLElement>("[data-workspace]")?.removeAttribute("aria-busy");
		const next = pendingCity;
		pendingCity = null;
		if (next) void switchCity(next.url, next.mode, next.keyboard);
	}
}

const viewTarget = (event: Event) => (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>(".cw__city-chip, .cw__hood") ?? null;

// The same page, a different city or area: that is ours to change in place.
const sameCityPage = (url: URL) => url.origin === window.location.origin && url.pathname === window.location.pathname;

/** A view is a city and, inside it, an area; the chosen home is not part of what is loaded. */
const viewKey = (url: URL) => `${url.searchParams.get("city") ?? ""}::${url.searchParams.get("hood") ?? ""}`;

const currentView = () => viewKey(new URL(window.location.href));

const inPlaceAreas = () => document.querySelector<HTMLElement>("[data-workspace]")?.dataset.cardsScope === "city";

document.addEventListener("click", (event) => {
	if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	const link = viewTarget(event);
	const map = document.querySelector<HTMLElement>("[data-map]");
	if (!link || !map?.classList.contains("is-live")) return;
	// With every city card on the page, the controller changes area in place.
	if (link.classList.contains("cw__hood") && inPlaceAreas()) return;
	const url = new URL(link.href, window.location.href);
	if (!sameCityPage(url)) return;
	if (viewKey(url) === currentView()) {
		// The current view is not a new subject: nothing to load, nothing to announce.
		event.preventDefault();
		return;
	}
	event.preventDefault();
	void switchCity(url, "push", event.detail === 0);
});

// No speculative city page is fetched on hover. A city switch reads the page the click names,
// then coalesces rapid choices; on Save-Data there is nothing extra to suppress.

// Back and forward: the history entry names the city and area it returns to. An area change
// on a page that holds every city card is applied in place by the controller; a server-filtered
// area page is a page swap, as it always was.
window.addEventListener("popstate", () => {
	const map = document.querySelector<HTMLElement>("[data-map]");
	if (!map?.classList.contains("is-live")) return;
	const url = new URL(window.location.href);
	if (!url.searchParams.get("city") || viewKey(url) === currentView()) return;
	if (inPlaceAreas()) return;
	void switchCity(url, "none", false);
});
