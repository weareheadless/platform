/**
 * The homepage's own data route: one neighbourhood's inventory, or one property's public
 * record, for browsing in place.
 *
 * It exists so the homepage never ships the whole catalogue or every description in hidden
 * markup. It reads through the same content contract as the pages, returns only fields the
 * design already publishes, and needs no tenant configuration of its own.
 */
import type { APIRoute } from "astro";
import { bundle, townsWithListings } from "../../designs/atlas/lib/data";
import { inventoryFor, neighbourOf, positionOf, propertyFor } from "../../designs/atlas/lib/discovery-data";
import { fxOf, type Locale, type Units } from "../../designs/atlas/lib/model";

export const prerender = false;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "public, max-age=30, stale-while-revalidate=300",
		},
	});

export const GET: APIRoute = async ({ url }) => {
	const query = url.searchParams;
	const locale: Locale = query.get("locale") === "es" ? "es" : "en";
	const units: Units = query.get("units") === "mxn" ? "mxn" : "usd";
	const view = query.get("view");

	let data;
	try {
		data = await bundle(locale);
	} catch {
		return json({ error: "catalogue unavailable" }, 503);
	}
	const fx = fxOf(data.datasets.get("fx"));
	const options = { locale, units, fx, origin: url.origin };

	if (view === "inventory") {
		const citySlug = query.get("city") ?? "";
		const town = townsWithListings(data).find((row) => row.slug === citySlug);
		if (!town) return json({ error: "unknown city" }, 404);
		const requested = query.get("neighbourhood");
		// A neighbourhood is an exact catalogue value inside that city, never a fuzzy match.
		const names = new Set(town.listings.map((listing) => listing.neighbourhood).filter(Boolean));
		if (requested && !names.has(requested)) return json({ error: "unknown neighbourhood" }, 404);
		const offset = Math.max(0, Number(query.get("offset")) || 0);
		const limit = Math.max(1, Number(query.get("limit")) || 8);
		return json(inventoryFor(data, { ...options, townSlug: town.slug, townName: town.name, neighbourhood: requested, offset, limit }));
	}

	if (view === "property") {
		const slug = query.get("slug") ?? "";
		if (!slug) return json({ error: "missing slug" }, 400);
		const town = townsWithListings(data).find((row) => row.slug === (query.get("city") ?? ""));
		const requested = query.get("neighbourhood");
		const neighbourhood = requested && town?.listings.some((listing) => listing.neighbourhood === requested) ? requested : null;
		const direction = query.get("direction") === "prev" ? "prev" : query.get("direction") === "next" ? "next" : null;
		let target = slug;
		if (direction) {
			const neighbour = neighbourOf(data, { slug, townSlug: town?.slug ?? null, neighbourhood, direction });
			if (!neighbour) return json({ error: "end of list", direction }, 409);
			target = neighbour.slug;
		}
		const property = propertyFor(data, { ...options, slug: target });
		if (!property) return json({ error: "unknown property" }, 404);
		property.position = positionOf(data, { slug: target, townSlug: town?.slug ?? property.townSlug, neighbourhood });
		return json(property);
	}

	return json({ error: "unknown view" }, 400);
};
