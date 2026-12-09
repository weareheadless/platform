/**
 * The workspace's state, as pure functions.
 *
 * One place decides what a URL means, what a selection replaces, where an area's published
 * homes are, and which places are drawn. No DOM, no fetch, no map: the controller applies the
 * result, so the rules can be tested without a browser and every city uses the same rules.
 *
 * A tenant or a city is data, never a branch: nothing here knows a place by name.
 */

export type Scope = "city" | "neighbourhood" | "home";
export type CameraMode = "following" | "manual";

export type WorkspaceState = {
	/** The catalogue city this page is showing, by slug. */
	city: string;
	/** The exact catalogue neighbourhood, by canonical key, or null for the whole city. */
	hood: string | null;
	/** The home open in the record, by slug, or null. */
	home: string | null;
	/** The selected place (POI), by its layer id, or null. It never owns the camera. */
	poi: string | null;
	/** Selected POI categories; null means every published category. */
	categories: string[] | null;
	/** The depth the record and the breadcrumb are in. The camera may still be wider. */
	scope: Scope;
	camera: CameraMode;
	/** Bumped by navigation/selection. An async answer from an older revision is stale. */
	revision: number;
};

export type HoodCard = {
	slug: string;
	hoodKey: string | null;
	lng: number | null;
	lat: number | null;
	priceAmount: number | null;
	priceCurrency: string | null;
	/** The price view's state: fresh, stale, expired or unknown. */
	state: string;
};

export type HoodRange = { min: number; max: number; currency: string; n: number };

export type HoodSummary = {
	key: string;
	label: string;
	count: number;
	mapped: number;
	priced: number;
	centroid: [number, number] | null;
	bounds: [[number, number], [number, number]] | null;
	range: HoodRange | null;
};

export type PoiPoint = {
	id: string;
	lng: number;
	lat: number;
	name: string | null;
	category: string;
};

export const emptyState = (city: string): WorkspaceState => ({
	city,
	hood: null,
	home: null,
	poi: null,
	categories: null,
	scope: "city",
	camera: "following",
	revision: 0,
});

/**
 * The state a page opens in. A server-rendered area page is already at that area; a home in
 * the record does not by itself zoom the camera to it, so the opening view stays the context.
 * A URL that names a home explicitly is the exception: a shared link opens that home, the same
 * state a click on it produces.
 */
export function bootState(city: string, hood: string | null, home: string | null, scope?: Scope): WorkspaceState {
	return {
		...emptyState(city),
		hood,
		home,
		scope: scope ?? (hood ? "neighbourhood" : "city"),
	};
}

/** The scope the record and the breadcrumb are in. A POI is an overlay, not a scope. */
export function scopeOf(state: Pick<WorkspaceState, "scope">): Scope {
	return state.scope;
}

/** City select clears the incompatible area, home and place. */
export function goCity(state: WorkspaceState): WorkspaceState {
	return { ...state, hood: null, home: null, poi: null, scope: "city", camera: "following", revision: state.revision + 1 };
}

/** Area select clears an incompatible home and place and frames that area. */
export function selectHood(state: WorkspaceState, key: string): WorkspaceState {
	return { ...state, hood: key, home: null, poi: null, scope: "neighbourhood", camera: "following", revision: state.revision + 1 };
}

/**
 * Home select preserves the area that is open. From the city it does not open an area just
 * because the home has one: the record names the neighbourhood, and the city stays the
 * context. Closing the record therefore returns to what was open.
 */
export function selectHome(state: WorkspaceState, slug: string, _hoodKey: string | null = null): WorkspaceState {
	return {
		...state,
		home: slug,
		poi: null,
		scope: "home",
		camera: "following",
		revision: state.revision + 1,
	};
}

/** A place selection does not destroy the home or the area. */
export function selectPoi(state: WorkspaceState, id: string): WorkspaceState {
	return { ...state, poi: id, revision: state.revision + 1 };
}

