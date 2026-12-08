/**
 * The geometry and reading rules of in-page discovery, as pure functions.
 *
 * The controller measures the page; these decide what that measurement means. Keeping them
 * here means the close-up scale and the boundary rules can be tested without a browser, and
 * a change to one cannot quietly change the other.
 */

/** Web Mercator's ground resolution at zoom 0, metres per pixel at the equator. */
const METRES_AT_ZOOM_0 = 156543.03392;

export type Span = { metres: number; pixels: number; lat: number };

/** The zoom that makes `metres` of ground span `pixels` of screen at this latitude. */
export function zoomForSpan({ metres, pixels, lat }: Span, min = 12, max = 18): number {
	if (!(metres > 0) || !(pixels > 0) || !Number.isFinite(lat)) return min;
	const zoom = Math.log2((METRES_AT_ZOOM_0 * Math.cos((lat * Math.PI) / 180) * pixels) / metres);
	if (!Number.isFinite(zoom)) return min;
	return Math.min(max, Math.max(min, zoom));
}

/** How much ground a zoom actually shows across `pixels`: the assertion the camera must meet. */
export function groundForZoom(zoom: number, pixels: number, lat: number): number {
	return (METRES_AT_ZOOM_0 * Math.cos((lat * Math.PI) / 180) * pixels) / Math.pow(2, zoom);
}

export type Band = { slug: string; top: number; bottom: number };

/** The section under the read line; -1 means the scope overview above the first home. */
export function indexAt(bands: Band[], line: number): number {
	let index = -1;
	for (let i = 0; i < bands.length; i += 1) {
		if (bands[i].top <= line) index = i;
		else break;
	}
	return index;
}

/**
 * A boundary is not a place to oscillate. A new section is only chosen once the read line is
 * a real margin past the edge it crossed, in either direction.
 */
export function settleIndex(bands: Band[], line: number, active: number, margin = 24): number {
	const index = indexAt(bands, line);
	if (index === active) return active;
	if (index > active) {
		const candidate = bands[index];
		if (!candidate) return active;
		return line >= candidate.top + margin ? index : active;
	}
	const current = bands[active];
	if (!current) return index;
	return line <= current.top - margin ? index : active;
}

/**
 * Reading a home keeps the neighbourhood's own scale: the home is the subject, the
 * neighbourhood is the context. The camera pans to the home at this scale, so the homes
 * around it, the places nearby and the shape of the area stay in the same view. Getting
 * closer belongs to the listing page, not to a scroll in the feed.
 */
export function scopeSpan(_wide: boolean): number {
	// The same ground on every device. The neighbourhood does not change size with the
	// screen: a phone's band shows the same area smaller, so the homes around the selected
	// one and the prices they state stay in view there too. At 1.5 km on a phone the nearest
	// priced neighbour (about 1.2 km away in Tulum) fell outside the band and its label
	// never appeared.
	return 2600;
}
