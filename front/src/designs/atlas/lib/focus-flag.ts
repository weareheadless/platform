/**
 * The dev-only query switch for the Unfolded dashboard experiment (P03/P04).
 *
 * One exact whitelisted pair, parsed from a URLSearchParams and nowhere else. It is never
 * written to a cookie, storage, canonical URL, tenant config or public navigation; the
 * default route remains the existing experience. Links inside the experiment carry the
 * flag forward so same-page navigation (city, neighbourhood, home, back/forward) stays in
 * the same composition.
 */
export const FOCUS_QUERY = "focus";
export const FOCUS_VALUE = "unfolded";

export function focusExperimentOf(params: URLSearchParams | string): boolean {
	const search = typeof params === "string" ? new URLSearchParams(params.startsWith("?") ? params.slice(1) : params) : params;
	return search.get(FOCUS_QUERY) === FOCUS_VALUE;
}

/** Keep the whitelisted flag on an internal href; other values are never copied. */
export function withFocusExperiment(href: string, active: boolean): string {
	if (!active) return href;
	const url = new URL(href, "http://atlas.local");
	url.searchParams.delete(FOCUS_QUERY);
	url.searchParams.set(FOCUS_QUERY, FOCUS_VALUE);
	const path = `${url.pathname}${url.search}${url.hash}`;
	return href.startsWith("http://") || href.startsWith("https://") ? url.toString() : path;
}
