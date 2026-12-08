/**
 * The homepage's selection state, as pure functions.
 *
 * One place decides what a URL means, what a new selection replaces, and which value is
 * exact. No DOM, no fetch, no map: the controller applies the result, so the rules can be
 * tested without a browser.
 */
export type DiscoveryState = {
	/** The city block being browsed, by catalogue slug. */
	city: string | null;
	/** The exact catalogue neighbourhood, or null for the whole city. */
	neighbourhood: string | null;
	/** The property open in the inspector, or null. */
	property: string | null;
	/** How many result rows the reader has asked to see. */
	shown: number;
};

export type CatalogueIndex = {
	cities: string[];
	/** City slug → its exact neighbourhood names. */
	hoods: Record<string, string[]>;
	/** Property slug → the city slug that owns it. */
	propertyCity: Record<string, string>;
};

export const PAGE = 8;

export const emptyState = (): DiscoveryState => ({ city: null, neighbourhood: null, property: null, shown: PAGE });

/**
 * Read a URL into state. A value that is not in the catalogue is dropped rather than
 * guessed; a property owns its city, so a mismatched pair resolves to the property's city.
 */
export function parseState(params: URLSearchParams, index: CatalogueIndex): { state: DiscoveryState; corrected: boolean } {
	let city = params.get("city");
	let neighbourhood = params.get("neighbourhood");
	let property = params.get("property");
	let corrected = false;

	if (city && !index.cities.includes(city)) {
		city = null;
		corrected = true;
	}
	if (property) {
		const owner = index.propertyCity[property];
		if (owner && !city) {
			city = owner;
		} else if (owner && city !== owner) {
			// A property owns its city: a mismatched pair resolves to the property's.
			city = owner;
			corrected = true;
		}
	}
	if (neighbourhood) {
		if (!city || !(index.hoods[city] ?? []).includes(neighbourhood)) {
			neighbourhood = null;
			corrected = true;
		}
	}
	return { state: { city, neighbourhood, property, shown: PAGE }, corrected };
}

/** A neighbourhood replaces the current one and closes an incompatible property. */
export function selectNeighbourhood(state: DiscoveryState, city: string, neighbourhood: string | null): DiscoveryState {
	return { city, neighbourhood, property: null, shown: PAGE };
}

export function selectProperty(state: DiscoveryState, property: string): DiscoveryState {
	return { ...state, property, shown: Math.max(state.shown, PAGE) };
}

/** Closing the inspector keeps the filter and the loaded results. */
export function closeProperty(state: DiscoveryState): DiscoveryState {
	return { ...state, property: null };
}

export function showMore(state: DiscoveryState, total: number): DiscoveryState {
	return { ...state, shown: Math.min(total, state.shown + PAGE) };
}

/** The canonical homepage URL for a state, keeping unrelated recognised parameters. */
export function urlFor(state: DiscoveryState, current: URL): string {
	const url = new URL(current.href);
	const set = (key: string, value: string | null) => {
		if (value) url.searchParams.set(key, value);
		else url.searchParams.delete(key);
	};
	set("city", state.city);
	set("neighbourhood", state.neighbourhood);
	set("property", state.property);
	url.hash = "";
	return `${url.pathname}${url.search}`;
}

export function sameSelection(a: DiscoveryState, b: DiscoveryState): boolean {
	return a.city === b.city && a.neighbourhood === b.neighbourhood && a.property === b.property;
}
