/**
 * Atlas dynamic route resolution, called from the top-level catch-all page's frontmatter
 * BEFORE any output is streamed. Returns `null` only when no published entry exists for the
 * path; read errors are thrown, never turned into a 404. The resolved data is handed to the
 * design page so it renders exactly the entry that was resolved.
 */
import { bundle, listing as loadListing, placeResolved, placeTranslations } from "./lib/data.ts";
import type { DesignRouteContext } from "../router";

export async function resolveRoute({ page, params, locale }: DesignRouteContext): Promise<unknown> {
	if (page === "Listing") {
		const slug = params.slug ?? "";
		if (!slug) return null;
		const answer = await loadListing(slug, locale as never);
		return answer ?? null;
	}
	if (page === "Town") {
		const slug = params.slug ?? "";
		if (!slug) return null;
		const data = await bundle(locale as never);
		const resolved = placeResolved(data, slug);
		if (!resolved.place && resolved.listings.length === 0) return null;
		const translations = resolved.place
			? await placeTranslations(resolved.place.slug)
			: { translationGroup: null, translations: [] };
		return { data, ...resolved, translations: translations.translations };
	}
	return undefined;
}