export function closePoi(state: WorkspaceState): WorkspaceState {
	return { ...state, poi: null, revision: state.revision + 1 };
}

/** Closing the record returns to its area, not to an unrelated city reset. */
export function closeHome(state: WorkspaceState): WorkspaceState {
	return {
		...state,
		home: null,
		poi: null,
		scope: state.hood ? "neighbourhood" : "city",
		camera: "following",
		revision: state.revision + 1,
	};
}

/** A manual gesture cancels following; it is not navigation, so it does not invalidate data. */
export function markManual(state: WorkspaceState): WorkspaceState {
	return state.camera === "manual" ? state : { ...state, camera: "manual" };
}

/** An explicit selection or recenter resumes following. */
export function resumeFollowing(state: WorkspaceState): WorkspaceState {
	return { ...state, camera: "following", revision: state.revision + 1 };
}

export function setCategories(state: WorkspaceState, categories: string[] | null): WorkspaceState {
	return { ...state, categories };
}

/** A response is only applied when no newer navigation happened while it was in flight. */
export function acceptsResponse(requestRevision: number, currentRevision: number): boolean {
	return requestRevision === currentRevision;
}

/**
 * Read a URL into state. A value the catalogue does not publish is dropped rather than
 * guessed. `poi` and `categories` have no query representation in this phase; they are
 * session state only.
 */
export function parseState(
	params: URLSearchParams,
	index: { city: string; hoods: string[]; homes: string[]; homeHood: Record<string, string | null> },
): { state: WorkspaceState; corrected: boolean } {
	let corrected = false;
	const hoodParam = params.get("hood");
	const devParam = params.get("dev");
	let hood = hoodParam && index.hoods.includes(hoodParam) ? hoodParam : null;
	if (hoodParam && !hood) corrected = true;
	const home = devParam && index.homes.includes(devParam) ? devParam : null;
	if (devParam && !home) corrected = true;
	// A home owns its area: a mismatched pair resolves to the home's, not to an error.
	if (home) {
		const owner = index.homeHood[home] ?? null;
		if (owner !== hood) corrected = true;
		hood = owner;
	}
	return { state: { ...emptyState(index.city), hood, home }, corrected };
}

/** The canonical URL for a state: city, area and home; nothing about the camera. */
export function urlFor(state: Pick<WorkspaceState, "city" | "hood" | "home">, current: URL): string {
	const url = new URL(current.href);
	const set = (key: string, value: string | null) => {
		if (value) url.searchParams.set(key, value);
		else url.searchParams.delete(key);
	};
	set("city", state.city);
	set("hood", state.hood);
	set("dev", state.home);
	url.hash = "";
	return `${url.pathname}${url.search}`;
}

export function sameSelection(a: WorkspaceState, b: WorkspaceState): boolean {
	return a.city === b.city && a.hood === b.hood && a.home === b.home && a.poi === b.poi;
}

/* ---------------------------------------------------------------------------------------
 * Areas
 * ------------------------------------------------------------------------------------- */

const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);

function percentile(values: number[], p: number): number {
	const sorted = [...values].sort((a, b) => a - b);
	if (sorted.length === 1) return sorted[0]!;
	const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
	return sorted[index]!;
}

/**
 * The box the published homes of an area occupy. With enough homes the 10th–90th percentile
 * is used so one outlier cannot frame half a municipality; the count of homes outside it is
 * the caller's to state. This is an approximate area cue, never a surveyed boundary.
 */
