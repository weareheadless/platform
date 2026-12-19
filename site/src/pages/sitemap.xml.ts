/**
 * The sitemap index, with the request's own origin on every `<loc>`.
 *
 * EmDash builds those URLs from its configured site URL (the platform address), so a site served
 * on its owner's domain listed the platform address. This delegates to EmDash's own handler and
 * rewrites the origin in its output; defining the route also stops EmDash injecting its own (see
 * `hasUserDefinedPublicRoute` in the integration). See lib/public-origin.ts.
 *
 * Two things are appended to EmDash's list:
 *  - `/sitemap-front.xml` — the pages the site's front declares in `front-routes.json` (not in
 *    the CMS), when that manifest exists;
 *  - one `<sitemap>` per page of every collection the front declares in the same manifest's
 *    `collections` map, when the rows are indexable. A collection EmDash already lists (routable
 *    and SEO-enabled) is left as EmDash wrote it, so no URL is listed twice and an index whose
 *    site declares nothing stays byte-identical.
 */
import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { GET as sitemapIndex } from "emdash/internal/routes/sitemap.xml";

import {
	addCollectionSitemapsToIndex,
	addFrontSitemapToIndex,
	loadFrontRoutes,
	type CollectionSitemapEntry,
} from "../lib/front-routes";
import { rewriteSitemapOrigin } from "../lib/public-origin";
import { getSiteLocales } from "../lib/site-locales";
import { collectionSitemapEntries } from "../lib/sitemap-i18n";

export const prerender = false;

export const GET: APIRoute = async (context) => {
	const response = await (sitemapIndex as unknown as (input: unknown) => Promise<Response>)(context);
	if (response.status !== 200) return response;
	const xml = await response.text();
	let output = rewriteSitemapOrigin(xml, context.url.origin);
	const manifest = await loadFrontRoutes(env as unknown as Parameters<typeof loadFrontRoutes>[0], context.request.url);
	if (manifest) {
		output = addFrontSitemapToIndex(output, context.url.origin);
		const db = (context.locals as { emdash?: { db?: unknown } } | undefined)?.emdash?.db as Parameters<typeof getSiteLocales>[0] | undefined;
		const collections = manifest.collections;
		if (db && collections && Object.keys(collections).length) {
			const locales = await getSiteLocales(db);
			const entries: CollectionSitemapEntry[] = [];
			for (const collection of Object.keys(collections)) {
				const found = await collectionSitemapEntries(db, collection, locales, collections);
				if (found) entries.push(...found);
			}
			output = addCollectionSitemapsToIndex(output, context.url.origin, entries);
		}
	}
	return new Response(output, { status: 200, headers: response.headers });
};
