/**
 * On-demand gallery for one listing: the in-world Explore panel renders the cover
 * immediately and fills the rest of the gallery from this route when a visitor opens it.
 *
 * One full `listings` entry is read in the requested locale (with the same fallback and
 * withdrawn-tombstone rules as the detail page) and resolved through the same
 * `detailPhotos()`/`listingPhotos()` resolver, at most 12 photos. Nothing else from the
 * entry is returned. Unknown slugs answer JSON 404, withdrawn rows JSON 410, never HTML.
 * Unlike `/api/atlas.json`, this route reads only the one entry, not the catalogue.
 * The result is cached per server isolate for the same short public cache window and is
 * marked `noindex` so crawlers never treat it as a page.
 */
import type { APIRoute } from "astro";
import { listing } from "../../../../designs/atlas/lib/data";
import { detailPhotos } from "../../../../designs/atlas/lib/listing-detail";
import type { Locale } from "../../../../designs/atlas/lib/model";

export const prerender = false;

const TTL_MS = 30_000;
const CACHE_MAX = 200;
type Cached = { at: number; body: { photos: ReturnType<typeof detailPhotos> } | null; status: number };
const cache = new Map<string, Cached>();

const HEADERS = {
	"content-type": "application/json; charset=utf-8",
	"cache-control": "public, max-age=30, stale-while-revalidate=300",
	"x-robots-tag": "noindex",
} as const;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });

export const GET: APIRoute = async ({ params, url }) => {
	const raw = params.slug ?? "";
	let slug: string;
	try {
		slug = decodeURIComponent(raw).trim();
	} catch {
		return json({ error: "invalid slug" }, 404);
	}
	if (!slug) return json({ error: "unknown slug" }, 404);
	const locale: Locale = url.searchParams.get("locale") === "es" ? "es" : "en";

	const key = `${url.origin}|${locale}|${slug}`;
	const hit = cache.get(key);
	const now = Date.now();
	if (hit && now - hit.at < TTL_MS) {
		if (hit.body) return json(hit.body, 200);
		return json({ error: hit.status === 410 ? "listing withdrawn" : "unknown slug" }, hit.status);
	}

	try {
		const found = await listing(slug, locale);
		if (!found) {
			cache.set(key, { at: now, body: null, status: 404 });
			return json({ error: "unknown slug" }, 404);
		}
		if ("withdrawn" in found && found.withdrawn) {
			cache.set(key, { at: now, body: null, status: 410 });
			return json({ error: "listing withdrawn" }, 410);
		}
		const body = { photos: detailPhotos(found.listing, url.origin) };
		cache.set(key, { at: now, body, status: 200 });
		if (cache.size > CACHE_MAX) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		return json(body);
	} catch {
		return json({ error: "catalogue unavailable" }, 503);
	}
};