export function areaBounds(cards: Pick<HoodCard, "lng" | "lat">[], padRatio = 0.14): [[number, number], [number, number]] | null {
	const mapped = cards.filter((card): card is { lng: number; lat: number } => finite(card.lng) && finite(card.lat));
	if (!mapped.length) return null;
	const lngs = mapped.map((card) => card.lng);
	const lats = mapped.map((card) => card.lat);
	const usePercentile = mapped.length >= 5;
	const west = usePercentile ? percentile(lngs, 0.1) : Math.min(...lngs);
	const east = usePercentile ? percentile(lngs, 0.9) : Math.max(...lngs);
	const south = usePercentile ? percentile(lats, 0.1) : Math.min(...lats);
	const north = usePercentile ? percentile(lats, 0.9) : Math.max(...lats);
	const padX = Math.max((east - west) * padRatio, 0.0012);
	const padY = Math.max((north - south) * padRatio, 0.0012);
	return [
		[west - padX, south - padY],
		[east + padX, north + padY],
	];
}

/**
 * One summary per canonical neighbourhood. The price range is only stated where the data
 * supports it: at least three published, non-expired prices in one currency. Anything less
 * keeps the count and says the range is not stated.
 */
export function hoodSummaries(cards: HoodCard[], labels: Map<string, string>): HoodSummary[] {
	const groups = new Map<string, HoodCard[]>();
	for (const card of cards) {
		if (!card.hoodKey) continue;
		const group = groups.get(card.hoodKey) ?? [];
		group.push(card);
		groups.set(card.hoodKey, group);
	}
	const rows: HoodSummary[] = [];
	for (const [key, group] of groups) {
		const mapped = group.filter((card) => finite(card.lng) && finite(card.lat));
		const centroid: [number, number] | null = mapped.length
			? [
					mapped.reduce((sum, card) => sum + card.lng!, 0) / mapped.length,
					mapped.reduce((sum, card) => sum + card.lat!, 0) / mapped.length,
				]
			: null;
		const priced = group.filter(
			(card) => finite(card.priceAmount) && card.priceCurrency && card.state !== "expired" && card.state !== "unknown",
		);
		const currencies = new Set(priced.map((card) => card.priceCurrency!));
		const range: HoodRange | null =
			priced.length >= 3 && currencies.size === 1
				? {
						min: Math.min(...priced.map((card) => card.priceAmount!)),
						max: Math.max(...priced.map((card) => card.priceAmount!)),
						currency: [...currencies][0]!,
						n: priced.length,
					}
				: null;
		rows.push({
			key,
			label: labels.get(key) ?? key,
			count: group.length,
			mapped: mapped.length,
			priced: priced.length,
			centroid,
			bounds: areaBounds(group),
			range,
		});
	}
	return rows.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/* ---------------------------------------------------------------------------------------
 * Places
 * ------------------------------------------------------------------------------------- */

export function within(bounds: [[number, number], [number, number]] | null, lng: number, lat: number): boolean {
	if (!bounds) return false;
	return lng >= bounds[0][0] && lng <= bounds[1][0] && lat >= bounds[0][1] && lat <= bounds[1][1];
}

export function poisInBounds(points: PoiPoint[], bounds: [[number, number], [number, number]] | null): PoiPoint[] {
	if (!bounds) return [];
	return points.filter((point) => within(bounds, point.lng, point.lat));
}

export function metresBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const radius = 6371000;
	const toRad = (value: number) => (value * Math.PI) / 180;
	const dLat = toRad(lat2 - lat1);
	const dLng = toRad(lng2 - lng1);
	const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
	return 2 * radius * Math.asin(Math.sqrt(a));
}

export function categoryCounts(points: PoiPoint[]): { category: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const point of points) counts.set(point.category, (counts.get(point.category) ?? 0) + 1);
	return [...counts.entries()]
		.map(([category, count]) => ({ category, count }))
		.sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/**
 * The curated map subset: nearest first, one place per duplicate, and a round over the
 * categories so a dense category cannot fill the screen alone. Deterministic for a given
 * input: ties break on id.
 */
export function rankPois(
	points: PoiPoint[],
	origin: { lng: number; lat: number },
	categories: string[] | null,
	limit: number,
	mustInclude: string[] = [],
): PoiPoint[] {
	const allowed = categories === null ? null : new Set(categories);
	const seen = new Set<string>();
	const rows: { point: PoiPoint; metres: number }[] = [];
	for (const point of points) {
		if (allowed && !allowed.has(point.category)) continue;
		const metres = metresBetween(origin.lat, origin.lng, point.lat, point.lng);
		const key = point.name ? `n:${normalize(point.name)}` : `c:${point.category}:${Math.round(metres / 40)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		rows.push({ point, metres });
	}
	rows.sort((a, b) => a.metres - b.metres || a.point.id.localeCompare(b.point.id));
	const picked: PoiPoint[] = [];
	const used = new Set<string>();
	// The labels the controller chose are never squeezed out of the map subset by a dense
	// category: they are the few facts the frame is meant to state.
	const byId = new Map(rows.map((row) => [row.point.id, row]));
	for (const id of mustInclude) {
		const row = byId.get(id);
		if (!row || used.has(id)) continue;
		used.add(id);
		picked.push(row.point);
		if (picked.length >= limit) return picked;
	}
	const byCategory = new Map<string, { point: PoiPoint; metres: number }[]>();
	for (const row of rows) {
		if (used.has(row.point.id)) continue;
		const group = byCategory.get(row.point.category) ?? [];
		group.push(row);
		byCategory.set(row.point.category, group);
	}
	// Rarest categories first: they are the ones a nearest-only cut would drop entirely.
	const queues = [...byCategory.entries()]
		.sort((a, b) => a[1].length - b[1].length || a[0].localeCompare(b[0]))
		.map(([, group]) => group);
	while (picked.length < limit && queues.some((queue) => queue.length > 0)) {
		for (const queue of queues) {
			if (picked.length >= limit) break;
			const next = queue.shift();
			if (next) picked.push(next.point);
		}
	}
	return picked;
}

/**
 * The few place labels a frame states: the focused place first, then the nearest to the
 * origin, with the same duplicate collapse as the map subset. Deterministic.
 */
export function labelPois(
	points: PoiPoint[],
	origin: { lng: number; lat: number },
	categories: string[] | null,
	limit: number,
	focused: string | null = null,
): PoiPoint[] {
	const allowed = categories === null ? null : new Set(categories);
	const seen = new Set<string>();
	const rows: { point: PoiPoint; metres: number }[] = [];
	for (const point of points) {
		if (allowed && !allowed.has(point.category)) continue;
		const metres = metresBetween(origin.lat, origin.lng, point.lat, point.lng);
		const key = point.name ? `n:${normalize(point.name)}` : `c:${point.category}:${Math.round(metres / 40)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		rows.push({ point, metres });
	}
	rows.sort((a, b) => a.metres - b.metres || a.point.id.localeCompare(b.point.id));
	const picked: PoiPoint[] = [];
	if (focused) {
		// The selected place is labelled even when its name is a duplicate the map subset
		// collapses: it is the one place the reader is looking at.
		const selected = points.find((point) => point.id === focused && (!allowed || allowed.has(point.category)));
		if (selected) picked.push(selected);
	}
	for (const row of rows) {
		if (picked.length >= limit) break;
		if (picked.some((point) => point.id === row.point.id)) continue;
		picked.push(row.point);
	}
	return picked.slice(0, limit);
}

/** Which homes state a price on the map: the nearest published prices, deterministic. */
export function homeLabels(cards: HoodCard[], origin: { lng: number; lat: number }, limit: number, exclude: string | null = null): string[] {
	const rows = cards
		.filter(
			(card) =>
				card.slug !== exclude &&
				finite(card.lng) &&
				finite(card.lat) &&
				finite(card.priceAmount) &&
				card.state !== "expired" &&
				card.state !== "unknown",
		)
		.map((card) => ({ slug: card.slug, metres: metresBetween(origin.lat, origin.lng, card.lat!, card.lng!) }))
		.sort((a, b) => a.metres - b.metres || a.slug.localeCompare(b.slug));
	return rows.slice(0, limit).map((row) => row.slug);
}
